// SPDX-License-Identifier: AGPL-3.0-or-later

import {EventEmitter} from 'node:events';
import http from 'node:http';
import {GatewayOpcodes} from '@fluxer/constants/src/GatewayConstants';
import {afterEach, describe, expect, it, vi} from 'vitest';
import {WebSocket} from 'ws';

const remoteState = {
	etag: 'etag-1',
	snapshot: null as Record<string, unknown> | null,
};

const loggedMessages: Array<{level: string; args: Array<unknown>}> = [];

vi.mock('@app/api/Logger', () => ({
	Logger: {
		info: (...args: Array<unknown>) => loggedMessages.push({level: 'info', args}),
		warn: (...args: Array<unknown>) => loggedMessages.push({level: 'warn', args}),
		error: (...args: Array<unknown>) => loggedMessages.push({level: 'error', args}),
		debug: (...args: Array<unknown>) => loggedMessages.push({level: 'debug', args}),
	},
}));

vi.mock('@app/api/CreateApiContext', () => ({
	createApiContext: vi.fn((opts: Record<string, unknown>) => ({...opts, services: {}})),
}));

vi.mock('@app/api/middleware/RequestCacheMiddleware', () => ({
	RequestCacheImpl: class {
		clear(): void {}
	},
}));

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
			if (!remoteState.snapshot) return {statusCode: 200, etag: remoteState.etag, rawJson: null};
			if (ifNoneMatch && ifNoneMatch === remoteState.etag) return {statusCode: 304, etag: remoteState.etag, rawJson: null};
			return {statusCode: 200, etag: remoteState.etag, rawJson: JSON.stringify(remoteState.snapshot)};
		}),
		putFirebaseRealtime: vi.fn(async (rawJson: string, currentEtag: string | null) => {
			if (currentEtag && remoteState.snapshot && currentEtag !== remoteState.etag) {
				throw new FirebaseCasConflictError('Mock CAS mismatch');
			}
			remoteState.snapshot = JSON.parse(rawJson) as Record<string, unknown>;
			remoteState.etag = `etag-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
			return {etag: remoteState.etag};
		}),
	};
});

vi.mock('@app/api/middleware/ServiceMiddleware', () => ({
	createGatewayRpcService: vi.fn(() => ({
		handleSessionRequest: vi.fn(async ({token}: {token: string}) => {
			if (token === 'valid-user-a') {
				return {
					user: {
						id: '1001',
						username: 'usera',
						discriminator: '0000',
						avatar: null,
						avatar_color: null,
						global_name: 'User A',
						bot: false,
						system: false,
						flags: 0,
					},
					guilds: [],
					relationships: [],
					private_channels: [{id: '9001', recipients: [{id: '1002'}]}],
					user_settings: {status: 'online', custom_status: null},
				};
			}
			if (token === 'valid-user-b') {
				return {
					user: {
						id: '1002',
						username: 'userb',
						discriminator: '0000',
						avatar: null,
						avatar_color: null,
						global_name: 'User B',
						bot: false,
						system: false,
						flags: 0,
					},
					guilds: [],
					relationships: [],
					private_channels: [{id: '9001', recipients: [{id: '1001'}]}],
					user_settings: {status: 'online', custom_status: null},
				};
			}
			throw new Error('Invalid token');
		}),
	})),
}));

vi.mock('@app/api/middleware/ServiceSingletons', () => ({
	getUserRepository: vi.fn(() => ({
		findUnique: vi.fn().mockResolvedValue(null),
	})),
}));

vi.mock('@app/SyncGuildPayload', () => ({
	buildGuildReadyPayload: vi.fn().mockResolvedValue(null),
}));

vi.mock('@app/api/channel/repositories/ChannelDataRepository', () => ({
	ChannelDataRepository: class {
		async findUnique() {
			return {
				id: 9001n,
				guildId: null,
				type: 1,
				recipientIds: new Set([1001n, 1002n]),
			};
		}
	},
}));

import {attachSyncGatewayServer, handleSyncGatewayHttpRequest, type SyncGatewayRuntimeHandle} from '@app/SyncGatewayServer';
import {SyncGatewayService} from '@app/SyncGatewayService';
import {SyncRealtimeBus} from '@app/SyncRealtimeBus';

class MockGatewaySocket extends EventEmitter {
	readyState: number = WebSocket.OPEN;
	closeInfo: {code: number; reason: string} | null = null;
	readonly sent: Array<Record<string, unknown>> = [];

	send(data: string): void {
		const parsed = JSON.parse(data) as Record<string, unknown>;
		this.sent.push(parsed);
		this.emit('__sent', parsed);
	}

	close(code = 1000, reason = ''): void {
		if (this.readyState === WebSocket.CLOSED) return;
		this.closeInfo = {code, reason};
		this.readyState = WebSocket.CLOSED;
		this.emit('close', code, Buffer.from(reason));
	}

	receiveFromClient(payload: Record<string, unknown>): void {
		this.emit('message', Buffer.from(JSON.stringify(payload), 'utf8'));
	}

	nextSent(predicate: (msg: Record<string, unknown>) => boolean, timeoutMs = 3000, label = 'frame'): Promise<Record<string, unknown>> {
		const existing = this.sent.find(predicate);
		if (existing) return Promise.resolve(existing);
		return new Promise((resolve, reject) => {
			const timer = setTimeout(() => {
				this.off('__sent', onSent);
				reject(new Error(`Timed out waiting for ${label}; close=${JSON.stringify(this.closeInfo)} received=${JSON.stringify(this.sent)}`));
			}, timeoutMs);
			const onSent = (msg: Record<string, unknown>) => {
				if (predicate(msg)) {
					clearTimeout(timer);
					this.off('__sent', onSent);
					resolve(msg);
				}
			};
			this.on('__sent', onSent);
		});
	}
}

describe('SYNC multi-instance realtime & gateway voice recovery', () => {
	const openSockets: Array<MockGatewaySocket> = [];

	afterEach(() => {
		for (const ws of openSockets) {
			ws.close(1000);
		}
		openSockets.length = 0;
		remoteState.snapshot = null;
		remoteState.etag = 'etag-1';
	});

	it('merges remote peer voice states and calls while local bus holds dirty writes', async () => {
		const busA = new SyncRealtimeBus();
		const busB = new SyncRealtimeBus();

		busB.setVoiceState({
			guildId: null,
			channelId: '9001',
			userId: '1002',
			connectionId: 'conn-b',
			sessionId: 'sess-b',
			mute: false,
			deaf: false,
			selfMute: false,
			selfDeaf: false,
			selfVideo: false,
			selfStream: false,
			suppress: false,
			p2p: true,
			joinedAt: Date.now(),
		});
		busB.setCall('9001', {
			channel_id: '9001',
			message_id: 'msg-1',
			region: 'automatic',
			ringing: ['1001'],
			recipients: ['1001', '1002'],
			voice_states: [],
		});
		await busB.flushPendingWrites();

		busA.setVoiceState({
			guildId: null,
			channelId: '9001',
			userId: '1001',
			connectionId: 'conn-a',
			sessionId: 'sess-a',
			mute: false,
			deaf: false,
			selfMute: false,
			selfDeaf: false,
			selfVideo: false,
			selfStream: false,
			suppress: false,
			p2p: true,
			joinedAt: Date.now(),
		});

		await busA.syncFromRemote(true);

		expect(busA.getChannelVoiceStates('9001').map((s) => s.userId).sort()).toEqual(['1001', '1002']);
		expect(busA.getCall('9001')?.message_id).toBe('msg-1');

		await busA.flushPendingWrites();
		await busB.syncFromRemote(true);
		expect(busB.getChannelVoiceStates('9001').map((s) => s.userId).sort()).toEqual(['1001', '1002']);
	});

	it('answers HEARTBEAT without blocking on ensureReady and handles RESUME + socketToken isolation', async () => {
		const bus = new SyncRealtimeBus();
		const gatewayService = new SyncGatewayService(bus);

		let releaseReady!: () => void;
		const readyGate = new Promise<void>((resolve) => {
			releaseReady = resolve;
		});

		const runtime: SyncGatewayRuntimeHandle = {
			bus,
			gatewayService,
			ensureReady: () => readyGate,
			flushPersistence: () => bus.flushPendingWrites(),
		};

		const server = http.createServer();
		const wss = attachSyncGatewayServer({server, runtime});
		const fakeReq = {headers: {}, socket: {remoteAddress: '127.0.0.1'}} as unknown as http.IncomingMessage;

		const ws1 = new MockGatewaySocket();
		openSockets.push(ws1);
		wss.emit('connection', ws1 as unknown as WebSocket, fakeReq);
		await ws1.nextSent((m) => m.op === GatewayOpcodes.HELLO, 3000, 'ws1.HELLO');

		// HEARTBEAT must ACK immediately even while ensureReady() has not resolved yet
		ws1.receiveFromClient({op: GatewayOpcodes.HEARTBEAT, d: 0});
		await ws1.nextSent((m) => m.op === GatewayOpcodes.HEARTBEAT_ACK, 300, 'ws1.HB_ACK');

		releaseReady();
		ws1.receiveFromClient({op: GatewayOpcodes.IDENTIFY, d: {token: 'valid-user-a'}});
		const readyMsg = await ws1.nextSent((m) => m.op === GatewayOpcodes.DISPATCH && m.t === 'READY', 3000, 'ws1.READY');
		const sessionId = (readyMsg.d as {session_id: string}).session_id;
		expect(typeof sessionId).toBe('string');

		ws1.receiveFromClient({
			op: GatewayOpcodes.VOICE_STATE_UPDATE,
			d: {channel_id: '9001', self_mute: false, self_deaf: false},
		});
		const serverUpdate = await ws1.nextSent(
			(m) => m.op === GatewayOpcodes.DISPATCH && m.t === 'VOICE_SERVER_UPDATE',
			3000,
			'ws1.VOICE_SERVER_UPDATE',
		);
		const connId = (serverUpdate.d as {connection_id: string}).connection_id;
		expect((serverUpdate.d as {p2p: boolean}).p2p).toBe(true);

		const originalToken = bus.getVoiceStateByChannelUser('9001', '1001')?.socketToken;
		expect(originalToken).toBeTruthy();

		// Abnormal close (4000) + RESUME must emit RESUMED (not READY) and issue a distinct socketToken
		ws1.close(4000, 'Heartbeat ACK timeout');

		const ws2 = new MockGatewaySocket();
		openSockets.push(ws2);
		wss.emit('connection', ws2 as unknown as WebSocket, fakeReq);
		await ws2.nextSent((m) => m.op === GatewayOpcodes.HELLO, 3000, 'ws2.HELLO');

		ws2.receiveFromClient({
			op: GatewayOpcodes.RESUME,
			d: {token: 'valid-user-a', session_id: sessionId, seq: 3},
		});
		const resumedMsg = await ws2.nextSent((m) => m.op === GatewayOpcodes.DISPATCH && m.t === 'RESUMED', 3000, 'ws2.RESUMED');
		expect(resumedMsg.t).toBe('RESUMED');
		expect(ws2.sent.some((m) => m.t === 'READY')).toBe(false);

		const updatedVoice = bus.getVoiceStateByChannelUser('9001', '1001');
		expect(updatedVoice?.connectionId).toBe(connId);
		expect(updatedVoice?.socketToken).toBeTruthy();
		expect(updatedVoice?.socketToken).not.toBe(originalToken);

		// RESUME without session_id responds with INVALID_SESSION cleanly
		const ws3 = new MockGatewaySocket();
		openSockets.push(ws3);
		wss.emit('connection', ws3 as unknown as WebSocket, fakeReq);
		await ws3.nextSent((m) => m.op === GatewayOpcodes.HELLO, 3000, 'ws3.HELLO');
		ws3.receiveFromClient({op: GatewayOpcodes.RESUME, d: {token: 'valid-user-a', session_id: ''}});
		const invalidMsg = await ws3.nextSent((m) => m.op === GatewayOpcodes.INVALID_SESSION, 3000, 'ws3.INVALID_SESSION');
		expect(invalidMsg.d).toBe(false);
	});

	it('serializes concurrent flushPendingWrites and preserves in-flight voiceStates across remote sync', async () => {
		const {getFirebaseRealtime, putFirebaseRealtime} = await import('@app/api/database/FirebaseClient');
		let releasePut!: () => void;
		const putStarted = new Promise<void>((resolveStarted) => {
			vi.mocked(putFirebaseRealtime).mockImplementationOnce(async (rawJson: string) => {
				resolveStarted();
				await new Promise<void>((resolvePut) => {
					releasePut = resolvePut;
				});
				remoteState.snapshot = JSON.parse(rawJson) as Record<string, unknown>;
				remoteState.etag = 'etag-2';
				return {etag: 'etag-2'};
			});
		});

		const bus = new SyncRealtimeBus();
		bus.setVoiceState({
			guildId: null,
			channelId: '9001',
			userId: '1001',
			connectionId: 'conn-1',
			sessionId: 'sess-1',
			mute: false,
			deaf: false,
			selfMute: false,
			selfDeaf: false,
			selfVideo: false,
			selfStream: false,
			suppress: false,
			p2p: true,
			joinedAt: Date.now(),
		});

		const flush1 = bus.flushPendingWrites();
		await putStarted;

		// While flush1 is uploading, a concurrent remote sync must NOT wipe in-flight voiceState
		remoteState.snapshot = {version: 1, seq: 1, voiceStates: {}, calls: {}, presences: {}, events: []};
		await bus.syncFromRemote(true);
		expect(bus.getVoiceStateByChannelUser('9001', '1001')?.connectionId).toBe('conn-1');

		// Queue another mutation + two concurrent flushers while flush1 is still in flight
		bus.setVoiceState({
			guildId: null,
			channelId: '9001',
			userId: '1001',
			connectionId: 'conn-1',
			sessionId: 'sess-1',
			mute: false,
			deaf: false,
			selfMute: true,
			selfDeaf: false,
			selfVideo: false,
			selfStream: false,
			suppress: false,
			p2p: true,
			joinedAt: Date.now(),
		});

		let releaseFlush2!: () => void;
		const put2Started = new Promise<void>((resolveStarted2) => {
			vi.mocked(putFirebaseRealtime).mockImplementationOnce(async (rawJson: string) => {
				resolveStarted2();
				await new Promise<void>((r) => {
					releaseFlush2 = r;
				});
				remoteState.snapshot = JSON.parse(rawJson) as Record<string, unknown>;
				remoteState.etag = 'etag-3';
				return {etag: 'etag-3'};
			});
		});

		const flush2a = bus.flushPendingWrites();
		const flush2b = bus.flushPendingWrites();
		let flush2ResolvedEarly = false;
		void flush2a.then(() => {
			flush2ResolvedEarly = true;
		});
		void flush2b.then(() => {
			flush2ResolvedEarly = true;
		});

		releasePut();
		await put2Started;
		await new Promise((r) => setTimeout(r, 15));

		// Concurrent flushers must wait until the follow-up commit actually completes
		expect(flush2ResolvedEarly).toBe(false);
		expect(vi.mocked(getFirebaseRealtime)).toHaveBeenCalled();

		releaseFlush2();
		await Promise.all([flush1, flush2a, flush2b]);
		expect(
			(remoteState.snapshot as {voiceStates: Record<string, {selfMute: boolean}>}).voiceStates['9001:1001']?.selfMute,
		).toBe(true);
	});

	it('reconciles simultaneous DM call disconnects into CALL_DELETE with zero zombie call', async () => {
		const {createChannelID, createUserID} = await import('@app/api/BrandedTypes');
		const busA = new SyncRealtimeBus();
		const busB = new SyncRealtimeBus();
		const eventsA: Array<{event: string; data: unknown}> = [];
		const eventsB: Array<{event: string; data: unknown}> = [];

		const subA = {
			sessionId: 's-a',
			userId: '1001',
			guildIds: new Set<string>(),
			addGuild: () => {},
			removeGuild: () => {},
			onRealtimeEvent: (evt: {event: string; data: unknown}) => eventsA.push({event: evt.event, data: evt.data}),
		};
		const subB = {
			sessionId: 's-b',
			userId: '1002',
			guildIds: new Set<string>(),
			addGuild: () => {},
			removeGuild: () => {},
			onRealtimeEvent: (evt: {event: string; data: unknown}) => eventsB.push({event: evt.event, data: evt.data}),
		};
		busA.subscribe(subA);
		busB.subscribe(subB);

		busA.setVoiceState({
			guildId: null,
			channelId: '9001',
			userId: '1001',
			connectionId: 'conn-a',
			sessionId: 's-a',
			mute: false,
			deaf: false,
			selfMute: false,
			selfDeaf: false,
			selfVideo: false,
			selfStream: false,
			suppress: false,
			p2p: true,
			joinedAt: Date.now(),
		});
		busA.setVoiceState({
			guildId: null,
			channelId: '9001',
			userId: '1002',
			connectionId: 'conn-b',
			sessionId: 's-b',
			mute: false,
			deaf: false,
			selfMute: false,
			selfDeaf: false,
			selfVideo: false,
			selfStream: false,
			suppress: false,
			p2p: true,
			joinedAt: Date.now(),
		});
		const svcA = new SyncGatewayService(busA);
		const svcB = new SyncGatewayService(busB);
		await svcA.createCall(
			createChannelID(9001n),
			'msg-call-1',
			'automatic',
			[],
			['1001', '1002'],
		);
		await busB.syncFromRemote(true);

		// Concurrent disconnect before either commits
		await Promise.all([
			svcA.disconnectVoiceUserIfInChannel({
				channelId: createChannelID(9001n),
				userId: createUserID(1001n),
			}),
			svcB.disconnectVoiceUserIfInChannel({
				channelId: createChannelID(9001n),
				userId: createUserID(1002n),
			}),
		]);
		await Promise.all([busA.syncFromRemote(true), busB.syncFromRemote(true)]);

		expect(busA.getCall('9001')).toBeNull();
		expect(busB.getCall('9001')).toBeNull();
		expect([...eventsA, ...eventsB].some((e) => e.event === 'CALL_DELETE')).toBe(true);
		busA.unsubscribe(subA);
		busB.unsubscribe(subB);
	});

	it('delivers IDENTIFY, VOICE_STATE_UPDATE, mute, VOICE_SIGNAL, and HEARTBEAT across instances over HTTP gateway', async () => {
		const {createChannelID} = await import('@app/api/BrandedTypes');
		remoteState.snapshot = null;
		remoteState.etag = 'etag-http-1';
		const busA = new SyncRealtimeBus();
		const busB = new SyncRealtimeBus();
		const runtimeA: SyncGatewayRuntimeHandle = {
			bus: busA,
			gatewayService: new SyncGatewayService(busA),
			ensureReady: async () => {},
			flushPersistence: async () => {
				await busA.flushPendingWrites();
			},
		};
		const runtimeB: SyncGatewayRuntimeHandle = {
			bus: busB,
			gatewayService: new SyncGatewayService(busB),
			ensureReady: async () => {},
			flushPersistence: async () => {
				await busB.flushPendingWrites();
			},
		};

		const postJson = async (runtime: SyncGatewayRuntimeHandle, path: string, body: unknown) => {
			const req = new Request(`https://sync.example${path}`, {
				method: 'POST',
				headers: {'Content-Type': 'application/json'},
				body: JSON.stringify(body),
			});
			const res = await handleSyncGatewayHttpRequest(req, runtime);
			expect(res).not.toBeNull();
			return res!.status === 204 ? null : ((await res!.json()) as Record<string, unknown>);
		};

		const idA = (await postJson(runtimeA, '/gateway/http/send', {
			payload: {op: 2, d: {token: 'valid-user-a'}},
		}))!;
		expect(idA.ok).toBe(true);
		expect(typeof idA.httpToken).toBe('string');
		expect((idA.frames as Array<{t?: string}>).some((f) => f.t === 'READY')).toBe(true);

		const idB = (await postJson(runtimeB, '/gateway/http/send', {
			payload: {op: 2, d: {token: 'valid-user-b'}},
		}))!;
		expect(idB.ok).toBe(true);
		expect(typeof idB.httpToken).toBe('string');

		const joinA = (await postJson(runtimeA, '/gateway/http/send', {
			httpToken: idA.httpToken,
			seq: idA.seq,
			payload: {
				op: 4,
				d: {channel_id: '9001', guild_id: null, self_mute: false, self_deaf: false, self_video: false, p2p: true},
			},
		}))!;
		const vsuA = (joinA.frames as Array<{t?: string; d?: {connection_id?: string}}>).find(
			(f) => f.t === 'VOICE_SERVER_UPDATE',
		);
		expect(vsuA?.d?.connection_id).toBeTruthy();
		await runtimeA.gatewayService.createCall(createChannelID(9001n), 'msg-http-call', 'automatic', ['1002'], ['1001', '1002']);

		const joinB = (await postJson(runtimeB, '/gateway/http/send', {
			httpToken: idB.httpToken,
			seq: idB.seq,
			payload: {
				op: 4,
				d: {channel_id: '9001', guild_id: null, self_mute: false, self_deaf: false, self_video: false, p2p: true},
			},
		}))!;
		const vsuB = (joinB.frames as Array<{t?: string; d?: {connection_id?: string}}>).find(
			(f) => f.t === 'VOICE_SERVER_UPDATE',
		);
		expect(vsuB?.d?.connection_id).toBeTruthy();

		// B mutes on runtimeB -> A polls runtimeA and receives self_mute: true + VOICE_SIGNAL
		await postJson(runtimeB, '/gateway/http/send', {
			httpToken: idB.httpToken,
			seq: joinB.seq,
			payloads: [
				{
					op: 4,
					d: {
						channel_id: '9001',
						guild_id: null,
						self_mute: true,
						self_deaf: false,
						self_video: false,
						connection_id: vsuB!.d!.connection_id,
					},
				},
				{
					op: 13,
					d: {
						channel_id: '9001',
						guild_id: null,
						to: vsuA!.d!.connection_id,
						data: {t: 'tracks', v: 1, tracks: [{src: 'microphone', sid: 's1', m: true}]},
					},
				},
			],
		});

		const hbA = (await postJson(runtimeA, '/gateway/http/send', {
			httpToken: idA.httpToken,
			seq: joinA.seq,
			payload: {op: 1, d: 1},
		}))!;
		expect((hbA.frames as Array<{op?: number}>).some((f) => f.op === 11)).toBe(true);

		const pollA = (await postJson(runtimeA, '/gateway/http/poll', {
			httpToken: idA.httpToken,
			deliveredIds: idA.deliveredIds ?? [],
			seq: hbA.seq,
			waitMs: 500,
		}))!;
		const framesA = pollA.frames as Array<{t?: string; d?: Record<string, unknown>}>;
		expect(
			framesA.some((f) => f.t === 'VOICE_STATE_UPDATE' && f.d?.user_id === '1002' && f.d?.self_mute === true),
		).toBe(true);
		expect(framesA.some((f) => f.t === 'VOICE_SIGNAL' && f.d?.user_id === '1002')).toBe(true);

		await postJson(runtimeA, '/gateway/http/disconnect', {httpToken: idA.httpToken, code: 1000});
		const pollB = (await postJson(runtimeB, '/gateway/http/poll', {
			httpToken: idB.httpToken,
			deliveredIds: idB.deliveredIds ?? [],
			seq: joinB.seq,
			waitMs: 500,
		}))!;
		const framesB = pollB.frames as Array<{t?: string; d?: Record<string, unknown>}>;
		expect(
			framesB.some(
				(f) =>
					f.t === 'CALL_UPDATE' &&
					Array.isArray(f.d?.voice_states) &&
					!(f.d.voice_states as Array<{user_id?: string}>).some((vs) => vs.user_id === '1001'),
			),
		).toBe(true);
	});

	it('routes calls through LiveKit SFU by default when configured even if client sends p2p: true', async () => {
		const {getSyncVoiceCapabilities} = await import('@app/SyncRealtimeBus');
		const savedUrl = process.env.FLUXER_LIVEKIT_URL;
		const savedKey = process.env.FLUXER_LIVEKIT_API_KEY;
		const savedSecret = process.env.FLUXER_LIVEKIT_API_SECRET;
		const savedPreferP2p = process.env.SYNC_VOICE_PREFER_P2P;
		process.env.FLUXER_LIVEKIT_URL = 'wss://sync.livekit.cloud';
		process.env.FLUXER_LIVEKIT_API_KEY = 'devkey123456';
		process.env.FLUXER_LIVEKIT_API_SECRET = 'devsecret12345678901234567890123456';
		delete process.env.SYNC_VOICE_PREFER_P2P;
		try {
			expect(getSyncVoiceCapabilities()).toMatchObject({mode: 'livekit', sfu_configured: true});
			remoteState.snapshot = null;
			remoteState.etag = 'etag-sfu-1';
			const bus = new SyncRealtimeBus();
			const runtime: SyncGatewayRuntimeHandle = {
				bus,
				gatewayService: new SyncGatewayService(bus),
				ensureReady: async () => {},
				flushPersistence: async () => {
					await bus.flushPendingWrites();
				},
			};
			const postJson = async (path: string, body: Record<string, unknown>) => {
				const req = new Request(`https://fluxer-tau.vercel.app${path}`, {
					method: 'POST',
					headers: {'content-type': 'application/json'},
					body: JSON.stringify(body),
				});
				const res = await handleSyncGatewayHttpRequest(req, runtime);
				return (await res!.json()) as Record<string, unknown>;
			};

			const idA = await postJson('/gateway/http/send', {
				payload: {op: 2, d: {token: 'valid-user-a'}},
			});
			const joinSfu = await postJson('/gateway/http/send', {
				httpToken: idA.httpToken,
				seq: idA.seq,
				payload: {
					op: 4,
					d: {channel_id: '9001', guild_id: null, self_mute: false, self_deaf: false, p2p: true},
				},
			});
			const vsu = (
				joinSfu.frames as Array<{
					t?: string;
					d?: {p2p?: boolean; endpoint?: string; token?: string; connection_id?: string};
				}>
			).find((f) => f.t === 'VOICE_SERVER_UPDATE');
			expect(vsu?.d?.p2p).toBe(false);
			expect(vsu?.d?.endpoint).toBe('wss://sync.livekit.cloud');
			expect(typeof vsu?.d?.token).toBe('string');
			expect(vsu!.d!.token!.split('.').length).toBe(3);
		} finally {
			if (savedUrl === undefined) delete process.env.FLUXER_LIVEKIT_URL;
			else process.env.FLUXER_LIVEKIT_URL = savedUrl;
			if (savedKey === undefined) delete process.env.FLUXER_LIVEKIT_API_KEY;
			else process.env.FLUXER_LIVEKIT_API_KEY = savedKey;
			if (savedSecret === undefined) delete process.env.FLUXER_LIVEKIT_API_SECRET;
			else process.env.FLUXER_LIVEKIT_API_SECRET = savedSecret;
			if (savedPreferP2p === undefined) delete process.env.SYNC_VOICE_PREFER_P2P;
			else process.env.SYNC_VOICE_PREFER_P2P = savedPreferP2p;
		}
	});
});
