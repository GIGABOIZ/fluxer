// SPDX-License-Identifier: AGPL-3.0-or-later

import {EMPTY_VOICE_TIMEOUT_MS, VOICE_EMPTY_TIMEOUT_ERROR_CODE, VOICE_EMPTY_TIMEOUT_MESSAGE} from '@app/SyncEmptyVoiceTimeout';
import {SyncGatewayService} from '@app/SyncGatewayService';
import {SyncRealtimeBus, type SyncRealtimeEvent, type SyncVoiceStateRecord} from '@app/SyncRealtimeBus';
import {createChannelID, createGuildID, createUserID} from '@app/api/BrandedTypes';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

const remoteStore = {
	etag: 'etag-0',
	snapshot: null as Record<string, unknown> | null,
};

vi.mock('@app/api/database/CassandraQueryExecution', () => ({
	fetchOne: vi.fn().mockResolvedValue(null),
	hasDatabaseQueryExecutor: vi.fn().mockReturnValue(false),
	upsertOne: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('@app/api/database/FirebaseClient', () => {
	class FirebaseCasConflictError extends Error {}
	class FirebaseError extends Error {
		status = 500;
	}
	return {
		FirebaseCasConflictError,
		FirebaseError,
		isFirebaseConfigured: () => true,
		getFirebaseRealtime: vi.fn(async (ifNoneMatch: string | null) => {
			if (!remoteStore.snapshot) {
				return {statusCode: 200, etag: remoteStore.etag, rawJson: null};
			}
			if (ifNoneMatch && ifNoneMatch === remoteStore.etag) {
				return {statusCode: 304, etag: remoteStore.etag, rawJson: null};
			}
			return {statusCode: 200, etag: remoteStore.etag, rawJson: JSON.stringify(remoteStore.snapshot)};
		}),
		putFirebaseRealtime: vi.fn(async (rawJson: string, currentEtag: string | null) => {
			if (currentEtag && remoteStore.snapshot && currentEtag !== remoteStore.etag) {
				throw new FirebaseCasConflictError('CAS conflict');
			}
			remoteStore.snapshot = JSON.parse(rawJson) as Record<string, unknown>;
			remoteStore.etag = `etag-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
			return {etag: remoteStore.etag};
		}),
	};
});

vi.mock('@app/SyncWebPush', () => ({
	scheduleClearCallPush: vi.fn(),
	scheduleIncomingCallPush: vi.fn(),
}));

vi.mock('@app/api/channel/ChannelRepository', () => ({
	ChannelRepository: class {
		messages = {getMessage: vi.fn().mockResolvedValue(null), upsertMessage: vi.fn().mockResolvedValue(null)};
		channelData = {findUnique: vi.fn().mockResolvedValue(null)};
	},
}));

vi.mock('@app/api/channel/services/message/MessageGatewayDispatch', () => ({
	buildBroadcastMessageData: vi.fn().mockResolvedValue({}),
}));

function makeVoiceState(overrides: Partial<SyncVoiceStateRecord> & {channelId: string; userId: string}): SyncVoiceStateRecord {
	return {
		guildId: overrides.guildId !== undefined ? overrides.guildId : '5001',
		channelId: overrides.channelId,
		userId: overrides.userId,
		connectionId: overrides.connectionId ?? `conn-${overrides.userId}`,
		sessionId: overrides.sessionId ?? `sess-${overrides.userId}`,
		mute: false,
		deaf: false,
		selfMute: false,
		selfDeaf: false,
		selfVideo: false,
		selfStream: false,
		suppress: false,
		p2p: false,
		joinedAt: overrides.joinedAt ?? Date.now(),
		aloneDeadlineAt: overrides.aloneDeadlineAt ?? null,
	};
}

function subscribeUser(bus: SyncRealtimeBus, userId: string, guildIds: Array<string>, events: Array<SyncRealtimeEvent>): void {
	const set = new Set(guildIds);
	bus.subscribe({
		sessionId: `sess-${userId}`,
		userId,
		guildIds: set,
		addGuild: (g) => set.add(g),
		removeGuild: (g) => set.delete(g),
		onRealtimeEvent: (evt) => events.push(evt),
	});
}

describe('SyncEmptyVoiceTimeout', () => {
	const services: Array<SyncGatewayService> = [];

	beforeEach(() => {
		vi.useFakeTimers();
		vi.setSystemTime(new Date('2026-12-24T12:00:00Z'));
		remoteStore.etag = 'etag-0';
		remoteStore.snapshot = null;
	});

	afterEach(() => {
		for (const svc of services) {
			svc.disposeEmptyVoiceTimeouts();
		}
		services.length = 0;
		vi.useRealTimers();
	});

	function createInstance() {
		const bus = new SyncRealtimeBus();
		const service = new SyncGatewayService(bus);
		services.push(service);
		return {bus, service};
	}

	it('disconnects a lone user after 60 seconds and notifies them with VOICE_EMPTY_TIMEOUT', async () => {
		const {bus, service} = createInstance();
		const events: Array<SyncRealtimeEvent> = [];
		subscribeUser(bus, '1001', ['5001'], events);

		bus.setVoiceState(makeVoiceState({channelId: '7001', userId: '1001'}));
		await bus.flushPendingWrites();

		await vi.advanceTimersByTimeAsync(EMPTY_VOICE_TIMEOUT_MS - 1_000);
		expect(bus.getChannelVoiceStates('7001')).toHaveLength(1);

		await vi.advanceTimersByTimeAsync(1_000);
		expect(bus.getChannelVoiceStates('7001')).toHaveLength(0);

		const voiceDisconnect = events.find(
			(e) => e.event === 'VOICE_STATE_UPDATE' && (e.data as {channel_id?: string | null; reason?: string}).channel_id === null,
		);
		expect(voiceDisconnect).toBeDefined();
		expect((voiceDisconnect?.data as {reason?: string}).reason).toBe('empty_timeout');

		const errorEvt = events.find((e) => e.event === '__SYNC_GATEWAY_ERROR__');
		expect(errorEvt).toBeDefined();
		expect((errorEvt?.data as {code?: string}).code).toBe(VOICE_EMPTY_TIMEOUT_ERROR_CODE);
		expect((errorEvt?.data as {message?: string}).message).toBe(VOICE_EMPTY_TIMEOUT_MESSAGE);

		service.disposeEmptyVoiceTimeouts();
	});

	it('cancels the countdown when a second user joins at 40 seconds', async () => {
		const {bus} = createInstance();
		const events: Array<SyncRealtimeEvent> = [];
		subscribeUser(bus, '1001', ['5001'], events);

		bus.setVoiceState(makeVoiceState({channelId: '7002', userId: '1001'}));
		await bus.flushPendingWrites();

		await vi.advanceTimersByTimeAsync(40_000);
		expect(bus.getChannelVoiceStates('7002')).toHaveLength(1);

		bus.setVoiceState(makeVoiceState({channelId: '7002', userId: '1002'}));
		await bus.flushPendingWrites();

		// Keep both participants heartbeating past the original 60s deadline and 90s stale window
		for (let i = 0; i < 4; i++) {
			await vi.advanceTimersByTimeAsync(20_000);
			bus.touchVoiceStateHeartbeat('7002', '1001', 'conn-1001');
			bus.touchVoiceStateHeartbeat('7002', '1002', 'conn-1002');
			await bus.flushPendingWrites();
		}
		expect(bus.getChannelVoiceStates('7002')).toHaveLength(2);
		expect(events.some((e) => e.event === '__SYNC_GATEWAY_ERROR__')).toBe(false);
	});

	it('starts a fresh 60-second countdown for the remaining user when the other leaves', async () => {
		const {bus, service} = createInstance();
		const events: Array<SyncRealtimeEvent> = [];
		subscribeUser(bus, '1001', ['5001'], events);

		bus.setVoiceState(makeVoiceState({channelId: '7003', userId: '1001'}));
		bus.setVoiceState(makeVoiceState({channelId: '7003', userId: '1002'}));
		await bus.flushPendingWrites();

		await vi.advanceTimersByTimeAsync(30_000);
		await service.disconnectVoiceUserIfInChannel({
			guildId: createGuildID(5001n),
			channelId: createChannelID(7003n),
			userId: createUserID(1002n),
		});

		await vi.advanceTimersByTimeAsync(59_000);
		expect(bus.getChannelVoiceStates('7003')).toHaveLength(1);
		expect(bus.getChannelVoiceStates('7003')[0]?.userId).toBe('1001');

		await vi.advanceTimersByTimeAsync(1_000);
		expect(bus.getChannelVoiceStates('7003')).toHaveLength(0);
		expect(events.filter((e) => e.event === '__SYNC_GATEWAY_ERROR__')).toHaveLength(1);
	});

	it('cleans up immediately when the last user leaves before timeout', async () => {
		const {bus, service} = createInstance();
		const events: Array<SyncRealtimeEvent> = [];
		subscribeUser(bus, '1001', ['5001'], events);

		bus.setVoiceState(makeVoiceState({channelId: '7004', userId: '1001'}));
		await bus.flushPendingWrites();

		await vi.advanceTimersByTimeAsync(15_000);
		await service.disconnectVoiceUserIfInChannel({
			guildId: createGuildID(5001n),
			channelId: createChannelID(7004n),
			userId: createUserID(1001n),
		});
		expect(bus.getChannelVoiceStates('7004')).toHaveLength(0);

		await vi.advanceTimersByTimeAsync(60_000);
		expect(events.some((e) => e.event === '__SYNC_GATEWAY_ERROR__')).toBe(false);
	});

	it('does not create duplicate timers or reset the deadline on reconnection during countdown', async () => {
		const {bus} = createInstance();
		const events: Array<SyncRealtimeEvent> = [];
		subscribeUser(bus, '1001', ['5001'], events);

		bus.setVoiceState(makeVoiceState({channelId: '7005', userId: '1001', connectionId: 'conn-1'}));
		await bus.flushPendingWrites();

		await vi.advanceTimersByTimeAsync(25_000);
		const preservedDeadline = bus.getVoiceStateByChannelUser('7005', '1001')?.aloneDeadlineAt;
		expect(preservedDeadline).toBeTypeOf('number');

		bus.setVoiceState(
			makeVoiceState({
				channelId: '7005',
				userId: '1001',
				connectionId: 'conn-2',
				sessionId: 'sess-reconnected',
				aloneDeadlineAt: preservedDeadline,
			}),
		);
		await bus.flushPendingWrites();

		await vi.advanceTimersByTimeAsync(34_000);
		expect(bus.getChannelVoiceStates('7005')).toHaveLength(1);

		await vi.advanceTimersByTimeAsync(1_000);
		expect(bus.getChannelVoiceStates('7005')).toHaveLength(0);
		expect(events.filter((e) => e.event === '__SYNC_GATEWAY_ERROR__')).toHaveLength(1);
	});

	it('tracks multiple voice channels independently', async () => {
		const {bus} = createInstance();
		const eventsA: Array<SyncRealtimeEvent> = [];
		const eventsB: Array<SyncRealtimeEvent> = [];
		subscribeUser(bus, '1001', ['5001'], eventsA);
		subscribeUser(bus, '2001', ['5001'], eventsB);

		// Channel A: solo user joins at t=0
		bus.setVoiceState(makeVoiceState({channelId: '8001', userId: '1001'}));
		// Channel B: 2 users join at t=0 (should never time out)
		bus.setVoiceState(makeVoiceState({channelId: '8002', userId: '2001'}));
		bus.setVoiceState(makeVoiceState({channelId: '8002', userId: '2002'}));
		await bus.flushPendingWrites();

		// Channel C: solo user joins at t=20s
		await vi.advanceTimersByTimeAsync(20_000);
		bus.setVoiceState(makeVoiceState({channelId: '8003', userId: '3001'}));
		await bus.flushPendingWrites();

		// At t=60s: A disconnects, B stays (2), C stays (1 with 20s left)
		await vi.advanceTimersByTimeAsync(40_000);
		expect(bus.getChannelVoiceStates('8001')).toHaveLength(0);
		expect(bus.getChannelVoiceStates('8002')).toHaveLength(2);
		expect(bus.getChannelVoiceStates('8003')).toHaveLength(1);

		// At t=80s: C disconnects, B still stays (2)
		await vi.advanceTimersByTimeAsync(20_000);
		expect(bus.getChannelVoiceStates('8003')).toHaveLength(0);
		expect(bus.getChannelVoiceStates('8002')).toHaveLength(2);
		expect(eventsB.some((e) => e.event === '__SYNC_GATEWAY_ERROR__')).toBe(false);
	});

	it('prevents duplicate disconnects across multiple server instances', async () => {
		const instA = createInstance();
		const instB = createInstance();
		const eventsA: Array<SyncRealtimeEvent> = [];
		const eventsB: Array<SyncRealtimeEvent> = [];
		subscribeUser(instA.bus, '1001', ['5001'], eventsA);
		subscribeUser(instB.bus, '1001', ['5001'], eventsB);

		instA.bus.setVoiceState(makeVoiceState({channelId: '9001', userId: '1001'}));
		await instA.bus.flushPendingWrites();
		await instB.bus.syncFromRemote(true);

		await vi.advanceTimersByTimeAsync(EMPTY_VOICE_TIMEOUT_MS);

		const totalErrorEvents =
			eventsA.filter((e) => e.event === '__SYNC_GATEWAY_ERROR__').length +
			eventsB.filter((e) => e.event === '__SYNC_GATEWAY_ERROR__').length;
		expect(totalErrorEvents).toBe(1);
		expect(instA.bus.getChannelVoiceStates('9001')).toHaveLength(0);
		expect(instB.bus.getChannelVoiceStates('9001')).toHaveLength(0);
	});

	it('deletes an unanswered DM call when the lone caller times out', async () => {
		const {bus} = createInstance();
		const events: Array<SyncRealtimeEvent> = [];
		subscribeUser(bus, '1001', [], events);
		subscribeUser(bus, '1002', [], events);

		bus.setCall('9901', {
			channel_id: '9901',
			message_id: 'msg-1',
			region: 'automatic',
			ringing: ['1002'],
			recipients: ['1001', '1002'],
			voice_states: [{user_id: '1001', session_id: 'sess-1001', self_mute: false, self_deaf: false, self_video: false}],
		});
		bus.setVoiceState(makeVoiceState({guildId: null, channelId: '9901', userId: '1001'}));
		await bus.flushPendingWrites();

		await vi.advanceTimersByTimeAsync(EMPTY_VOICE_TIMEOUT_MS);

		expect(bus.getChannelVoiceStates('9901')).toHaveLength(0);
		expect(bus.getCall('9901')).toBeNull();
		const callDelete = events.find((e) => e.event === 'CALL_DELETE');
		expect(callDelete).toBeDefined();
		expect((callDelete?.data as {reason?: string}).reason).toBe('missed');
	});

	it('expires an unanswered ringing call after 60 seconds with reason missed', async () => {
		const {bus, service} = createInstance();
		const events: Array<SyncRealtimeEvent> = [];
		subscribeUser(bus, '1001', [], events);
		subscribeUser(bus, '1002', [], events);

		await service.createCall(
			createChannelID(9950n),
			'msg-ring-1',
			'automatic',
			['1002'],
			['1001', '1002'],
			{id: '1001', name: 'Caller', avatar: null},
		);

		await vi.advanceTimersByTimeAsync(59_000);
		expect(bus.getCall('9950')).not.toBeNull();

		await vi.advanceTimersByTimeAsync(1_000);
		expect(bus.getCall('9950')).toBeNull();
		const callDelete = events.find((e) => e.event === 'CALL_DELETE');
		expect(callDelete).toBeDefined();
		expect((callDelete?.data as {reason?: string}).reason).toBe('missed');
	});

	it('cancels the ringing timeout when the recipient joins before 60 seconds', async () => {
		const {bus, service} = createInstance();
		const events: Array<SyncRealtimeEvent> = [];
		subscribeUser(bus, '1001', [], events);
		subscribeUser(bus, '1002', [], events);

		await service.createCall(
			createChannelID(9951n),
			'msg-ring-2',
			'automatic',
			['1002'],
			['1001', '1002'],
			{id: '1001', name: 'Caller', avatar: null},
		);
		bus.setVoiceState(makeVoiceState({guildId: null, channelId: '9951', userId: '1001'}));

		await vi.advanceTimersByTimeAsync(20_000);
		bus.setVoiceState(makeVoiceState({guildId: null, channelId: '9951', userId: '1002'}));
		await bus.flushPendingWrites();

		await vi.advanceTimersByTimeAsync(60_000);
		expect(bus.getCall('9951')).not.toBeNull();
		expect(events.some((e) => e.event === 'CALL_DELETE')).toBe(false);
	});

	it('reaps stale participants whose heartbeats stop after 90 seconds', async () => {
		const {bus} = createInstance();
		const events: Array<SyncRealtimeEvent> = [];
		subscribeUser(bus, '1001', ['5001'], events);
		subscribeUser(bus, '1002', ['5001'], events);

		bus.setVoiceState(makeVoiceState({channelId: '9960', userId: '1001', connectionId: 'c1'}));
		bus.setVoiceState(makeVoiceState({channelId: '9960', userId: '1002', connectionId: 'c2'}));
		await bus.flushPendingWrites();

		// User 1001 keeps heartbeating; user 1002 closes tab silently
		for (let i = 0; i < 4; i++) {
			await vi.advanceTimersByTimeAsync(30_000);
			bus.touchVoiceStateHeartbeat('9960', '1001', 'c1');
			await bus.flushPendingWrites();
		}

		expect(bus.getVoiceStateByChannelUser('9960', '1002')).toBeNull();
		expect(bus.getVoiceStateByChannelUser('9960', '1001')).not.toBeNull();
	});

	it('A & G: immediately terminates an unanswered call and cancels timers when caller explicitly ends it', async () => {
		const {bus, service} = createInstance();
		const events: Array<SyncRealtimeEvent> = [];
		subscribeUser(bus, '1001', [], events);
		subscribeUser(bus, '1002', [], events);

		await service.createCall(
			createChannelID(9970n),
			'msg-end-1',
			'automatic',
			['1002'],
			['1001', '1002'],
			{id: '1001', name: 'Caller', avatar: null},
		);
		bus.setVoiceState(makeVoiceState({guildId: null, channelId: '9970', userId: '1001', connectionId: 'c1'}));
		await bus.flushPendingWrites();

		// Caller explicitly presses End Call while recipient never joined and 60s timer is running
		const res = await service.disconnectVoiceUserIfInChannel({
			channelId: createChannelID(9970n),
			userId: createUserID(1001n),
			connectionId: 'c1',
			reason: 'ended',
		});

		expect(res.success).toBe(true);
		expect(bus.getCall('9970')).toBeNull();
		expect(bus.getChannelVoiceStates('9970')).toHaveLength(0);
		const callDelete = events.find((e) => e.event === 'CALL_DELETE');
		expect(callDelete).toBeDefined();
		expect((callDelete?.data as {reason?: string}).reason).toBe('ended');

		// Advancing 60s must NOT emit a duplicate CALL_DELETE
		const deleteCountBefore = events.filter((e) => e.event === 'CALL_DELETE').length;
		await vi.advanceTimersByTimeAsync(65_000);
		expect(events.filter((e) => e.event === 'CALL_DELETE').length).toBe(deleteCountBefore);
	});

	it('B: preserves ringing invitation if caller crashes abruptly (stale_disconnect) until ringing timeout expires', async () => {
		const {bus, service} = createInstance();
		const events: Array<SyncRealtimeEvent> = [];
		subscribeUser(bus, '1001', [], events);
		subscribeUser(bus, '1002', [], events);

		await service.createCall(
			createChannelID(9971n),
			'msg-crash-1',
			'automatic',
			['1002'],
			['1001', '1002'],
			{id: '1001', name: 'Caller', avatar: null},
		);
		bus.setVoiceState(makeVoiceState({guildId: null, channelId: '9971', userId: '1001', connectionId: 'c1'}));
		await bus.flushPendingWrites();

		await service.disconnectVoiceUserIfInChannel({
			channelId: createChannelID(9971n),
			userId: createUserID(1001n),
			connectionId: 'c1',
			reason: 'stale_disconnect',
		});

		// Caller is immediately removed from connected voice states
		expect(bus.getChannelVoiceStates('9971')).toHaveLength(0);
		expect(bus.getCall('9971')?.voice_states).toHaveLength(0);
		// Ringing invitation still expires via ringing timeout with reason 'missed'
		await vi.advanceTimersByTimeAsync(60_000);
		expect(bus.getCall('9971')).toBeNull();
		const callDelete = events.find((e) => e.event === 'CALL_DELETE');
		expect((callDelete?.data as {reason?: string}).reason).toBe('missed');
	});

	it('C & E: starts 60s solo timer when one of two connected users leaves, and terminates immediately when last leaves', async () => {
		const {bus, service} = createInstance();
		const events: Array<SyncRealtimeEvent> = [];
		subscribeUser(bus, '1001', [], events);
		subscribeUser(bus, '1002', [], events);

		await service.createCall(
			createChannelID(9972n),
			'msg-duo-1',
			'automatic',
			[],
			['1001', '1002'],
			{id: '1001', name: 'Caller', avatar: null},
		);
		bus.setVoiceState(makeVoiceState({guildId: null, channelId: '9972', userId: '1001', connectionId: 'c1'}));
		bus.setVoiceState(makeVoiceState({guildId: null, channelId: '9972', userId: '1002', connectionId: 'c2'}));
		await bus.flushPendingWrites();

		// User 1001 explicitly ends call -> 1002 remains connected with a 60s solo timer
		await service.disconnectVoiceUserIfInChannel({
			channelId: createChannelID(9972n),
			userId: createUserID(1001n),
			connectionId: 'c1',
			reason: 'ended',
		});
		expect(bus.getCall('9972')).not.toBeNull();
		expect(bus.getChannelVoiceStates('9972')).toHaveLength(1);
		expect(bus.getChannelVoiceStates('9972')[0]?.userId).toBe('1002');

		// Last user 1002 leaves -> terminates IMMEDIATELY without waiting 60s
		await service.disconnectVoiceUserIfInChannel({
			channelId: createChannelID(9972n),
			userId: createUserID(1002n),
			connectionId: 'c2',
			reason: 'ended',
		});
		expect(bus.getCall('9972')).toBeNull();
		expect(bus.getChannelVoiceStates('9972')).toHaveLength(0);
		expect(events.some((e) => e.event === 'CALL_DELETE')).toBe(true);
	});

	it('H: synchronizes CALL_DELETE across multiple devices connected to the same account', async () => {
		const {bus, service} = createInstance();
		const deviceA: Array<SyncRealtimeEvent> = [];
		const deviceB: Array<SyncRealtimeEvent> = [];
		const recipientEvents: Array<SyncRealtimeEvent> = [];
		subscribeUser(bus, '1001', [], deviceA);
		subscribeUser(bus, '1001', [], deviceB);
		subscribeUser(bus, '1002', [], recipientEvents);

		await service.createCall(
			createChannelID(9973n),
			'msg-multi-1',
			'automatic',
			['1002'],
			['1001', '1002'],
			{id: '1001', name: 'Caller', avatar: null},
		);
		bus.setVoiceState(makeVoiceState({guildId: null, channelId: '9973', userId: '1001', connectionId: 'c1'}));
		await bus.flushPendingWrites();

		await service.endCall(createChannelID(9973n));
		expect(deviceA.some((e) => e.event === 'CALL_DELETE')).toBe(true);
		expect(deviceB.some((e) => e.event === 'CALL_DELETE')).toBe(true);
		expect(recipientEvents.some((e) => e.event === 'CALL_DELETE')).toBe(true);
		expect(bus.getCall('9973')).toBeNull();
		expect(bus.getChannelVoiceStates('9973')).toHaveLength(0);
	});
});
