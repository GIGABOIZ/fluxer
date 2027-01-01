// SPDX-License-Identifier: AGPL-3.0-or-later

import crypto from 'node:crypto';
import type http from 'node:http';
import {type ChannelID, createChannelID, createGuildID, createUserID, type GuildID} from '@app/api/BrandedTypes';
import {ChannelDataRepository} from '@app/api/channel/repositories/ChannelDataRepository';
import {createApiContext} from '@app/api/CreateApiContext';
import {waitUntilVercel} from '@app/api/infrastructure/VercelBlobClient';
import {Logger} from '@app/api/Logger';
import {RequestCacheImpl} from '@app/api/middleware/RequestCacheMiddleware';
import {createGatewayRpcService} from '@app/api/middleware/ServiceMiddleware';
import {getUserRepository} from '@app/api/middleware/ServiceSingletons';
import {buildGuildReadyPayload} from '@app/SyncGuildPayload';
import type {SyncGatewayService} from '@app/SyncGatewayService';
import {
	resolveSyncIceServersAsync,
	resolveSyncLiveKitConfig,
	resolveSyncMaxP2pParticipants,
	serializeVoiceStateWire,
	type SyncGatewaySubscriber,
	type SyncRealtimeBus,
	type SyncRealtimeEvent,
	type SyncVoiceStateRecord,
} from '@app/SyncRealtimeBus';
import {ChannelTypes, Permissions} from '@fluxer/constants/src/ChannelConstants';
import {GatewayCloseCodes, GatewayErrorCodes, GatewayOpcodes} from '@fluxer/constants/src/GatewayConstants';
import {AccessToken} from 'livekit-server-sdk';
import {type RawData, WebSocket, WebSocketServer} from 'ws';

function sanitizeCustomStatusPayload(raw: unknown): Record<string, unknown> | null {
	if (!raw || typeof raw !== 'object') return null;
	const obj = raw as Record<string, unknown>;
	const expiresAt = typeof obj.expires_at === 'string' && obj.expires_at.length > 0 ? obj.expires_at : null;
	if (expiresAt !== null) {
		const ts = Date.parse(expiresAt);
		if (!Number.isFinite(ts) || ts <= Date.now()) {
			return null;
		}
	}
	const text = typeof obj.text === 'string' ? obj.text.trim().slice(0, 128) : null;
	const emojiId = typeof obj.emoji_id === 'string' && obj.emoji_id.length > 0 ? obj.emoji_id : null;
	const emojiName = typeof obj.emoji_name === 'string' && obj.emoji_name.length > 0 ? obj.emoji_name.slice(0, 64) : null;
	const emojiAnimated = typeof obj.emoji_animated === 'boolean' ? obj.emoji_animated : undefined;
	if (!text && !emojiId && !emojiName) return null;
	const out: Record<string, unknown> = {};
	if (text) out.text = text;
	if (emojiId) out.emoji_id = emojiId;
	if (emojiName) out.emoji_name = emojiName;
	if (emojiAnimated !== undefined) out.emoji_animated = emojiAnimated;
	if (expiresAt) out.expires_at = expiresAt;
	return out;
}

interface SocketState {
	send: (payload: Record<string, unknown>) => void;
	close: (code: number, reason: string) => void;
	subscribeToBus: boolean;
	socketToken: string;
	sessionId: string;
	userId: string | null;
	sessionIdHashBase64: string | null;
	guildIds: Set<string>;
	friendIds: Set<string>;
	seq: number;
	clientIp: string | null;
	activeVoiceChannelId: string | null;
	activeVoiceGuildId: string | null;
	activeVoiceConnectionId: string | null;
	lastVoiceHeartbeatSentAt?: number;
	reconnectTimer: NodeJS.Timeout | null;
	subscriber: SyncGatewaySubscriber | null;
	messageChain: Promise<void>;
	preBindEventIds?: Array<string>;
}

const pendingCloseCleanupTimers = new Map<string, NodeJS.Timeout>();

function clearPendingCloseCleanup(userId: string): void {
	const timer = pendingCloseCleanupTimers.get(userId);
	if (timer) {
		clearTimeout(timer);
		pendingCloseCleanupTimers.delete(userId);
	}
}

export interface SyncGatewayRuntimeHandle {
	bus: SyncRealtimeBus;
	gatewayService: SyncGatewayService;
	ensureReady: () => Promise<void>;
	flushPersistence: () => Promise<void>;
}

const HEARTBEAT_INTERVAL_MS = 15000;
// Trigger a clean Gateway RECONNECT before Vercel's 300s maxDuration ends
const SERVERLESS_RECONNECT_MS = 255_000;

function extractClientIp(req: http.IncomingMessage): string | null {
	const forwarded = req.headers['x-forwarded-for'];
	const first = Array.isArray(forwarded) ? forwarded[0] : forwarded?.split(',')[0];
	return first?.trim() || req.socket.remoteAddress || null;
}

function sendJson(ws: WebSocket, payload: Record<string, unknown>): void {
	if (ws.readyState !== WebSocket.OPEN) {
		return;
	}
	ws.send(JSON.stringify(payload));
}

function sendDispatch(state: SocketState, event: string, data: unknown): void {
	state.seq += 1;
	state.send({
		op: GatewayOpcodes.DISPATCH,
		s: state.seq,
		t: event,
		d: data,
	});
}

function sendGatewayError(state: SocketState, code: string, message: string): void {
	state.send({
		op: GatewayOpcodes.GATEWAY_ERROR,
		d: {code, message},
	});
}

function schedulePersistenceFlush(runtime: SyncGatewayRuntimeHandle): void {
	const promise = runtime.flushPersistence().catch((error) => {
		Logger.warn({error}, '[SYNC Gateway] Failed to flush persistence');
	});
	waitUntilVercel(promise);
}

async function flushPersistenceNow(runtime: SyncGatewayRuntimeHandle): Promise<void> {
	const promise = runtime.flushPersistence().catch((error) => {
		Logger.warn({error}, '[SYNC Gateway] Failed to flush persistence');
	});
	waitUntilVercel(promise);
	await promise;
}

function isVisibleOnlineStatus(status: string | null | undefined): boolean {
	if (!status) return false;
	const normalized = status.toLowerCase();
	return normalized !== 'offline' && normalized !== 'invisible';
}

function toPublicPresence(
	status: string,
	afk: boolean,
	customStatus: unknown | null,
): {status: string; afk: boolean; custom_status: unknown | null} {
	if (status.toLowerCase() === 'invisible') {
		return {status: 'offline', afk: false, custom_status: null};
	}
	return {status, afk, custom_status: customStatus};
}

async function broadcastPresenceToPeers(params: {
	bus: SyncRealtimeBus;
	state: SocketState;
	userPartial: Record<string, unknown>;
	status: string;
	afk: boolean;
	customStatus: unknown | null;
}): Promise<void> {
	const {bus, state, userPartial, status, afk, customStatus} = params;
	if (!state.userId) return;
	const publicPresence = toPublicPresence(status, afk, customStatus);

	for (const guildId of state.guildIds) {
		bus.publishEvent({
			target: {kind: 'guild', guildId},
			event: 'PRESENCE_UPDATE',
			data: {
				guild_id: guildId,
				user: userPartial,
				...publicPresence,
			},
		});
	}

	const friendRecipients = [...state.friendIds].filter((id) => id !== state.userId);
	if (friendRecipients.length > 0) {
		bus.publishEvent({
			target: {kind: 'users', userIds: friendRecipients},
			event: 'PRESENCE_UPDATE',
			data: {
				user: userPartial,
				...publicPresence,
			},
		});
	}

	// Deliver true status (including 'invisible') to the user's own sessions for multi-device sync
	bus.publishEvent({
		target: {kind: 'user', userId: state.userId},
		event: 'PRESENCE_UPDATE',
		data: {
			user: userPartial,
			status,
			afk,
			custom_status: customStatus,
		},
	});
}

