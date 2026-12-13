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
		putFirebaseRealtime: vi.fn(async (rawJson: string) => {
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

import {attachSyncGatewayServer, type SyncGatewayRuntimeHandle} from '@app/SyncGatewayServer';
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
});