async function leaveActiveVoice(
	runtime: SyncGatewayRuntimeHandle,
	state: SocketState,
	reason: 'ended' | 'disconnect' | 'stale_disconnect' = 'ended',
): Promise<void> {
	if (!state.userId || !state.activeVoiceChannelId) {
		return;
	}
	const prevChannelId = state.activeVoiceChannelId;
	const prevGuildId = state.activeVoiceGuildId;
	const prevConnectionId = state.activeVoiceConnectionId;

	state.activeVoiceChannelId = null;
	state.activeVoiceGuildId = null;
	state.activeVoiceConnectionId = null;

	await runtime.gatewayService.disconnectVoiceUserIfInChannel({
		guildId: prevGuildId ? createGuildID(BigInt(prevGuildId)) : undefined,
		channelId: createChannelID(BigInt(prevChannelId)),
		userId: createUserID(BigInt(state.userId)),
		connectionId: prevConnectionId ?? undefined,
		reason,
	});
	await flushPersistenceNow(runtime);
}

async function authenticateSessionToken(
	state: SocketState,
	token: string,
): Promise<Record<string, unknown> | null> {
	const apiContext = createApiContext({
		requestId: crypto.randomUUID(),
		clientIp: state.clientIp,
		userAgent: null,
		locale: 'en-US',
		blockedNetworkSignIn: null,
	});
	const requestCache = new RequestCacheImpl();
	try {
		const rpc = createGatewayRpcService(apiContext, requestCache);
		return (await rpc.handleSessionRequest({
			token,
			version: 1,
			requestCache,
			ip: state.clientIp ?? undefined,
			threadChannelsCapable: true,
			guildVisitsCapable: true,
		})) as Record<string, unknown>;
	} catch (error) {
		Logger.warn({error}, '[SYNC Gateway] Session authentication failed');
		return null;
	} finally {
		requestCache.clear();
	}
}

function replayActiveCalls(runtime: SyncGatewayRuntimeHandle, state: SocketState, privateChannels: ReadonlyArray<{id: string}>): void {
	for (const ch of privateChannels) {
		const activeCall = runtime.bus.getCall(ch.id);
		if (!activeCall) continue;
		const caller = runtime.bus.getCallCaller(ch.id);
		sendDispatch(state, 'CALL_CREATE', {
			channel_id: activeCall.channel_id,
			message_id: activeCall.message_id,
			region: activeCall.region,
			ringing: activeCall.ringing,
			voice_states: activeCall.voice_states,
			...(caller ? {caller} : {}),
		});
	}
}

async function establishSessionBinding(
	runtime: SyncGatewayRuntimeHandle,
	state: SocketState,
	d: Record<string, unknown>,
	mode: 'identify' | 'resume',
): Promise<void> {
	const token = typeof d.token === 'string' ? d.token.trim() : '';
	if (!token) {
		state.close(GatewayCloseCodes.AUTHENTICATION_FAILED, 'Missing authentication token');
		return;
	}

	const requestedSessionId = typeof d.session_id === 'string' ? d.session_id.trim() : '';
	if (mode === 'resume' && !requestedSessionId) {
		state.send({op: GatewayOpcodes.INVALID_SESSION, d: false});
		return;
	}

	const sessionData = await authenticateSessionToken(state, token);
	if (!sessionData) {
		state.close(GatewayCloseCodes.AUTHENTICATION_FAILED, 'Authentication failed');
		return;
	}

	await runtime.bus.syncFromRemote(mode === 'identify', true).catch(() => {});
	state.preBindEventIds = runtime.bus.getRecentEventIds();

	const sessionUser = sessionData.user as Record<string, unknown> & {id: string};
	const uidStr = sessionUser.id;
	const uid = createUserID(BigInt(uidStr));
	state.userId = uidStr;
	clearPendingCloseCleanup(uidStr);
	state.sessionIdHashBase64 = crypto
		.createHash('sha256')
		.update(token)
		.digest('base64url');
	if (mode === 'resume' && requestedSessionId) {
		state.sessionId = requestedSessionId;
		if (typeof d.seq === 'number' && Number.isFinite(d.seq) && d.seq > state.seq) {
			state.seq = d.seq;
		}
	}

	const existingVoice = runtime.bus.getUserActiveVoiceState(uidStr);
	if (existingVoice) {
		state.activeVoiceChannelId = existingVoice.channelId;
		state.activeVoiceGuildId = existingVoice.guildId;
		state.activeVoiceConnectionId = existingVoice.connectionId;
		runtime.bus.setVoiceState({
			...existingVoice,
			sessionId: state.sessionId,
			socketToken: state.socketToken,
			lastHeartbeatAt: Date.now(),
		});
		runtime.gatewayService.reconcileEmptyVoiceChannel(existingVoice.channelId);
	}

	const rawGuilds = (sessionData.guilds as Array<{id: string}> | undefined) ?? [];
	const builtGuilds = (
		await Promise.all(
			rawGuilds.map((g) =>
				buildGuildReadyPayload({
					guildId: createGuildID(BigInt(g.id)),
					userId: uid,
					gatewayService: runtime.gatewayService,
					bus: runtime.bus,
				}),
			),
		)
	).filter((g): g is NonNullable<typeof g> => g !== null);

	state.guildIds.clear();
	for (const g of builtGuilds) {
		state.guildIds.add(g.id);
	}

	const relationships = (sessionData.relationships as Array<{id?: string; user?: {id: string}}> | undefined) ?? [];
	state.friendIds.clear();
	for (const rel of relationships) {
		const fid = rel.user?.id ?? rel.id;
		if (fid && fid !== uidStr) {
			state.friendIds.add(fid);
		}
	}

	const privateChannels =
		(sessionData.private_channels as Array<{id: string; recipients?: Array<{id: string}>}> | undefined) ?? [];

	const initialPresenceData = d.presence as
		| {status?: string; afk?: boolean; custom_status?: unknown}
		| undefined;
	const userSettings = sessionData.user_settings as
		| {status?: string; custom_status?: unknown}
		| null
		| undefined;
	const initialStatus = initialPresenceData?.status || userSettings?.status || 'online';
	const initialCustomStatus = sanitizeCustomStatusPayload(
		initialPresenceData?.custom_status ?? userSettings?.custom_status ?? null,
	);
	const initialAfk = Boolean(initialPresenceData?.afk);

	runtime.bus.setPresence({
		userId: uidStr,
		status: initialStatus,
		afk: initialAfk,
		customStatus: initialCustomStatus,
		updatedAt: Date.now(),
	});

	if (state.subscriber) {
		runtime.bus.unsubscribe(state.subscriber);
	}
	const subscriber: SyncGatewaySubscriber = {
		sessionId: state.sessionId,
		userId: uidStr,
		guildIds: state.guildIds,
		addGuild: (guildId: string) => state.guildIds.add(guildId),
		removeGuild: (guildId: string) => state.guildIds.delete(guildId),
		onRealtimeEvent: (evt: SyncRealtimeEvent) => {
			if (evt.event === '__SYNC_GATEWAY_ERROR__') {
				const err = evt.data as {code?: string; message?: string} | null;
				if (err?.code && err?.message) {
					sendGatewayError(state, err.code, err.message);
				}
				return;
			}
			sendDispatch(state, evt.event, evt.data);
		},
		terminateIfMatches: (sessionIdHashes?: ReadonlyArray<string>) => {
			if (
				!sessionIdHashes ||
				sessionIdHashes.length === 0 ||
				(state.sessionIdHashBase64 && sessionIdHashes.includes(state.sessionIdHashBase64))
			) {
				state.close(GatewayCloseCodes.AUTHENTICATION_FAILED, 'Session terminated');
			}
		},
	};
	if (state.subscribeToBus) {
		state.subscriber = subscriber;
		runtime.bus.subscribe(subscriber);
	}

	const userRepo = getUserRepository();
	const userPartial: Record<string, unknown> = {
		id: sessionUser.id,
		username: sessionUser.username,
		discriminator: sessionUser.discriminator,
		avatar: sessionUser.avatar ?? null,
		avatar_color: sessionUser.avatar_color ?? null,
		global_name: sessionUser.global_name ?? null,
		bot: Boolean(sessionUser.bot),
		system: Boolean(sessionUser.system),
		flags: sessionUser.flags ?? 0,
	};

	if (mode === 'resume') {
		sendDispatch(state, 'RESUMED', {});
		replayActiveCalls(runtime, state, privateChannels);
		if (existingVoice) {
			for (const vs of runtime.bus.getChannelVoiceStates(existingVoice.channelId)) {
				sendDispatch(state, 'VOICE_STATE_UPDATE', serializeVoiceStateWire(vs));
			}
			await flushPersistenceNow(runtime);
		} else {
			schedulePersistenceFlush(runtime);
		}
		await broadcastPresenceToPeers({
			bus: runtime.bus,
			state,
			userPartial,
			status: initialStatus,
			afk: initialAfk,
			customStatus: initialCustomStatus,
		});
		return;
	}

	const readyPresences: Array<Record<string, unknown>> = [];
	const peerUserIds = new Set<string>(state.friendIds);
	for (const ch of privateChannels) {
		for (const recipient of ch.recipients ?? []) {
			peerUserIds.add(recipient.id);
		}
	}
	for (const peerId of peerUserIds) {
		const peerPresence = runtime.bus.getPresence(peerId);
		const isOnline = peerPresence
			? isVisibleOnlineStatus(peerPresence.status)
			: runtime.bus.hasLocalSubscriber(peerId);
		if (isOnline) {
			const peerUser = await userRepo.findUnique(createUserID(BigInt(peerId))).catch(() => null);
			if (peerUser) {
				const publicPeer = toPublicPresence(
					peerPresence?.status ?? 'online',
					peerPresence?.afk ?? false,
					peerPresence?.customStatus ?? null,
				);
				readyPresences.push({
					user: {
						id: peerUser.id.toString(),
						username: peerUser.username,
						discriminator: peerUser.discriminator.toString().padStart(4, '0'),
						avatar: peerUser.avatarHash ?? null,
						avatar_color: peerUser.avatarColor ?? null,
						global_name: peerUser.globalName ?? null,
						bot: peerUser.isBot,
						system: peerUser.isSystem,
						flags: Number(peerUser.flags ?? 0n),
					},
					...publicPeer,
				});
			}
		}
	}

	readyPresences.push({
		user: userPartial,
		status: initialStatus,
		afk: initialAfk,
		custom_status: initialCustomStatus,
	});

	sendDispatch(state, 'READY', {
		...sessionData,
		session_id: state.sessionId,
		guilds: builtGuilds,
		presences: readyPresences,
	});

	replayActiveCalls(runtime, state, privateChannels);

	await broadcastPresenceToPeers({
		bus: runtime.bus,
		state,
		userPartial,
		status: initialStatus,
		afk: initialAfk,
		customStatus: initialCustomStatus,
	});
	if (existingVoice) {
		await flushPersistenceNow(runtime);
	} else {
		schedulePersistenceFlush(runtime);
	}
}

async function handleIdentify(
	runtime: SyncGatewayRuntimeHandle,
	state: SocketState,
	d: Record<string, unknown>,
): Promise<void> {
	await establishSessionBinding(runtime, state, d, 'identify');
}

async function handleResume(
	runtime: SyncGatewayRuntimeHandle,
	state: SocketState,
	d: Record<string, unknown>,
): Promise<void> {
	await establishSessionBinding(runtime, state, d, 'resume');
}

async function handleVoiceStateUpdate(
	runtime: SyncGatewayRuntimeHandle,
	state: SocketState,
	d: Record<string, unknown>,
): Promise<void> {
	if (!state.userId) {
		sendGatewayError(state, GatewayErrorCodes.VOICE_USER_MISMATCH, 'Not authenticated');
		return;
	}
	await runtime.bus.syncFromRemote(false, true);

	const rawChannelId = typeof d.channel_id === 'string' && d.channel_id.trim() ? d.channel_id.trim() : null;
	const rawGuildId = typeof d.guild_id === 'string' && d.guild_id.trim() ? d.guild_id.trim() : null;
	const leaveConnectionId =
		typeof d.connection_id === 'string' && d.connection_id.trim() ? d.connection_id.trim() : null;
	if (!rawChannelId) {
		if (
			leaveConnectionId &&
			state.activeVoiceConnectionId &&
			leaveConnectionId !== state.activeVoiceConnectionId
		) {
			return;
		}
		await leaveActiveVoice(runtime, state, 'ended');
		return;
	}

	let channelId: ChannelID;
	try {
		channelId = createChannelID(BigInt(rawChannelId));
	} catch {
		sendGatewayError(state, GatewayErrorCodes.VOICE_INVALID_CHANNEL_ID, 'Invalid channel ID');
		return;
	}

	const channelRepo = new ChannelDataRepository();
	const channel = await channelRepo.findUnique(channelId);
	if (!channel) {
		sendGatewayError(state, GatewayErrorCodes.VOICE_CHANNEL_NOT_FOUND, 'Unknown channel');
		return;
	}

	const uid = createUserID(BigInt(state.userId));
	const resolvedGuildId = channel.guildId ? channel.guildId.toString() : null;
	let memberData: unknown;

	if (resolvedGuildId) {
		if (rawGuildId && rawGuildId !== resolvedGuildId) {
			sendGatewayError(state, GatewayErrorCodes.VOICE_INVALID_GUILD_ID, 'Guild mismatch for channel');
			return;
		}
		const guildId = channel.guildId as GuildID;
		const isMember = await runtime.gatewayService.hasGuildMember({guildId, userId: uid});
		if (!isMember) {
			sendGatewayError(state, GatewayErrorCodes.VOICE_MEMBER_NOT_FOUND, 'Not a member of this guild');
			return;
		}
		const canConnect = await runtime.gatewayService.checkPermission({
			guildId,
			userId: uid,
			channelId,
			permission: Permissions.VIEW_CHANNEL | Permissions.CONNECT,
		});
		if (!canConnect) {
			sendGatewayError(state, GatewayErrorCodes.VOICE_PERMISSION_DENIED, 'Missing voice connect permission');
			return;
		}
		const memberLookup = await runtime.gatewayService.getGuildMember({guildId, userId: uid});
		memberData = memberLookup.memberData;
	} else if (channel.type === ChannelTypes.DM || channel.type === ChannelTypes.GROUP_DM) {
		if (!channel.recipientIds.has(uid)) {
			sendGatewayError(state, GatewayErrorCodes.DM_NOT_RECIPIENT, 'Not a participant of this conversation');
			return;
		}
	} else {
		sendGatewayError(state, GatewayErrorCodes.VOICE_INVALID_CHANNEL_TYPE, 'Unsupported voice channel type');
		return;
	}

	const switchingChannel = state.activeVoiceChannelId !== null && state.activeVoiceChannelId !== rawChannelId;
	if (switchingChannel) {
		await leaveActiveVoice(runtime, state);
	}

	const existingState = runtime.bus.getVoiceStateByChannelUser(rawChannelId, state.userId);
	const requestedConnectionId =
		typeof d.connection_id === 'string' && d.connection_id.trim() ? d.connection_id.trim() : null;
	const sameSessionRetry =
		existingState !== null &&
		state.activeVoiceChannelId === rawChannelId &&
		existingState.sessionId === state.sessionId &&
		requestedConnectionId === null;
	const isNewJoin =
		existingState === null ||
		state.activeVoiceChannelId !== rawChannelId ||
		existingState.sessionId !== state.sessionId ||
		requestedConnectionId === null ||
		requestedConnectionId !== existingState.connectionId;
	const connectionId =
		requestedConnectionId ||
		(sameSessionRetry ? existingState.connectionId : null) ||
		(isNewJoin ? crypto.randomBytes(8).toString('hex') : null) ||
		(state.activeVoiceChannelId === rawChannelId && state.activeVoiceConnectionId
			? state.activeVoiceConnectionId
			: null) ||
		existingState?.connectionId ||
		crypto.randomBytes(8).toString('hex');

	state.activeVoiceChannelId = rawChannelId;
	state.activeVoiceGuildId = resolvedGuildId;
	state.activeVoiceConnectionId = connectionId;

	const liveKitConfig = resolveSyncLiveKitConfig();
	const currentChannelParticipants = runtime.bus.getChannelVoiceStates(rawChannelId);
	const uniqueUsers = new Set(currentChannelParticipants.map((p) => p.userId));
	uniqueUsers.add(state.userId);
	const maxP2pParticipants = resolveSyncMaxP2pParticipants();
	const preferSfu = process.env.SYNC_VOICE_PREFER_P2P !== '1';
	const useSfu =
		liveKitConfig !== null &&
		(preferSfu || d.p2p === false || uniqueUsers.size > maxP2pParticipants);

	const existingAloneDeadline =
		uniqueUsers.size === 1 &&
		existingState?.aloneDeadlineAt != null &&
		Number.isFinite(existingState.aloneDeadlineAt)
			? existingState.aloneDeadlineAt
			: null;

	const now = Date.now();
	const record: SyncVoiceStateRecord = {
		guildId: resolvedGuildId,
		channelId: rawChannelId,
		userId: state.userId,
		connectionId,
		sessionId: state.sessionId,
		socketToken: state.socketToken,
		mute: existingState?.mute ?? false,
		deaf: existingState?.deaf ?? false,
		selfMute: Boolean(d.self_mute),
		selfDeaf: Boolean(d.self_deaf),
		selfVideo: Boolean(d.self_video),
		selfStream: Boolean(d.self_stream),
		suppress: false,
		p2p: !useSfu,
		viewerStreamKeys: Array.isArray(d.viewer_stream_keys)
			? (d.viewer_stream_keys as Array<string>)
			: undefined,
		member: memberData,
		joinedAt: existingState?.joinedAt ?? now,
		lastHeartbeatAt: now,
		aloneDeadlineAt: uniqueUsers.size === 1 ? existingAloneDeadline : null,
	};
	runtime.bus.setVoiceState(record);
	runtime.gatewayService.reconcileEmptyVoiceChannel(rawChannelId);
	if (!resolvedGuildId) {
		runtime.bus.recordCallParticipant(rawChannelId, state.userId);
		runtime.gatewayService.reconcileCallRinging(rawChannelId);
	}

	const wireVoiceState = serializeVoiceStateWire(record);
	if (resolvedGuildId) {
		runtime.bus.publishEvent({
			target: {kind: 'guild', guildId: resolvedGuildId},
			event: 'VOICE_STATE_UPDATE',
			data: wireVoiceState,
		});
	} else {
		const recipients = Array.from(channel.recipientIds).map((id) => id.toString());
		runtime.bus.publishEvent({
			target: {kind: 'users', userIds: recipients},
			event: 'VOICE_STATE_UPDATE',
			data: wireVoiceState,
		});

		const activeCall = runtime.bus.getCall(rawChannelId);
		if (activeCall) {
			activeCall.ringing = activeCall.ringing.filter((id) => id !== state.userId);
			const nextVoiceStates = activeCall.voice_states.filter((vs) => vs.user_id !== state.userId);
			nextVoiceStates.push({
				user_id: state.userId,
				session_id: state.sessionId,
				self_mute: record.selfMute,
				self_deaf: record.selfDeaf,
				self_video: record.selfVideo,
				...(record.viewerStreamKeys ? {viewer_stream_keys: record.viewerStreamKeys} : {}),
			});
			activeCall.voice_states = nextVoiceStates;
			runtime.bus.setCall(rawChannelId, activeCall);
			runtime.bus.publishEvent({
				target: {kind: 'users', userIds: activeCall.recipients},
				event: 'CALL_UPDATE',
				data: {
					channel_id: activeCall.channel_id,
					message_id: activeCall.message_id,
					region: activeCall.region,
					ringing: activeCall.ringing,
					voice_states: activeCall.voice_states,
				},
			});
		}
	}

	if (isNewJoin) {
		// Flush before delivering VOICE_SERVER_UPDATE so peer instances immediately see this user's voice state for WebRTC signals
		await flushPersistenceNow(runtime);
		// Provide existing channel peers to newly joined client immediately
		for (const peer of runtime.bus.getChannelVoiceStates(rawChannelId)) {
			if (peer.userId !== state.userId) {
				sendDispatch(state, 'VOICE_STATE_UPDATE', serializeVoiceStateWire(peer));
			}
		}
		if (useSfu && liveKitConfig) {
			const accessToken = new AccessToken(liveKitConfig.apiKey, liveKitConfig.apiSecret, {
				identity: `user_${state.userId}_${connectionId}`,
				ttl: '2h',
			});
			accessToken.addGrant({
				roomJoin: true,
				room: rawChannelId,
				canPublish: true,
				canSubscribe: true,
				canPublishData: true,
			});
			const sfuToken = await accessToken.toJwt();
			sendDispatch(state, 'VOICE_SERVER_UPDATE', {
				p2p: false,
				endpoint: liveKitConfig.url,
				token: sfuToken,
				connection_id: connectionId,
				...(resolvedGuildId ? {guild_id: resolvedGuildId} : {}),
				channel_id: rawChannelId,
			});
			return;
		}
		sendDispatch(state, 'VOICE_SERVER_UPDATE', {
			p2p: true,
			ice_servers: await resolveSyncIceServersAsync(state.userId),
			connection_id: connectionId,
			...(resolvedGuildId ? {guild_id: resolvedGuildId} : {}),
			channel_id: rawChannelId,
		});
		return;
	}

	schedulePersistenceFlush(runtime);
}

async function handleVoiceSignal(
	runtime: SyncGatewayRuntimeHandle,
	state: SocketState,
	d: Record<string, unknown>,
): Promise<void> {
	if (!state.userId) return;
	const channelId = typeof d.channel_id === 'string' ? d.channel_id : '';
	const to = typeof d.to === 'string' ? d.to : '';
	if (!channelId || !to || d.data === undefined) return;

	await runtime.bus.syncFromRemote();
	let senderState = runtime.bus.getVoiceStateByChannelUser(channelId, state.userId);
	let targetState =
		runtime.bus.getVoiceStateByConnectionId(channelId, to) ??
		runtime.bus.getVoiceStateByChannelUser(channelId, to);
	if (!senderState || !targetState) {
		await runtime.bus.syncFromRemote(true);
		senderState = runtime.bus.getVoiceStateByChannelUser(channelId, state.userId);
		targetState =
			runtime.bus.getVoiceStateByConnectionId(channelId, to) ??
			runtime.bus.getVoiceStateByChannelUser(channelId, to);
	}
	if (!senderState || !targetState) {
		return;
	}
	if (targetState.connectionId === senderState.connectionId) {
		return;
	}

	runtime.bus.publishEvent({
		target: {kind: 'user', userId: targetState.userId},
		event: 'VOICE_SIGNAL',
		data: {
			...(targetState.guildId ? {guild_id: targetState.guildId} : {}),
			channel_id: channelId,
			from: senderState.connectionId,
			user_id: state.userId,
			data: d.data,
		},
	});
	const flushPromise = runtime.bus.flushPendingWrites().catch(() => {});
	waitUntilVercel(flushPromise);
}

interface ParsedLazySubscriptionTarget {
	guildId: string;
	channelIds: Array<string>;
}

function extractGuildRequestTargets(op: number, d: Record<string, unknown>): Array<ParsedLazySubscriptionTarget> {
	if (op === GatewayOpcodes.LAZY_REQUEST && d.subscriptions && typeof d.subscriptions === 'object') {
		const targets: Array<ParsedLazySubscriptionTarget> = [];
		for (const [guildId, rawSub] of Object.entries(d.subscriptions as Record<string, unknown>)) {
			if (!guildId || !rawSub || typeof rawSub !== 'object') continue;
			const sub = rawSub as Record<string, unknown>;
			const channelMap =
				(sub.member_list_channels && typeof sub.member_list_channels === 'object'
					? (sub.member_list_channels as Record<string, unknown>)
					: null) ??
				(sub.channels && typeof sub.channels === 'object' ? (sub.channels as Record<string, unknown>) : null);
			const channelIds = channelMap ? Object.keys(channelMap).filter(Boolean) : [];
			targets.push({guildId, channelIds});
		}
		return targets;
	}
	const rawGuildId = typeof d.guild_id === 'string' ? d.guild_id : '';
	if (!rawGuildId) return [];
	const channelId = typeof d.channel_id === 'string' && d.channel_id ? [d.channel_id] : [];
	return [{guildId: rawGuildId, channelIds: channelId}];
}

async function handleGuildMemberRequest(
	runtime: SyncGatewayRuntimeHandle,
	state: SocketState,
	op: number,
	d: Record<string, unknown>,
): Promise<void> {
	if (!state.userId) return;
	const targets = extractGuildRequestTargets(op, d);
	if (targets.length === 0) return;

	const uid = createUserID(BigInt(state.userId));
	for (const target of targets) {
		const rawGuildId = target.guildId;
		let guildId: GuildID;
		try {
			guildId = createGuildID(BigInt(rawGuildId));
		} catch {
			continue;
		}
		if (!(await runtime.gatewayService.hasGuildMember({guildId, userId: uid}))) {
			continue;
		}

		const {members} = await runtime.gatewayService.listGuildMembers({guildId, limit: 1000, offset: 0});
		const presences = members
			.map((member) => {
				const presence = runtime.bus.getPresence(member.user.id);
				const isOnline = presence
					? isVisibleOnlineStatus(presence.status)
					: runtime.bus.hasLocalSubscriber(member.user.id);
				if (!isOnline) return null;
				const publicPresence = toPublicPresence(
					presence?.status ?? 'online',
					presence?.afk ?? false,
					presence?.customStatus ?? null,
				);
				return {
					guild_id: rawGuildId,
					user: member.user,
					...publicPresence,
				};
			})
			.filter((entry): entry is NonNullable<typeof entry> => entry !== null);

		if (op === GatewayOpcodes.REQUEST_GUILD_MEMBERS) {
			const nonce = typeof d.nonce === 'string' ? d.nonce : undefined;
			sendDispatch(state, 'GUILD_MEMBERS_CHUNK', {
				guild_id: rawGuildId,
				members,
				chunk_index: 0,
				chunk_count: 1,
				presences,
				...(nonce ? {nonce} : {}),
			});
			continue;
		}

		// LAZY_REQUEST (op 14) -> populate MemberSidebar groups & sorted items
		const onlineMembers: Array<Record<string, unknown>> = [];
		const offlineMembers: Array<Record<string, unknown>> = [];
		for (const member of members) {
			const presence = runtime.bus.getPresence(member.user.id);
			const isOnline = presence
				? isVisibleOnlineStatus(presence.status)
				: runtime.bus.hasLocalSubscriber(member.user.id);
			if (isOnline) {
				onlineMembers.push({
					member: {
						...member,
						presence: {
							status: presence?.status ?? 'online',
							custom_status: presence?.customStatus ?? null,
						},
					},
				});
			} else {
				offlineMembers.push({
					member: {
						...member,
						presence: {status: 'offline', custom_status: null},
					},
				});
			}
		}

		const items: Array<Record<string, unknown>> = [];
		const groups: Array<{id: string; count: number}> = [];
		if (onlineMembers.length > 0) {
			groups.push({id: 'online', count: onlineMembers.length});
			items.push({group: {id: 'online', count: onlineMembers.length}});
			items.push(...onlineMembers);
		}
		if (offlineMembers.length > 0) {
			groups.push({id: 'offline', count: offlineMembers.length});
			items.push({group: {id: 'offline', count: offlineMembers.length}});
			items.push(...offlineMembers);
		}

		const listChannels = target.channelIds.length > 0 ? target.channelIds : [undefined];
		for (const channelId of listChannels) {
			sendDispatch(state, 'GUILD_MEMBER_LIST_UPDATE', {
				guild_id: rawGuildId,
				id: 'everyone',
				...(channelId ? {channel_id: channelId} : {}),
				member_count: members.length,
				online_count: onlineMembers.length,
				groups,
				ops:
					items.length > 0
						? [{op: 'SYNC', range: [0, Math.min(items.length - 1, 99)], items: items.slice(0, 100)}]
						: [],
			});
		}
	}
}

async function dispatchGatewayClientOp(
	runtime: SyncGatewayRuntimeHandle,
	state: SocketState,
	op: number | undefined,
	d: Record<string, unknown>,
): Promise<boolean> {
	switch (op) {
		case GatewayOpcodes.HEARTBEAT:
			if (state.userId && state.activeVoiceChannelId) {
				const activeVoice = runtime.bus.getVoiceStateByChannelUser(state.activeVoiceChannelId, state.userId);
				if (activeVoice && Date.now() - activeVoice.joinedAt > 60_000) {
					runtime.bus.setVoiceState({
						...activeVoice,
						joinedAt: Date.now(),
					});
					schedulePersistenceFlush(runtime);
				}
			}
			return false;
		case GatewayOpcodes.IDENTIFY:
			await handleIdentify(runtime, state, d);
			return false;
		case GatewayOpcodes.RESUME:
			await handleResume(runtime, state, d);
			return false;
		case GatewayOpcodes.PRESENCE_UPDATE: {
			if (!state.userId) return false;
			const status = typeof d.status === 'string' ? d.status : 'online';
			const afk = Boolean(d.afk);
			const customStatus = sanitizeCustomStatusPayload(d.custom_status);
			runtime.bus.setPresence({
				userId: state.userId,
				status,
				afk,
				customStatus,
				updatedAt: Date.now(),
			});
			const user = await getUserRepository().findUnique(createUserID(BigInt(state.userId)));
			if (user) {
				await broadcastPresenceToPeers({
					bus: runtime.bus,
					state,
					userPartial: {
						id: user.id.toString(),
						username: user.username,
						discriminator: user.discriminator.toString().padStart(4, '0'),
						avatar: user.avatarHash ?? null,
						avatar_color: user.avatarColor ?? null,
						global_name: user.globalName ?? null,
						bot: user.isBot,
						system: user.isSystem,
						flags: Number(user.flags ?? 0n),
					},
					status,
					afk,
					customStatus,
				});
				return true;
			}
			return false;
		}
		case GatewayOpcodes.VOICE_STATE_UPDATE:
			await handleVoiceStateUpdate(runtime, state, d);
			return true;
		case GatewayOpcodes.VOICE_SIGNAL:
			await handleVoiceSignal(runtime, state, d);
			return true;
		case GatewayOpcodes.REQUEST_GUILD_MEMBERS:
		case GatewayOpcodes.LAZY_REQUEST:
			await handleGuildMemberRequest(runtime, state, op, d);
			return false;
		default:
			return false;
	}
}

interface HttpGatewayTokenClaims {
	u: string;
	s: string;
	h: string | null;
	g: Array<string>;
	f: Array<string>;
	exp: number;
}

const HTTP_GATEWAY_TOKEN_TTL_MS = 12 * 60 * 60_000;
const HTTP_GATEWAY_MAX_POLL_WAIT_MS = 5000;

function getHttpGatewaySigningKey(): Buffer {
	const seed =
		process.env.SYNC_SECRET_SEED?.trim() ||
		process.env.BLOB_READ_WRITE_TOKEN?.trim() ||
		process.env.FIREBASE_DATABASE_URL?.trim() ||
		process.env.VERCEL_PROJECT_ID?.trim() ||
		'sync-local-dev-deterministic-seed';
	return crypto.createHmac('sha256', seed).update('sync:http-gateway-v1').digest();
}

function signHttpGatewayToken(claims: Omit<HttpGatewayTokenClaims, 'exp'>): string {
	const full: HttpGatewayTokenClaims = {...claims, exp: Date.now() + HTTP_GATEWAY_TOKEN_TTL_MS};
	const payloadB64 = Buffer.from(JSON.stringify(full), 'utf8').toString('base64url');
	const sig = crypto.createHmac('sha256', getHttpGatewaySigningKey()).update(payloadB64).digest('base64url');
	return `${payloadB64}.${sig}`;
}

function verifyHttpGatewayToken(rawToken: unknown): HttpGatewayTokenClaims | null {
	if (typeof rawToken !== 'string' || !rawToken.includes('.')) return null;
	const [payloadB64, sigB64] = rawToken.split('.');
	if (!payloadB64 || !sigB64) return null;
	const expectedSig = crypto
		.createHmac('sha256', getHttpGatewaySigningKey())
		.update(payloadB64)
		.digest('base64url');
	if (
		sigB64.length !== expectedSig.length ||
		!crypto.timingSafeEqual(Buffer.from(sigB64), Buffer.from(expectedSig))
	) {
		return null;
	}
	try {
		const parsed = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8')) as HttpGatewayTokenClaims;
		if (
			typeof parsed.u !== 'string' ||
			typeof parsed.s !== 'string' ||
			!Array.isArray(parsed.g) ||
			!Array.isArray(parsed.f) ||
			typeof parsed.exp !== 'number' ||
			Date.now() > parsed.exp
		) {
			return null;
		}
		return parsed;
	} catch {
		return null;
	}
}

function jsonGatewayResponse(payload: unknown, status = 200): Response {
	return new Response(JSON.stringify(payload), {
		status,
		headers: {
			'Content-Type': 'application/json',
			'Cache-Control': 'no-store',
		},
	});
}

export async function handleSyncGatewayHttpRequest(
	request: Request,
	runtime: SyncGatewayRuntimeHandle,
): Promise<Response | null> {
	const pathname = new URL(request.url).pathname.replace(/\/+$/, '');
	if (!pathname.startsWith('/gateway/http/')) {
		return null;
	}
	if (request.method !== 'POST') {
		return jsonGatewayResponse({ok: false, error: 'Method not allowed'}, 405);
	}

	const rawText = await request.text().catch(() => '');
	let body: Record<string, unknown> = {};
	if (rawText.trim()) {
		try {
			body = JSON.parse(rawText) as Record<string, unknown>;
		} catch {
			return jsonGatewayResponse({ok: false, error: 'Invalid JSON body'}, 400);
		}
	}

	const clientIp =
		request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
		request.headers.get('x-real-ip')?.trim() ||
		null;

	if (pathname === '/gateway/http/send') {
		const rawPayloads = Array.isArray(body.payloads)
			? (body.payloads as Array<{op?: number; d?: Record<string, unknown>}>)
			: body.payload && typeof body.payload === 'object'
				? [body.payload as {op?: number; d?: Record<string, unknown>}]
				: [];

		const frames: Array<Record<string, unknown>> = [];
		let closed: {code: number; reason: string} | null = null;
		let claims = verifyHttpGatewayToken(body.httpToken);
		const initialSeq = typeof body.seq === 'number' && Number.isFinite(body.seq) ? body.seq : 0;

		const state: SocketState = {
			send: (payload) => {
				frames.push(payload);
			},
			close: (code, reason) => {
				closed = {code, reason};
			},
			subscribeToBus: false,
			socketToken: claims?.s ?? crypto.randomUUID(),
			sessionId: claims?.s ?? crypto.randomUUID().replace(/-/g, ''),
			userId: claims?.u ?? null,
			sessionIdHashBase64: claims?.h ?? null,
			guildIds: new Set(claims?.g ?? []),
			friendIds: new Set(claims?.f ?? []),
			seq: initialSeq,
			clientIp,
			activeVoiceChannelId: null,
			activeVoiceGuildId: null,
			activeVoiceConnectionId: null,
			reconnectTimer: null,
			subscriber: null,
			messageChain: Promise.resolve(),
		};

		let issuedHttpToken: string | undefined;
		let needsFlush = false;
		let voiceHydrated = false;
		const deliveredIds: Array<string> = [];

		for (const item of rawPayloads) {
			if (closed) break;
			if (!item || typeof item !== 'object') continue;
			const op = item.op;
			const d = item.d && typeof item.d === 'object' ? (item.d as Record<string, unknown>) : {};

			if (op === GatewayOpcodes.IDENTIFY || op === GatewayOpcodes.RESUME) {
				await runtime.ensureReady();
				await dispatchGatewayClientOp(runtime, state, op, d);
				if (state.userId && !closed) {
					claims = {
						u: state.userId,
						s: state.sessionId,
						h: state.sessionIdHashBase64,
						g: [...state.guildIds],
						f: [...state.friendIds],
						exp: Date.now() + HTTP_GATEWAY_TOKEN_TTL_MS,
					};
					issuedHttpToken = signHttpGatewayToken({
						u: state.userId,
						s: state.sessionId,
						h: state.sessionIdHashBase64,
						g: [...state.guildIds],
						f: [...state.friendIds],
					});
					voiceHydrated = true;
					needsFlush = true;
					if (state.preBindEventIds) {
						deliveredIds.push(...state.preBindEventIds);
					}
				}
				continue;
			}

			if (!claims || !state.userId) {
				closed = {code: GatewayCloseCodes.AUTHENTICATION_FAILED, reason: 'Invalid HTTP gateway session'};
				break;
			}

			if (op === GatewayOpcodes.HEARTBEAT) {
				frames.push({op: GatewayOpcodes.HEARTBEAT_ACK});
				const activeVoice = runtime.bus.getUserActiveVoiceState(state.userId);
				const now = Date.now();
				const lastBeat = activeVoice?.lastHeartbeatAt ?? activeVoice?.joinedAt ?? 0;
				if (activeVoice && now - lastBeat > 20_000) {
					runtime.bus.touchVoiceStateHeartbeat(
						activeVoice.channelId,
						activeVoice.userId,
						activeVoice.connectionId,
						now,
					);
					needsFlush = true;
				}
				continue;
			}

			await runtime.ensureReady();
			if (!voiceHydrated) {
				if (!runtime.bus.getUserActiveVoiceState(state.userId)) {
					await runtime.bus.syncFromRemote();
				}
				const existingVoice = runtime.bus.getUserActiveVoiceState(state.userId);
				if (existingVoice) {
					state.activeVoiceChannelId = existingVoice.channelId;
					state.activeVoiceGuildId = existingVoice.guildId;
					state.activeVoiceConnectionId = existingVoice.connectionId;
				}
				voiceHydrated = true;
			}

			const mutated = await dispatchGatewayClientOp(runtime, state, op, d);
			if (mutated) needsFlush = true;
		}

		if (needsFlush) {
			await flushPersistenceNow(runtime);
		}

		return jsonGatewayResponse({
			ok: !closed,
			frames,
			closed,
			seq: state.seq,
			...(issuedHttpToken ? {httpToken: issuedHttpToken} : {}),
			...(deliveredIds.length > 0 ? {deliveredIds} : {}),
		});
	}

	if (pathname === '/gateway/http/poll') {
		const claims = verifyHttpGatewayToken(body.httpToken);
		if (!claims) {
			return jsonGatewayResponse({
				ok: false,
				frames: [],
				closed: {code: GatewayCloseCodes.AUTHENTICATION_FAILED, reason: 'Invalid HTTP gateway session'},
			});
		}

		await runtime.ensureReady();
		const deliveredSet = new Set(
			Array.isArray(body.deliveredIds) ? (body.deliveredIds as Array<string>).slice(-1200) : [],
		);
		let nextSeq = typeof body.seq === 'number' && Number.isFinite(body.seq) ? body.seq : 0;
		const waitMs =
			typeof body.waitMs === 'number' && Number.isFinite(body.waitMs)
				? Math.min(Math.max(0, body.waitMs), HTTP_GATEWAY_MAX_POLL_WAIT_MS)
				: HTTP_GATEWAY_MAX_POLL_WAIT_MS;
		const guildIds = new Set(claims.g);
		let guildChanged = false;
		let closed: {code: number; reason: string} | null = null;
		const frames: Array<Record<string, unknown>> = [];
		const newDeliveredIds: Array<string> = [];

		const drainPending = () => {
			const events = runtime.bus.getRecentEventsForTarget({userId: claims.u, guildIds});
			for (const evt of events) {
				if (deliveredSet.has(evt.id)) continue;
				deliveredSet.add(evt.id);
				newDeliveredIds.push(evt.id);
				if (evt.event === 'GUILD_CREATE') {
					const gid = (evt.data as {id?: string} | null)?.id;
					if (gid && !guildIds.has(gid)) {
						guildIds.add(gid);
						guildChanged = true;
					}
				} else if (evt.event === 'GUILD_DELETE') {
					const gid = (evt.data as {id?: string} | null)?.id;
					if (gid && guildIds.delete(gid)) {
						guildChanged = true;
					}
				}
				if (evt.event === '__SYNC_GATEWAY_ERROR__') {
					const err = evt.data as {code?: string; message?: string} | null;
					if (err?.code && err?.message) {
						frames.push({
							op: GatewayOpcodes.GATEWAY_ERROR,
							d: {code: err.code, message: err.message},
						});
					}
					continue;
				}
				nextSeq += 1;
				frames.push({
					op: GatewayOpcodes.DISPATCH,
					s: nextSeq,
					t: evt.event,
					d: evt.data,
				});
			}
		};

		await runtime.bus.syncFromRemote(false, true).catch(() => {});
		drainPending();

		if (frames.length === 0 && waitMs > 0 && !request.signal.aborted) {
			const HOT_POLL_INTERVAL_MS = 300;
			const IDLE_POLL_INTERVAL_MS = 1000;
			const deadline = Date.now() + waitMs;
			await new Promise<void>((resolve) => {
				let done = false;
				let stepTimer: NodeJS.Timeout | null = null;
				let coalesceTimer: NodeJS.Timeout | null = null;
				let syncing = false;

				const finish = () => {
					if (done) return;
					done = true;
					if (stepTimer) clearTimeout(stepTimer);
					if (coalesceTimer) clearTimeout(coalesceTimer);
					request.signal.removeEventListener('abort', onAbort);
					runtime.bus.unsubscribe(tempSub);
					resolve();
				};
				const onAbort = () => finish();

				const scheduleNextRemoteCheck = () => {
					if (done || request.signal.aborted || closed || frames.length > 0) {
						finish();
						return;
					}
					const remaining = deadline - Date.now();
					if (remaining <= 0) {
						finish();
						return;
					}
					const intervalMs = runtime.bus.isRealtimeHot() ? HOT_POLL_INTERVAL_MS : IDLE_POLL_INTERVAL_MS;
					const delay = Math.min(intervalMs, remaining);
					stepTimer = setTimeout(() => {
						stepTimer = null;
						if (done || request.signal.aborted || closed) {
							finish();
							return;
						}
						if (syncing) {
							scheduleNextRemoteCheck();
							return;
						}
						syncing = true;
						void runtime.bus
							.syncFromRemote(false, false)
							.catch(() => {})
							.finally(() => {
								syncing = false;
								if (done || request.signal.aborted || closed) {
									finish();
									return;
								}
								drainPending();
								if (frames.length > 0) {
									finish();
									return;
								}
								scheduleNextRemoteCheck();
							});
					}, delay);
				};

				const tempSub: SyncGatewaySubscriber = {
					sessionId: claims.s,
					userId: claims.u,
					guildIds,
					addGuild: (gid: string) => {
						if (!guildIds.has(gid)) {
							guildIds.add(gid);
							guildChanged = true;
						}
					},
					removeGuild: (gid: string) => {
						if (guildIds.delete(gid)) {
							guildChanged = true;
						}
					},
					onRealtimeEvent: (evt: SyncRealtimeEvent) => {
						if (deliveredSet.has(evt.id)) return;
						if (!coalesceTimer) {
							coalesceTimer = setTimeout(finish, 12);
						}
					},
					terminateIfMatches: (sessionIdHashes?: ReadonlyArray<string>) => {
						if (!sessionIdHashes || sessionIdHashes.length === 0 || (claims.h && sessionIdHashes.includes(claims.h))) {
							closed = {code: GatewayCloseCodes.AUTHENTICATION_FAILED, reason: 'Session terminated'};
							finish();
						}
					},
				};

				runtime.bus.subscribe(tempSub);
				request.signal.addEventListener('abort', onAbort, {once: true});
				scheduleNextRemoteCheck();
			});

			if (!closed && !request.signal.aborted) {
				drainPending();
			}
		}

		const shouldRefreshToken = guildChanged || Date.now() > claims.exp - HTTP_GATEWAY_TOKEN_TTL_MS / 2;
		const refreshedToken = shouldRefreshToken
			? signHttpGatewayToken({
					u: claims.u,
					s: claims.s,
					h: claims.h,
					g: [...guildIds],
					f: claims.f,
				})
			: undefined;

		return jsonGatewayResponse({
			ok: !closed,
			frames,
			closed,
			seq: nextSeq,
			deliveredIds: newDeliveredIds,
			...(refreshedToken ? {httpToken: refreshedToken} : {}),
		});
	}

	if (pathname === '/gateway/http/disconnect') {
		const claims = verifyHttpGatewayToken(body.httpToken);
		if (!claims) {
			return new Response(null, {status: 204});
		}
		await runtime.ensureReady();
		await runtime.bus.syncFromRemote(true);
		const existingVoice = runtime.bus.getUserActiveVoiceState(claims.u);
		const state: SocketState = {
			send: () => {},
			close: () => {},
			subscribeToBus: false,
			socketToken: claims.s,
			sessionId: claims.s,
			userId: claims.u,
			sessionIdHashBase64: claims.h,
			guildIds: new Set(claims.g),
			friendIds: new Set(claims.f),
			seq: 0,
			clientIp,
			activeVoiceChannelId: existingVoice?.sessionId === claims.s ? existingVoice.channelId : null,
			activeVoiceGuildId: existingVoice?.sessionId === claims.s ? existingVoice.guildId : null,
			activeVoiceConnectionId: existingVoice?.sessionId === claims.s ? existingVoice.connectionId : null,
			reconnectTimer: null,
			subscriber: null,
			messageChain: Promise.resolve(),
		};
		if (state.activeVoiceChannelId) {
			await leaveActiveVoice(runtime, state, 'disconnect');
		}
		if (!runtime.bus.hasLocalSubscriber(claims.u)) {
			runtime.bus.deletePresence(claims.u);
			const user = await getUserRepository().findUnique(createUserID(BigInt(claims.u))).catch(() => null);
			if (user) {
				await broadcastPresenceToPeers({
					bus: runtime.bus,
					state,
					userPartial: {
						id: user.id.toString(),
						username: user.username,
						discriminator: user.discriminator.toString().padStart(4, '0'),
						avatar: user.avatarHash ?? null,
						avatar_color: user.avatarColor ?? null,
						global_name: user.globalName ?? null,
						bot: user.isBot,
						system: user.isSystem,
						flags: Number(user.flags ?? 0n),
					},
					status: 'offline',
					afk: false,
					customStatus: null,
				});
			}
			await flushPersistenceNow(runtime);
		}
		return new Response(null, {status: 204});
	}

	return null;
}

export function attachSyncGatewayServer(params: {
	server: http.Server;
	runtime: SyncGatewayRuntimeHandle;
}): WebSocketServer {
	const {server, runtime} = params;
	const wss = new WebSocketServer({noServer: true});

	server.on('upgrade', (req, socket, head) => {
		try {
			const parsed = new URL(req.url || '/', 'http://localhost');
			const rewrittenPath = parsed.searchParams.get('__sync_path');
			if (rewrittenPath) {
				parsed.searchParams.delete('__sync_path');
				const search = parsed.searchParams.toString();
				req.url = `${rewrittenPath}${search ? `?${search}` : ''}`;
			}
			const pathname = new URL(req.url || '/', 'http://localhost').pathname.replace(/\/+$/, '');
			if (pathname === '/gateway' || pathname === '/api/gateway') {
				wss.handleUpgrade(req, socket, head, (ws) => {
					wss.emit('connection', ws, req);
				});
				return;
			}
		} catch {
			// Invalid upgrade URL
		}
		socket.destroy();
	});

	wss.on('connection', async (ws, req) => {
		const state: SocketState = {
			send: (payload) => sendJson(ws, payload),
			close: (code, reason) => ws.close(code, reason),
			subscribeToBus: true,
			socketToken: crypto.randomUUID(),
			sessionId: crypto.randomUUID().replace(/-/g, ''),
			userId: null,
			sessionIdHashBase64: null,
			guildIds: new Set(),
			friendIds: new Set(),
			seq: 0,
			clientIp: extractClientIp(req),
			activeVoiceChannelId: null,
			activeVoiceGuildId: null,
			activeVoiceConnectionId: null,
			reconnectTimer: null,
			subscriber: null,
			messageChain: Promise.resolve(),
		};

		sendJson(ws, {
			op: GatewayOpcodes.HELLO,
			d: {heartbeat_interval: HEARTBEAT_INTERVAL_MS},
		});

		if (process.env.VERCEL) {
			state.reconnectTimer = setTimeout(() => {
				sendJson(ws, {op: GatewayOpcodes.RECONNECT, d: null});
			}, SERVERLESS_RECONNECT_MS);
		}

		let readyCalled = false;
		const ensureReadyOnce = async () => {
			if (!readyCalled) {
				readyCalled = true;
				await runtime.ensureReady();
			}
		};

		ws.on('message', (raw: RawData) => {
			let msg: {op?: number; d?: Record<string, unknown>};
			try {
				const text = typeof raw === 'string' ? raw : raw.toString('utf8');
				msg = JSON.parse(text) as {op?: number; d?: Record<string, unknown>};
			} catch {
				return;
			}

			// Respond to client HEARTBEAT immediately so pending DB/Firebase work on messageChain never starves ACKs
			if (msg.op === GatewayOpcodes.HEARTBEAT) {
				sendJson(ws, {op: GatewayOpcodes.HEARTBEAT_ACK});
				if (!state.userId || !state.activeVoiceChannelId || !state.activeVoiceConnectionId) {
					return;
				}
				const now = Date.now();
				if (!state.lastVoiceHeartbeatSentAt || now - state.lastVoiceHeartbeatSentAt >= 20_000) {
					state.lastVoiceHeartbeatSentAt = now;
					runtime.bus.touchVoiceStateHeartbeat(
						state.activeVoiceChannelId,
						state.userId,
						state.activeVoiceConnectionId,
						now,
					);
					schedulePersistenceFlush(runtime);
				}
				return;
			}

			state.messageChain = state.messageChain
				.then(async () => {
					await ensureReadyOnce();
					const d = msg.d && typeof msg.d === 'object' ? msg.d : {};
					const shouldFlushPresence = await dispatchGatewayClientOp(runtime, state, msg.op, d);
					if (msg.op === GatewayOpcodes.PRESENCE_UPDATE && shouldFlushPresence) {
						schedulePersistenceFlush(runtime);
					}
				})
				.catch((error) => {
					Logger.error({error, op: msg.op}, '[SYNC Gateway] Message handling error');
				});
		});

		ws.on('close', (code) => {
			if (state.reconnectTimer) {
				clearTimeout(state.reconnectTimer);
				state.reconnectTimer = null;
			}
			if (state.subscriber) {
				runtime.bus.unsubscribe(state.subscriber);
				state.subscriber = null;
			}
			if (state.userId) {
				const uidStr = state.userId;
				const closedSessionId = state.sessionId;
				const closedSocketToken = state.socketToken;
				const graceMs = code === 1000 ? 0 : 15_000;

				const finalizeClose = async () => {
					if (graceMs > 0) {
						await runtime.bus.syncFromRemote(true).catch(() => {});
					}
					if (runtime.bus.hasLocalSubscriber(uidStr)) {
						return;
					}
					if (state.activeVoiceChannelId) {
						const currentVoice = runtime.bus.getVoiceStateByChannelUser(
							state.activeVoiceChannelId,
							uidStr,
						);
						const ownedByClosedSocket = currentVoice
							? currentVoice.socketToken
								? currentVoice.socketToken === closedSocketToken
								: currentVoice.sessionId === closedSessionId
							: true;
						if (ownedByClosedSocket) {
							await leaveActiveVoice(runtime, state, code === 1000 ? 'disconnect' : 'stale_disconnect');
						} else {
							state.activeVoiceChannelId = null;
							state.activeVoiceGuildId = null;
							state.activeVoiceConnectionId = null;
							return;
						}
					}
					if (!runtime.bus.hasLocalSubscriber(uidStr)) {
						runtime.bus.deletePresence(uidStr);
						const user = await getUserRepository()
							.findUnique(createUserID(BigInt(uidStr)))
							.catch(() => null);
						if (user) {
							await broadcastPresenceToPeers({
								bus: runtime.bus,
								state,
								userPartial: {
									id: user.id.toString(),
									username: user.username,
									discriminator: user.discriminator.toString().padStart(4, '0'),
									avatar: user.avatarHash ?? null,
									avatar_color: user.avatarColor ?? null,
									global_name: user.globalName ?? null,
									bot: user.isBot,
									system: user.isSystem,
									flags: Number(user.flags ?? 0n),
								},
								status: 'offline',
								afk: false,
								customStatus: null,
							});
						}
						schedulePersistenceFlush(runtime);
					}
				};

				clearPendingCloseCleanup(uidStr);
				if (graceMs > 0) {
					const timer = setTimeout(() => {
						if (pendingCloseCleanupTimers.get(uidStr) === timer) {
							pendingCloseCleanupTimers.delete(uidStr);
						}
						void finalizeClose().catch(() => {});
					}, graceMs);
					pendingCloseCleanupTimers.set(uidStr, timer);
				} else {
					void finalizeClose().catch(() => {});
				}
			}
		});
	});

	wss.on('close', () => {
		runtime.gatewayService.disposeEmptyVoiceTimeouts();
	});

	return wss;
}
