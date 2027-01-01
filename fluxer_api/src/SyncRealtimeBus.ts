// SPDX-License-Identifier: AGPL-3.0-or-later

import crypto from 'node:crypto';
import {
	fetchOne,
	hasDatabaseQueryExecutor,
	upsertOne,
} from '@app/api/database/CassandraQueryExecution';
import {defineTable} from '@app/api/database/CassandraTableDsl';
import {
	FirebaseCasConflictError,
	FirebaseError,
	getFirebaseRealtime,
	isFirebaseConfigured,
	putFirebaseRealtime,
} from '@app/api/database/FirebaseClient';
import type {CallCaller, CallData} from '@app/api/infrastructure/IGatewayService';
import {
	BlobPreconditionFailedError,
	getBlobBuffer,
	headBlob,
	isVercelBlobConfigured,
	putBlob,
	VercelBlobError,
} from '@app/api/infrastructure/VercelBlobClient';
import {Logger} from '@app/api/Logger';

interface SyncRealtimeStateRow {
	state_id: string;
	seq: number;
	snapshot_json: string;
	updated_at: number;
}

const SYNC_REALTIME_STATE_COLUMNS = [
	'state_id',
	'seq',
	'snapshot_json',
	'updated_at',
] as const satisfies ReadonlyArray<keyof SyncRealtimeStateRow>;

const SyncRealtimeState = defineTable<SyncRealtimeStateRow, 'state_id'>({
	name: 'sync_realtime_state',
	columns: SYNC_REALTIME_STATE_COLUMNS,
	primaryKey: ['state_id'],
});

const GET_REALTIME_STATE_QUERY = SyncRealtimeState.select({
	where: SyncRealtimeState.where.eq('state_id'),
	limit: 1,
});

const REALTIME_ROW_ID = 'default';
const DB_IDLE_POLL_INTERVAL_MS = 1500;
const DB_FAST_POLL_INTERVAL_MS = 250;
const DB_IDLE_READ_FRESHNESS_MS = 900;
const DB_ACTIVE_READ_FRESHNESS_MS = 200;

function isBlobStoreSuspendedError(error: unknown): boolean {
	if (error instanceof VercelBlobError) {
		return (
			error.status === 402 ||
			error.status === 403 ||
			error.code === 'store_suspended' ||
			/store is suspended|quota|limit exceeded/i.test(error.message)
		);
	}
	return error instanceof Error && /store is suspended|store_suspended/i.test(error.message);
}

export interface SyncIceServer {
	urls: string | Array<string>;
	username?: string;
	credential?: string;
}

export interface SyncVoiceStateRecord {
	guildId: string | null;
	channelId: string;
	userId: string;
	connectionId: string;
	sessionId: string;
	mute: boolean;
	deaf: boolean;
	selfMute: boolean;
	selfDeaf: boolean;
	selfVideo: boolean;
	selfStream: boolean;
	suppress: boolean;
	p2p: boolean;
	socketToken?: string;
	viewerStreamKeys?: Array<string>;
	member?: unknown;
	joinedAt: number;
	lastHeartbeatAt?: number;
	aloneDeadlineAt?: number | null;
}

export interface SyncCallMeta {
	createdAt: number;
	ringingDeadlineAt: number | null;
	participants: Array<string>;
}

export interface SyncPresenceRecord {
	userId: string;
	status: string;
	afk: boolean;
	customStatus: unknown | null;
	updatedAt: number;
}

export type SyncRealtimeTarget =
	| {kind: 'user'; userId: string}
	| {kind: 'users'; userIds: Array<string>}
	| {kind: 'guild'; guildId: string};

export interface SyncRealtimeEvent {
	id: string;
	seq: number;
	originInstanceId: string;
	createdAt: number;
	target: SyncRealtimeTarget;
	event: string;
	data: unknown;
}

export interface SyncGatewaySubscriber {
	sessionId: string;
	userId: string | null;
	guildIds: ReadonlySet<string>;
	addGuild: (guildId: string) => void;
	removeGuild: (guildId: string) => void;
	onRealtimeEvent: (event: SyncRealtimeEvent) => void;
	terminateIfMatches?: (sessionIdHashes?: ReadonlyArray<string>) => void;
}

interface SyncRealtimeSnapshot {
	version: number;
	seq: number;
	voiceStates: Record<string, SyncVoiceStateRecord>;
	calls: Record<string, CallData>;
	callMeta?: Record<string, SyncCallMeta>;
	presences: Record<string, SyncPresenceRecord>;
	events: Array<SyncRealtimeEvent>;
}

type PendingVoiceOp =
	| {kind: 'set'; key: string; record: SyncVoiceStateRecord}
	| {kind: 'set_deadline'; key: string; channelId: string; connectionId: string; aloneDeadlineAt: number | null}
	| {kind: 'touch_heartbeat'; key: string; channelId: string; connectionId: string; lastHeartbeatAt: number}
	| {kind: 'delete'; key: string; channelId: string};

type PendingCallOp =
	| {kind: 'set'; channelId: string; call: CallData; meta?: SyncCallMeta}
	| {kind: 'delete'; channelId: string};

type PendingPresenceOp =
	| {kind: 'set'; userId: string; record: SyncPresenceRecord}
	| {kind: 'delete'; userId: string};

const RT_BLOB_PATH = '_sync_rt/v1/state.json';
const MAX_EVENT_TAIL = 400;
const EVENT_TTL_MS = 120_000;
const VOICE_SIGNAL_TTL_MS = 30_000;
export const VOICE_HEARTBEAT_STALE_MS = 90_000;
export const CALL_RINGING_TIMEOUT_MS = 60_000;
const VOICE_STALE_MS = VOICE_HEARTBEAT_STALE_MS;

function isEventExpired(event: SyncRealtimeEvent, now: number): boolean {
	const ttl = event.event === 'VOICE_SIGNAL' ? VOICE_SIGNAL_TTL_MS : EVENT_TTL_MS;
	return now - event.createdAt > ttl;
}
const PRESENCE_STALE_MS = 10 * 60_000;
const REMOTE_POLL_INTERVAL_MS = 1500;
const FAST_POLL_INTERVAL_MS = 300;
const ACTIVE_POLL_WINDOW_MS = 15_000;
const ACTIVE_READ_FRESHNESS_MS = 200;
const IDLE_READ_FRESHNESS_MS = 900;
const MAX_CAS_RETRIES = 12;
const DEFAULT_STUN_URLS = [
	'stun:stun.l.google.com:19302',
	'stun:stun1.l.google.com:19302',
	'stun:stun2.l.google.com:19302',
	'stun:stun.cloudflare.com:3478',
];

function sleep(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

export interface SyncVoiceCapabilities {
	mode: 'livekit' | 'p2p';
	p2p: boolean;
	turn_configured: boolean;
	turn_provider: 'cloudflare' | 'metered' | 'turnix' | 'static' | 'none';
	sfu_configured: boolean;
	max_p2p_participants: number;
	stun_urls: Array<string>;
}

export interface SyncLiveKitConfig {
	url: string;
	apiKey: string;
	apiSecret: string;
}

interface CachedIceServers {
	cacheKey: string;
	servers: Array<SyncIceServer>;
	expiresAtMs: number;
}

const DYNAMIC_TURN_FETCH_TIMEOUT_MS = 4_000;
const CLOUDFLARE_TURN_TTL_SECONDS = 24 * 60 * 60;
const CLOUDFLARE_TURN_REFRESH_MARGIN_MS = 15 * 60 * 1000;
const METERED_TURN_CACHE_TTL_MS = 60 * 60 * 1000;
const TURNIX_TURN_TTL_SECONDS = 3600;
const TURNIX_TURN_REFRESH_MARGIN_MS = 5 * 60 * 1000;
const DEFAULT_MAX_P2P_PARTICIPANTS = 4;

let cloudflareTurnCache: CachedIceServers | null = null;
let meteredTurnCache: CachedIceServers | null = null;
let turnixTurnCache: CachedIceServers | null = null;

export function resetSyncIceServerCachesForTest(): void {
	cloudflareTurnCache = null;
	meteredTurnCache = null;
	turnixTurnCache = null;
}

function sanitizeStunUrl(url: string): string {
	const trimmed = url.trim();
	// W3C WebRTC rejects query params (like ?transport=tcp) on stun: URLs.
	if (trimmed.toLowerCase().startsWith('stun:')) {
		return trimmed.split('?')[0] ?? trimmed;
	}
	return trimmed;
}

function resolveStunUrls(): Array<string> {
	const rawStun = process.env.FLUXER_VOICE_P2P_STUN_URLS?.trim();
	const stunUrls = rawStun
		? [
				...new Set(
					rawStun
						.split(',')
						.map(sanitizeStunUrl)
						.filter(Boolean),
				),
			]
		: DEFAULT_STUN_URLS;
	return stunUrls.length > 0 ? stunUrls : [...DEFAULT_STUN_URLS];
}

export function resolveSyncMaxP2pParticipants(): number {
	const raw = Number(process.env.SYNC_VOICE_P2P_MAX_PARTICIPANTS?.trim());
	if (Number.isFinite(raw) && raw >= 2) {
		return Math.min(8, Math.floor(raw));
	}
	return DEFAULT_MAX_P2P_PARTICIPANTS;
}

export function resolveSyncLiveKitConfig(): SyncLiveKitConfig | null {
	const url = (process.env.FLUXER_LIVEKIT_URL || process.env.LIVEKIT_URL || '').trim();
	const apiKey = (process.env.FLUXER_LIVEKIT_API_KEY || process.env.LIVEKIT_API_KEY || '').trim();
	const apiSecret = (process.env.FLUXER_LIVEKIT_API_SECRET || process.env.LIVEKIT_API_SECRET || '').trim();
	if (!url || !apiKey || !apiSecret) {
		return null;
	}
	return {url, apiKey, apiSecret};
}

function hasStaticTurnConfig(): boolean {
	if (process.env.SYNC_TURN_URL?.trim()) {
		if (process.env.SYNC_TURN_SECRET?.trim()) return true;
		if (process.env.SYNC_TURN_USERNAME?.trim() && process.env.SYNC_TURN_CREDENTIAL?.trim()) return true;
	}
	const rawJson = process.env.FLUXER_LIVEKIT_TURN_SERVERS?.trim();
	if (!rawJson) return false;
	try {
		const parsed = JSON.parse(rawJson) as unknown;
		return Array.isArray(parsed) && parsed.some((entry) => Boolean(entry && typeof entry === 'object' && 'urls' in entry));
	} catch {
		return false;
	}
}

export function getSyncVoiceCapabilities(): SyncVoiceCapabilities {
	const hasCloudflare = Boolean(
		process.env.CLOUDFLARE_TURN_KEY_ID?.trim() && process.env.CLOUDFLARE_TURN_API_TOKEN?.trim(),
	);
	const hasMetered = Boolean(
		process.env.METERED_TURN_DOMAIN?.trim() && process.env.METERED_TURN_API_KEY?.trim(),
	);
	const hasTurnix = Boolean(process.env.TURNIX_API_KEY?.trim());
	const hasStatic = hasStaticTurnConfig();
	let turnProvider: SyncVoiceCapabilities['turn_provider'] = 'none';
	if (hasCloudflare) turnProvider = 'cloudflare';
	else if (hasMetered) turnProvider = 'metered';
	else if (hasTurnix) turnProvider = 'turnix';
	else if (hasStatic) turnProvider = 'static';
	const sfuConfigured = resolveSyncLiveKitConfig() !== null;
	const preferSfu = process.env.SYNC_VOICE_PREFER_P2P !== '1';
	return {
		mode: sfuConfigured && preferSfu ? 'livekit' : 'p2p',
		p2p: true,
		turn_configured: hasCloudflare || hasMetered || hasTurnix || hasStatic,
		turn_provider: turnProvider,
		sfu_configured: sfuConfigured,
		max_p2p_participants: resolveSyncMaxP2pParticipants(),
		stun_urls: resolveStunUrls(),
	};
}

function normalizeIceServerList(raw: unknown): Array<SyncIceServer> {
	const list = Array.isArray(raw) ? raw : raw && typeof raw === 'object' ? [raw] : [];
	const normalized: Array<SyncIceServer> = [];
	for (const entry of list) {
		if (!entry || typeof entry !== 'object') continue;
		const record = entry as {urls?: unknown; username?: unknown; credential?: unknown};
		const urls = Array.isArray(record.urls)
			? record.urls.filter((u): u is string => typeof u === 'string' && u.trim().length > 0)
			: typeof record.urls === 'string' && record.urls.trim().length > 0
				? record.urls.trim()
				: null;
		if (!urls || (Array.isArray(urls) && urls.length === 0)) continue;
		normalized.push({
			urls,
			...(typeof record.username === 'string' && record.username ? {username: record.username} : {}),
			...(typeof record.credential === 'string' && record.credential ? {credential: record.credential} : {}),
		});
	}
	return normalized;
}

function dedupeIceServers(servers: ReadonlyArray<SyncIceServer>): Array<SyncIceServer> {
	const seen = new Set<string>();
	const result: Array<SyncIceServer> = [];
	for (const entry of servers) {
		const urlKey = Array.isArray(entry.urls) ? [...entry.urls].sort().join(',') : entry.urls;
		const key = `${urlKey}|${entry.username ?? ''}`;
		if (seen.has(key)) continue;
		seen.add(key);
		result.push(entry);
	}
	return result;
}

async function fetchCloudflareTurnServers(): Promise<Array<SyncIceServer>> {
	const keyId = process.env.CLOUDFLARE_TURN_KEY_ID?.trim();
	const apiToken = process.env.CLOUDFLARE_TURN_API_TOKEN?.trim();
	if (!keyId || !apiToken) return [];
	const now = Date.now();
	if (cloudflareTurnCache && cloudflareTurnCache.cacheKey === keyId && now < cloudflareTurnCache.expiresAtMs) {
		return cloudflareTurnCache.servers;
	}
	try {
		const res = await fetch(
			`https://rtc.live.cloudflare.com/v1/turn/keys/${encodeURIComponent(keyId)}/credentials/generate-ice-servers`,
			{
				method: 'POST',
				headers: {
					authorization: `Bearer ${apiToken}`,
					'content-type': 'application/json',
				},
				body: JSON.stringify({ttl: CLOUDFLARE_TURN_TTL_SECONDS}),
				signal: AbortSignal.timeout(DYNAMIC_TURN_FETCH_TIMEOUT_MS),
			},
		);
		if (!res.ok) {
			Logger.warn({status: res.status}, '[SYNC Voice] Cloudflare TURN credential fetch failed');
			return [];
		}
		const json = (await res.json()) as {iceServers?: unknown};
		const parsed = normalizeIceServerList(json.iceServers);
		if (parsed.length > 0) {
			cloudflareTurnCache = {
				cacheKey: keyId,
				servers: parsed,
				expiresAtMs: now + CLOUDFLARE_TURN_TTL_SECONDS * 1000 - CLOUDFLARE_TURN_REFRESH_MARGIN_MS,
			};
		}
		return parsed;
	} catch (error) {
		Logger.warn({error}, '[SYNC Voice] Cloudflare TURN credential fetch errored');
		return [];
	}
}

async function fetchMeteredTurnServers(): Promise<Array<SyncIceServer>> {
	const rawDomain = process.env.METERED_TURN_DOMAIN?.trim();
	const apiKey = process.env.METERED_TURN_API_KEY?.trim();
	if (!rawDomain || !apiKey) return [];
	const cleanDomain = rawDomain.replace(/^https?:\/\//i, '').replace(/\/+$/, '');
	const cacheKey = `${cleanDomain}:${crypto.createHash('sha256').update(apiKey).digest('hex').slice(0, 12)}`;
	const now = Date.now();
	if (meteredTurnCache && meteredTurnCache.cacheKey === cacheKey && now < meteredTurnCache.expiresAtMs) {
		return meteredTurnCache.servers;
	}
	try {
		const res = await fetch(
			`https://${cleanDomain}/api/v1/turn/credentials?apiKey=${encodeURIComponent(apiKey)}`,
			{
				method: 'GET',
				signal: AbortSignal.timeout(DYNAMIC_TURN_FETCH_TIMEOUT_MS),
			},
		);
		if (!res.ok) {
			Logger.warn({status: res.status}, '[SYNC Voice] Metered TURN credential fetch failed');
			return [];
		}
		const json = (await res.json()) as unknown;
		const parsed = normalizeIceServerList(json);
		if (parsed.length > 0) {
			meteredTurnCache = {
				cacheKey,
				servers: parsed,
				expiresAtMs: now + METERED_TURN_CACHE_TTL_MS,
			};
		}
		return parsed;
	} catch (error) {
		Logger.warn({error}, '[SYNC Voice] Metered TURN credential fetch errored');
		return [];
	}
}

async function fetchTurnixTurnServers(): Promise<Array<SyncIceServer>> {
	const apiKey = process.env.TURNIX_API_KEY?.trim();
	if (!apiKey) return [];
	const cacheKey = crypto.createHash('sha256').update(apiKey).digest('hex').slice(0, 12);
	const now = Date.now();
	if (turnixTurnCache && turnixTurnCache.cacheKey === cacheKey && now < turnixTurnCache.expiresAtMs) {
		return turnixTurnCache.servers;
	}
	try {
		const res = await fetch('https://turnix.io/api/v1/credentials/ice', {
			method: 'POST',
			headers: {
				authorization: `Bearer ${apiKey}`,
				'content-type': 'application/json',
			},
			body: JSON.stringify({ttl: TURNIX_TURN_TTL_SECONDS}),
			signal: AbortSignal.timeout(DYNAMIC_TURN_FETCH_TIMEOUT_MS),
		});
		if (!res.ok) {
			Logger.warn({status: res.status}, '[SYNC Voice] Turnix TURN credential fetch failed');
			return [];
		}
		const json = (await res.json()) as {iceServers?: unknown};
		const parsed = normalizeIceServerList(json.iceServers);
		if (parsed.length > 0) {
			turnixTurnCache = {
				cacheKey,
				servers: parsed,
				expiresAtMs: now + TURNIX_TURN_TTL_SECONDS * 1000 - TURNIX_TURN_REFRESH_MARGIN_MS,
			};
		}
		return parsed;
	} catch (error) {
		Logger.warn({error}, '[SYNC Voice] Turnix TURN credential fetch errored');
		return [];
	}
}

export function resolveSyncIceServers(userId?: string): Array<SyncIceServer> {
	const servers: Array<SyncIceServer> = [{urls: resolveStunUrls()}];

	const rawTurnUrls = process.env.SYNC_TURN_URL?.trim();
	if (rawTurnUrls) {
		const turnUrls = rawTurnUrls
			.split(',')
			.map((s) => s.trim())
			.filter(Boolean);
		const turnSecret = process.env.SYNC_TURN_SECRET?.trim();
		const turnUsername = process.env.SYNC_TURN_USERNAME?.trim();
		const turnCredential = process.env.SYNC_TURN_CREDENTIAL?.trim();

		if (turnUrls.length > 0 && turnSecret) {
			const ttlSeconds = 24 * 60 * 60;
			const expiry = Math.floor(Date.now() / 1000) + ttlSeconds;
			const username = `${expiry}:${userId || 'sync'}`;
			const credential = crypto.createHmac('sha1', turnSecret).update(username).digest('base64');
			servers.push({urls: turnUrls, username, credential});
		} else if (turnUrls.length > 0 && turnUsername && turnCredential) {
			servers.push({urls: turnUrls, username: turnUsername, credential: turnCredential});
		}
	}

	const rawTurnServersJson = process.env.FLUXER_LIVEKIT_TURN_SERVERS?.trim();
	if (rawTurnServersJson) {
		try {
			servers.push(...normalizeIceServerList(JSON.parse(rawTurnServersJson)));
		} catch {
			// Ignore malformed FLUXER_LIVEKIT_TURN_SERVERS JSON
		}
	}

	return dedupeIceServers(servers);
}

export async function resolveSyncIceServersAsync(userId?: string): Promise<Array<SyncIceServer>> {
	const baseServers = resolveSyncIceServers(userId);
	const [cloudflareServers, meteredServers, turnixServers] = await Promise.all([
		fetchCloudflareTurnServers(),
		fetchMeteredTurnServers(),
		fetchTurnixTurnServers(),
	]);
	if (cloudflareServers.length === 0 && meteredServers.length === 0 && turnixServers.length === 0) {
		return baseServers;
	}
	return dedupeIceServers([...baseServers, ...cloudflareServers, ...meteredServers, ...turnixServers]);
}

export function serializeVoiceStateWire(record: SyncVoiceStateRecord): Record<string, unknown> {
	return {
		guild_id: record.guildId ?? undefined,
		channel_id: record.channelId,
		user_id: record.userId,
		connection_id: record.connectionId,
		session_id: record.sessionId,
		mute: record.mute,
		deaf: record.deaf,
		self_mute: record.selfMute,
		self_deaf: record.selfDeaf,
		self_video: record.selfVideo,
		self_stream: record.selfStream,
		suppress: record.suppress,
		p2p: record.p2p,
		...(record.viewerStreamKeys ? {viewer_stream_keys: record.viewerStreamKeys} : {}),
		...(record.member ? {member: record.member} : {}),
	};
}

function voiceStateKey(channelId: string, userId: string): string {
	return `${channelId}:${userId}`;
}

function isVoiceStateStale(record: SyncVoiceStateRecord, now: number): boolean {
	const lastBeat =
		typeof record.lastHeartbeatAt === 'number' && Number.isFinite(record.lastHeartbeatAt) && record.lastHeartbeatAt > 0
			? record.lastHeartbeatAt
			: record.joinedAt;
	return now - lastBeat > VOICE_STALE_MS;
}

export class SyncRealtimeBus {
	readonly instanceId = crypto.randomBytes(6).toString('hex');
	private readonly subscribers = new Set<SyncGatewaySubscriber>();
	private readonly voiceStates = new Map<string, SyncVoiceStateRecord>();
	private readonly calls = new Map<string, CallData>();
	private readonly callMeta = new Map<string, SyncCallMeta>();
	private readonly presences = new Map<string, SyncPresenceRecord>();
	private readonly callCallers = new Map<string, CallCaller>();
	private readonly seenEventIds = new Set<string>();
	private readonly recentEvents: Array<SyncRealtimeEvent> = [];

	private pendingVoiceOps: Array<PendingVoiceOp> = [];
	private pendingCallOps: Array<PendingCallOp> = [];
	private pendingPresenceOps: Array<PendingPresenceOp> = [];
	private pendingEvents: Array<SyncRealtimeEvent> = [];
	private inFlightVoiceOps: Array<PendingVoiceOp> = [];
	private inFlightCallOps: Array<PendingCallOp> = [];
	private inFlightPresenceOps: Array<PendingPresenceOp> = [];

	private seq = 0;
	private remoteEtag: string | null = null;
	private lastRawSnapshotJson: string | null = null;
	private lastRemoteUpdatedAt = 0;
	private blobSuspended = false;
	private lastSyncedAt = 0;
	private lastActivityAt = 0;
	private dirty = false;
	private pollTimer: NodeJS.Timeout | null = null;
	private pollScheduledDelayMs = REMOTE_POLL_INTERVAL_MS;
	private syncInFlight: Promise<void> | null = null;
	private syncInFlightForced = false;
	private flushInFlight: Promise<void> | null = null;
	private debouncedFlushTimer: NodeJS.Timeout | null = null;

	private useDatabaseRealtime(): boolean {
		return (
			(Boolean(process.env.FLUXER_POSTGRES_URL) || process.env.SYNC_REALTIME_USE_DB === '1') &&
			hasDatabaseQueryExecutor()
		);
	}

	private useFirebaseRealtime(): boolean {
		return (
			!this.useDatabaseRealtime() &&
			process.env.SYNC_DATABASE_BACKEND?.trim().toLowerCase() !== 'blob' &&
			isFirebaseConfigured()
		);
	}

	private useBlobRealtime(): boolean {
		return (
			!this.useDatabaseRealtime() &&
			!this.useFirebaseRealtime() &&
			!this.blobSuspended &&
			process.env.SYNC_DATABASE_BACKEND?.trim().toLowerCase() === 'blob' &&
			isVercelBlobConfigured()
		);
	}

	private isRemoteSyncEnabled(): boolean {
		return this.useDatabaseRealtime() || this.useFirebaseRealtime() || this.useBlobRealtime();
	}

	private getPollIntervalMs(hot: boolean): number {
		if (this.useDatabaseRealtime()) {
			return hot ? DB_FAST_POLL_INTERVAL_MS : DB_IDLE_POLL_INTERVAL_MS;
		}
		return hot ? FAST_POLL_INTERVAL_MS : REMOTE_POLL_INTERVAL_MS;
	}

	private getReadFreshnessMs(hot: boolean): number {
		if (this.useDatabaseRealtime()) {
			return hot ? DB_ACTIVE_READ_FRESHNESS_MS : DB_IDLE_READ_FRESHNESS_MS;
		}
		return hot ? ACTIVE_READ_FRESHNESS_MS : IDLE_READ_FRESHNESS_MS;
	}

	private handleBlobSuspension(error: unknown): boolean {
		if (!isBlobStoreSuspendedError(error)) {
			return false;
		}
		if (!this.blobSuspended) {
			this.blobSuspended = true;
			Logger.warn(
				{error},
				'[SYNC Realtime] Vercel Blob store is suspended; pausing Blob realtime sync',
			);
		}
		if (this.pollTimer) {
			clearTimeout(this.pollTimer);
			this.pollTimer = null;
		}
		if (this.debouncedFlushTimer) {
			clearTimeout(this.debouncedFlushTimer);
			this.debouncedFlushTimer = null;
		}
		return true;
	}

	isRealtimeHot(): boolean {
		return (
			this.voiceStates.size > 0 ||
			this.calls.size > 0 ||
			Date.now() - this.lastActivityAt < ACTIVE_POLL_WINDOW_MS
		);
	}

	private touchActivity(): void {
		this.lastActivityAt = Date.now();
		if (
			this.pollTimer &&
			this.pollScheduledDelayMs > this.getPollIntervalMs(true) &&
			this.subscribers.size > 0
		) {
			clearTimeout(this.pollTimer);
			this.pollTimer = null;
			this.scheduleNextPoll();
		}
	}

	subscribe(client: SyncGatewaySubscriber): void {
		this.subscribers.add(client);
		this.ensurePollLoop();
	}

	unsubscribe(client: SyncGatewaySubscriber): void {
		this.subscribers.delete(client);
		if (this.subscribers.size === 0 && this.pollTimer) {
			clearTimeout(this.pollTimer);
			this.pollTimer = null;
		}
	}

	private scheduleNextPoll(): void {
		if (!this.isRemoteSyncEnabled() || this.pollTimer || this.subscribers.size === 0) {
			return;
		}
		const delay = this.getPollIntervalMs(this.isRealtimeHot());
		this.pollScheduledDelayMs = delay;
		this.pollTimer = setTimeout(() => {
			this.pollTimer = null;
			void this.syncFromRemote(false).finally(() => {
				this.scheduleNextPoll();
			});
		}, delay);
	}

	private ensurePollLoop(): void {
		this.scheduleNextPoll();
	}

	private recordSeenEvent(event: SyncRealtimeEvent): boolean {
		if (this.seenEventIds.has(event.id)) {
			return false;
		}
		this.seenEventIds.add(event.id);
		if (this.seenEventIds.size > 1000) {
			const cutoff = Date.now() - EVENT_TTL_MS;
			for (let i = 0; i < this.recentEvents.length; i++) {
				if (this.recentEvents[i]!.createdAt < cutoff) {
					this.seenEventIds.delete(this.recentEvents[i]!.id);
				}
			}
			while (this.recentEvents.length > MAX_EVENT_TAIL) {
				const removed = this.recentEvents.shift();
				if (removed) this.seenEventIds.delete(removed.id);
			}
		}
		this.recentEvents.push(event);
		if (this.recentEvents.length > MAX_EVENT_TAIL) {
			this.recentEvents.shift();
		}
		return true;
	}

	private dispatchLocal(event: SyncRealtimeEvent): void {
		if (event.event === '__SYNC_TERMINATE_SESSION__') {
			const payload = event.data as {userId: string; sessionIdHashes?: Array<string>};
			for (const sub of this.subscribers) {
				if (sub.userId === payload.userId && sub.terminateIfMatches) {
					sub.terminateIfMatches(payload.sessionIdHashes);
				}
			}
			return;
		}
		if (event.event === 'GUILD_CREATE') {
			const guildId = (event.data as {id?: string} | null)?.id;
			if (guildId && event.target.kind === 'user') {
				for (const sub of this.subscribers) {
					if (sub.userId === event.target.userId) {
						sub.addGuild(guildId);
					}
				}
			}
		} else if (event.event === 'GUILD_DELETE') {
			const guildId = (event.data as {id?: string} | null)?.id;
			if (guildId && event.target.kind === 'user') {
				for (const sub of this.subscribers) {
					if (sub.userId === event.target.userId) {
						sub.removeGuild(guildId);
					}
				}
			}
		}
		for (const sub of this.subscribers) {
			if (!sub.userId) continue;
			if (event.target.kind === 'user' && sub.userId === event.target.userId) {
				sub.onRealtimeEvent(event);
			} else if (event.target.kind === 'users' && event.target.userIds.includes(sub.userId)) {
				sub.onRealtimeEvent(event);
			} else if (event.target.kind === 'guild' && sub.guildIds.has(event.target.guildId)) {
				sub.onRealtimeEvent(event);
			}
		}
	}

	async syncFromRemote(force = false, bypassFreshness = false): Promise<void> {
		if (!this.isRemoteSyncEnabled()) {
			return;
		}
		const freshnessMs = this.getReadFreshnessMs(this.isRealtimeHot());
		if (!force && !bypassFreshness && Date.now() - this.lastSyncedAt < freshnessMs) {
			return;
		}
		if (this.syncInFlight) {
			const wasForced = this.syncInFlightForced;
			await this.syncInFlight;
			if ((!force && !bypassFreshness) || wasForced) {
				return;
			}
		}
		this.syncInFlightForced = force;
		const run = (async () => {
			try {
				if (this.useDatabaseRealtime()) {
					const row = await fetchOne<SyncRealtimeStateRow>(
						GET_REALTIME_STATE_QUERY.bind({state_id: REALTIME_ROW_ID}),
					);
					this.lastSyncedAt = Date.now();
					if (!row || !row.snapshot_json) {
						return;
					}
					if (!force && row.updated_at <= this.lastRemoteUpdatedAt && row.seq <= this.seq) {
						return;
					}
					if (!force && row.snapshot_json === this.lastRawSnapshotJson) {
						this.lastRemoteUpdatedAt = Number(row.updated_at) || Date.now();
						return;
					}
					this.lastRemoteUpdatedAt = Number(row.updated_at) || Date.now();
					this.lastRawSnapshotJson = row.snapshot_json;
					const parsed = JSON.parse(row.snapshot_json) as Partial<SyncRealtimeSnapshot>;
					this.applyRemoteSnapshot(parsed);
					return;
				}
				if (this.useFirebaseRealtime()) {
					const fb = await getFirebaseRealtime(!force && this.remoteEtag ? this.remoteEtag : null);
					this.lastSyncedAt = Date.now();
					if (fb.statusCode !== 200 || !fb.rawJson) {
						if (fb.etag) this.remoteEtag = fb.etag;
						return;
					}
					this.remoteEtag = fb.etag || null;
					if (!force && fb.rawJson === this.lastRawSnapshotJson) {
						return;
					}
					this.lastRawSnapshotJson = fb.rawJson;
					const parsed = JSON.parse(fb.rawJson) as Partial<SyncRealtimeSnapshot>;
					this.applyRemoteSnapshot(parsed);
					return;
				}
				const res = await getBlobBuffer(RT_BLOB_PATH, {
					ifNoneMatch: !force && this.remoteEtag ? this.remoteEtag : undefined,
					useCache: false,
				});
				this.lastSyncedAt = Date.now();
				if (!res || res.statusCode === 304 || !res.buffer) {
					if (res?.etag) this.remoteEtag = res.etag;
					return;
				}
				this.remoteEtag = res.etag || null;
				const rawText = res.buffer.toString('utf8');
				if (!force && rawText === this.lastRawSnapshotJson) {
					return;
				}
				this.lastRawSnapshotJson = rawText;
				const parsed = JSON.parse(rawText) as Partial<SyncRealtimeSnapshot>;
				this.applyRemoteSnapshot(parsed);
			} catch (error) {
				if (!this.handleBlobSuspension(error)) {
					Logger.warn({error}, '[SYNC Realtime] Remote sync failed');
				}
			} finally {
				this.syncInFlight = null;
				this.syncInFlightForced = false;
			}
		})();
		this.syncInFlight = run;
		await run;
	}

	private onVoiceStatesChanged: ((channelIds: ReadonlyArray<string>) => void) | null = null;
	private onCallsChanged: ((channelIds: ReadonlyArray<string>) => void) | null = null;

	setVoiceStateChangeListener(listener: ((channelIds: ReadonlyArray<string>) => void) | null): void {
		this.onVoiceStatesChanged = listener;
	}

	setCallChangeListener(listener: ((channelIds: ReadonlyArray<string>) => void) | null): void {
		this.onCallsChanged = listener;
	}

	private notifyVoiceStatesChanged(channelIds: ReadonlyArray<string>): void {
		if (!this.onVoiceStatesChanged || channelIds.length === 0) return;
		this.onVoiceStatesChanged(channelIds);
	}

	private notifyCallsChanged(channelIds: ReadonlyArray<string>): void {
		if (!this.onCallsChanged || channelIds.length === 0) return;
		this.onCallsChanged(channelIds);
	}

	private applyStateMapsFromSnapshot(snapshot: Partial<SyncRealtimeSnapshot>, now: number): void {
		const prevChannelIds = new Set<string>();
		for (const vs of this.voiceStates.values()) {
			prevChannelIds.add(vs.channelId);
		}
		this.voiceStates.clear();
		for (const [k, record] of Object.entries(snapshot.voiceStates ?? {})) {
			if (!isVoiceStateStale(record, now)) {
				this.voiceStates.set(k, record);
				prevChannelIds.add(record.channelId);
			}
		}
		const prevCallIds = new Set<string>(this.calls.keys());
		this.calls.clear();
		for (const [channelId, call] of Object.entries(snapshot.calls ?? {})) {
			this.calls.set(channelId, call);
			prevCallIds.add(channelId);
		}
		this.callMeta.clear();
		for (const [channelId, meta] of Object.entries(snapshot.callMeta ?? {})) {
			this.callMeta.set(channelId, meta);
		}
		this.presences.clear();
		for (const [userId, presence] of Object.entries(snapshot.presences ?? {})) {
			if (now - presence.updatedAt <= PRESENCE_STALE_MS) {
				this.presences.set(userId, presence);
			}
		}
		this.notifyVoiceStatesChanged([...prevChannelIds]);
		this.notifyCallsChanged([...prevCallIds]);
	}

	private hasLocalMutations(): boolean {
		return (
			this.dirty ||
			this.inFlightVoiceOps.length > 0 ||
			this.inFlightCallOps.length > 0 ||
			this.inFlightPresenceOps.length > 0
		);
	}

	private clearInFlightOps(): void {
		this.inFlightVoiceOps = [];
		this.inFlightCallOps = [];
		this.inFlightPresenceOps = [];
	}

	private dispatchUnseenRemoteEvents(events: ReadonlyArray<SyncRealtimeEvent>, now: number): boolean {
		let receivedNew = false;
		for (const event of events) {
			if (isEventExpired(event, now)) {
				continue;
			}
			const isNew = this.recordSeenEvent(event);
			if (isNew && event.originInstanceId !== this.instanceId) {
				receivedNew = true;
				this.dispatchLocal(event);
			}
		}
		return receivedNew;
	}

	private mergeRemoteStateMapsFromSnapshot(snapshot: Partial<SyncRealtimeSnapshot>, now: number): void {
		this.applyStateMapsFromSnapshot(snapshot, now);
		for (const ops of [this.inFlightVoiceOps, this.pendingVoiceOps]) {
			for (const op of ops) {
				if (op.kind === 'set') {
					if (!isVoiceStateStale(op.record, now)) {
						this.voiceStates.set(op.key, op.record);
					}
				} else if (op.kind === 'set_deadline') {
					const existing = this.voiceStates.get(op.key);
					if (existing && existing.connectionId === op.connectionId) {
						this.voiceStates.set(op.key, {...existing, aloneDeadlineAt: op.aloneDeadlineAt});
					}
				} else if (op.kind === 'touch_heartbeat') {
					const existing = this.voiceStates.get(op.key);
					if (existing && existing.connectionId === op.connectionId) {
						this.voiceStates.set(op.key, {...existing, lastHeartbeatAt: op.lastHeartbeatAt});
					}
				} else {
					this.voiceStates.delete(op.key);
				}
			}
		}
		for (const ops of [this.inFlightCallOps, this.pendingCallOps]) {
			for (const op of ops) {
				if (op.kind === 'set') {
					this.calls.set(op.channelId, op.call);
					if (op.meta) {
						this.callMeta.set(op.channelId, op.meta);
					}
				} else {
					this.calls.delete(op.channelId);
					this.callMeta.delete(op.channelId);
				}
			}
		}
		for (const ops of [this.inFlightPresenceOps, this.pendingPresenceOps]) {
			for (const op of ops) {
				if (op.kind === 'set') {
					if (now - op.record.updatedAt <= PRESENCE_STALE_MS) {
						this.presences.set(op.userId, op.record);
					}
				} else {
					this.presences.delete(op.userId);
				}
			}
		}
	}

	private reconcileStateMapsAfterFlush(
		baseSnapshot: SyncRealtimeSnapshot,
		now: number,
		fetchedRemote: boolean,
	): void {
		if (!fetchedRemote) return;
		if (
			this.pendingVoiceOps.length === 0 &&
			this.pendingCallOps.length === 0 &&
			this.pendingPresenceOps.length === 0
		) {
			this.applyStateMapsFromSnapshot(baseSnapshot, now);
			return;
		}
		this.mergeRemoteStateMapsFromSnapshot(baseSnapshot, now);
	}

	private applyRemoteSnapshot(snapshot: Partial<SyncRealtimeSnapshot>): void {
		if (typeof snapshot.seq === 'number' && snapshot.seq > this.seq) {
			this.seq = snapshot.seq;
		}
		const now = Date.now();
		if (!this.hasLocalMutations()) {
			this.applyStateMapsFromSnapshot(snapshot, now);
		} else {
			this.mergeRemoteStateMapsFromSnapshot(snapshot, now);
		}

		if (this.dispatchUnseenRemoteEvents(snapshot.events ?? [], now)) {
			this.touchActivity();
		}
	}

	private scheduleBackgroundFlush(delayMs?: number): void {
		if (!this.isRemoteSyncEnabled()) {
			return;
		}
		this.dirty = true;
		if (this.debouncedFlushTimer) {
			return;
		}
		const waitMs = delayMs ?? (this.isRealtimeHot() ? 6 : 20);
		this.debouncedFlushTimer = setTimeout(() => {
			this.debouncedFlushTimer = null;
			void this.flushPendingWrites();
		}, waitMs);
	}

	publishEvent(params: {
		target: SyncRealtimeTarget;
		event: string;
		data: unknown;
		persist?: boolean;
	}): SyncRealtimeEvent {
		const evt: SyncRealtimeEvent = {
			id: `${this.instanceId}-${++this.seq}-${Date.now()}`,
			seq: this.seq,
			originInstanceId: this.instanceId,
			createdAt: Date.now(),
			target: params.target,
			event: params.event,
			data: params.data,
		};
		this.recordSeenEvent(evt);
		this.dispatchLocal(evt);
		this.touchActivity();
		if (this.isRemoteSyncEnabled() && params.persist !== false) {
			this.pendingEvents.push(evt);
			this.scheduleBackgroundFlush();
		}
		return evt;
	}

	setVoiceState(record: SyncVoiceStateRecord, options?: {silent?: boolean}): void {
		const key = voiceStateKey(record.channelId, record.userId);
		this.voiceStates.set(key, record);
		this.touchActivity();
		if (this.isRemoteSyncEnabled()) {
			this.pendingVoiceOps.push({kind: 'set', key, record});
			this.scheduleBackgroundFlush();
		}
		if (!options?.silent) {
			this.notifyVoiceStatesChanged([record.channelId]);
		}
	}

	setVoiceStateDeadline(
		channelId: string,
		userId: string,
		connectionId: string,
		aloneDeadlineAt: number | null,
	): void {
		const key = voiceStateKey(channelId, userId);
		const existing = this.voiceStates.get(key);
		if (!existing || existing.connectionId !== connectionId) {
			return;
		}
		this.voiceStates.set(key, {...existing, aloneDeadlineAt});
		if (this.isRemoteSyncEnabled()) {
			this.pendingVoiceOps.push({kind: 'set_deadline', key, channelId, connectionId, aloneDeadlineAt});
			this.scheduleBackgroundFlush();
		}
	}

	touchVoiceStateHeartbeat(
		channelId: string,
		userId: string,
		connectionId: string,
		lastHeartbeatAt = Date.now(),
	): boolean {
		const key = voiceStateKey(channelId, userId);
		const existing = this.voiceStates.get(key);
		if (!existing || existing.connectionId !== connectionId) {
			return false;
		}
		this.voiceStates.set(key, {...existing, lastHeartbeatAt});
		if (this.isRemoteSyncEnabled()) {
			this.pendingVoiceOps.push({kind: 'touch_heartbeat', key, channelId, connectionId, lastHeartbeatAt});
			this.scheduleBackgroundFlush();
		}
		return true;
	}

	getStaleVoiceStates(now = Date.now()): Array<SyncVoiceStateRecord> {
		const stale: Array<SyncVoiceStateRecord> = [];
		for (const record of this.voiceStates.values()) {
			if (isVoiceStateStale(record, now)) {
				stale.push(record);
			}
		}
		return stale;
	}

	deleteVoiceState(channelId: string, userId: string): SyncVoiceStateRecord | null {
		const key = voiceStateKey(channelId, userId);
		const existing = this.voiceStates.get(key) ?? null;
		this.voiceStates.delete(key);
		if (existing && this.isRemoteSyncEnabled()) {
			this.pendingVoiceOps.push({kind: 'delete', key, channelId});
			this.scheduleBackgroundFlush();
		}
		if (existing) {
			this.notifyVoiceStatesChanged([channelId]);
		}
		return existing;
	}

	deleteUserVoiceStates(userId: string): Array<SyncVoiceStateRecord> {
		const removed: Array<SyncVoiceStateRecord> = [];
		const affectedChannels = new Set<string>();
		for (const [key, record] of this.voiceStates.entries()) {
			if (record.userId === userId) {
				removed.push(record);
				affectedChannels.add(record.channelId);
				this.voiceStates.delete(key);
				if (this.isRemoteSyncEnabled()) {
					this.pendingVoiceOps.push({kind: 'delete', key, channelId: record.channelId});
				}
			}
		}
		if (removed.length > 0 && this.isRemoteSyncEnabled()) {
			this.scheduleBackgroundFlush();
		}
		if (affectedChannels.size > 0) {
			this.notifyVoiceStatesChanged([...affectedChannels]);
		}
		return removed;
	}

	getVoiceStateByChannelUser(channelId: string, userId: string): SyncVoiceStateRecord | null {
		return this.voiceStates.get(voiceStateKey(channelId, userId)) ?? null;
	}

	getUserActiveVoiceState(userId: string, guildId?: string | null): SyncVoiceStateRecord | null {
		for (const record of this.voiceStates.values()) {
			if (record.userId === userId && (guildId === undefined || record.guildId === guildId)) {
				return record;
			}
		}
		return null;
	}

	getVoiceStateByConnectionId(channelId: string, connectionId: string): SyncVoiceStateRecord | null {
		for (const record of this.voiceStates.values()) {
			if (record.channelId === channelId && record.connectionId === connectionId) {
				return record;
			}
		}
		return null;
	}

	getChannelVoiceStates(channelId: string): Array<SyncVoiceStateRecord> {
		const list: Array<SyncVoiceStateRecord> = [];
		for (const record of this.voiceStates.values()) {
			if (record.channelId === channelId) {
				list.push(record);
			}
		}
		return list;
	}

	getGuildVoiceStates(guildId: string): Array<SyncVoiceStateRecord> {
		const list: Array<SyncVoiceStateRecord> = [];
		for (const record of this.voiceStates.values()) {
			if (record.guildId === guildId) {
				list.push(record);
			}
		}
		return list;
	}

	getAllVoiceStates(): Array<SyncVoiceStateRecord> {
		return [...this.voiceStates.values()];
	}

	setCall(channelId: string, call: CallData, caller?: CallCaller, meta?: SyncCallMeta): void {
		this.calls.set(channelId, call);
		this.touchActivity();
		if (caller) {
			this.callCallers.set(channelId, caller);
		}
		const existingMeta = this.callMeta.get(channelId);
		const nextMeta: SyncCallMeta = meta ?? existingMeta ?? {
			createdAt: Date.now(),
			ringingDeadlineAt: call.ringing.length > 0 ? Date.now() + CALL_RINGING_TIMEOUT_MS : null,
			participants: [...new Set([
				...(caller?.id ? [caller.id] : []),
				...call.voice_states.map((vs) => vs.user_id),
			])],
		};
		this.callMeta.set(channelId, nextMeta);
		if (this.isRemoteSyncEnabled()) {
			this.pendingCallOps.push({kind: 'set', channelId, call, meta: nextMeta});
			this.scheduleBackgroundFlush();
		}
		this.notifyCallsChanged([channelId]);
	}

	getCall(channelId: string): CallData | null {
		return this.calls.get(channelId) ?? null;
	}

	getAllCalls(): Array<CallData> {
		return [...this.calls.values()];
	}

	getCallMeta(channelId: string): SyncCallMeta | null {
		return this.callMeta.get(channelId) ?? null;
	}

	setCallMeta(channelId: string, meta: SyncCallMeta): void {
		this.callMeta.set(channelId, meta);
		const call = this.calls.get(channelId);
		if (call && this.isRemoteSyncEnabled()) {
			this.pendingCallOps.push({kind: 'set', channelId, call, meta});
			this.scheduleBackgroundFlush();
		}
		this.notifyCallsChanged([channelId]);
	}

	recordCallParticipant(channelId: string, userId: string): void {
		const meta = this.callMeta.get(channelId);
		if (!meta) return;
		if (!meta.participants.includes(userId)) {
			this.setCallMeta(channelId, {...meta, participants: [...meta.participants, userId]});
		}
	}

	getCallCaller(channelId: string): CallCaller | undefined {
		return this.callCallers.get(channelId);
	}

	deleteCall(channelId: string): CallData | null {
		const existing = this.calls.get(channelId) ?? null;
		this.calls.delete(channelId);
		this.callMeta.delete(channelId);
		this.callCallers.delete(channelId);
		if (existing && this.isRemoteSyncEnabled()) {
			this.pendingCallOps.push({kind: 'delete', channelId});
			this.scheduleBackgroundFlush();
		}
		if (existing) {
			this.notifyCallsChanged([channelId]);
		}
		return existing;
	}

	setPresence(record: SyncPresenceRecord): void {
		this.presences.set(record.userId, record);
		if (this.isRemoteSyncEnabled()) {
			this.pendingPresenceOps.push({kind: 'set', userId: record.userId, record});
			this.scheduleBackgroundFlush();
		}
	}

	deletePresence(userId: string): void {
		this.presences.delete(userId);
		if (this.isRemoteSyncEnabled()) {
			this.pendingPresenceOps.push({kind: 'delete', userId});
			this.scheduleBackgroundFlush();
		}
	}

	getPresence(userId: string): SyncPresenceRecord | null {
		return this.presences.get(userId) ?? null;
	}

	hasLocalSubscriber(userId: string): boolean {
		for (const sub of this.subscribers) {
			if (sub.userId === userId) return true;
		}
		return false;
	}

	getRecentEventsForTarget(params: {userId: string; guildIds: ReadonlySet<string>}): Array<SyncRealtimeEvent> {
		const now = Date.now();
		return this.recentEvents
			.filter((event) => {
				if (isEventExpired(event, now)) return false;
				if (event.target.kind === 'user') return event.target.userId === params.userId;
				if (event.target.kind === 'users') return event.target.userIds.includes(params.userId);
				return params.guildIds.has(event.target.guildId);
			})
			.sort((a, b) => a.createdAt - b.createdAt || a.seq - b.seq);
	}

	getRecentEventIds(): Array<string> {
		const now = Date.now();
		return this.recentEvents.filter((event) => !isEventExpired(event, now)).map((event) => event.id);
	}

	async flushPendingWrites(): Promise<void> {
		if (!this.isRemoteSyncEnabled()) {
			this.dirty = false;
			this.pendingVoiceOps.length = 0;
			this.pendingCallOps.length = 0;
			this.pendingPresenceOps.length = 0;
			this.pendingEvents.length = 0;
			return;
		}
		if (this.debouncedFlushTimer) {
			clearTimeout(this.debouncedFlushTimer);
			this.debouncedFlushTimer = null;
		}
		while (this.flushInFlight) {
			await this.flushInFlight;
			if (!this.dirty) return;
		}
		if (!this.dirty) return;
		const run = this.performFlush().finally(() => {
			if (this.flushInFlight === run) {
				this.flushInFlight = null;
			}
		});
		this.flushInFlight = run;
		await run;
	}

	private applySnapshotOps(
		baseSnapshot: SyncRealtimeSnapshot,
		voiceOps: ReadonlyArray<PendingVoiceOp>,
		callOps: ReadonlyArray<PendingCallOp>,
		presenceOps: ReadonlyArray<PendingPresenceOp>,
		eventOps: ReadonlyArray<SyncRealtimeEvent>,
	): Array<SyncRealtimeEvent> {
		const now = Date.now();
		baseSnapshot.callMeta = baseSnapshot.callMeta ?? {};
		const voiceDeletedChannels = new Set<string>();
		for (const [k, v] of Object.entries(baseSnapshot.voiceStates)) {
			if (isVoiceStateStale(v, now)) {
				delete baseSnapshot.voiceStates[k];
				voiceDeletedChannels.add(v.channelId);
			}
		}
		for (const [k, v] of Object.entries(baseSnapshot.presences)) {
			if (now - v.updatedAt > PRESENCE_STALE_MS) delete baseSnapshot.presences[k];
		}

		for (const op of voiceOps) {
			if (op.kind === 'set') {
				baseSnapshot.voiceStates[op.key] = op.record;
			} else if (op.kind === 'set_deadline') {
				const existing = baseSnapshot.voiceStates[op.key];
				if (existing && existing.connectionId === op.connectionId) {
					baseSnapshot.voiceStates[op.key] = {...existing, aloneDeadlineAt: op.aloneDeadlineAt};
				}
			} else if (op.kind === 'touch_heartbeat') {
				const existing = baseSnapshot.voiceStates[op.key];
				if (existing && existing.connectionId === op.connectionId) {
					baseSnapshot.voiceStates[op.key] = {...existing, lastHeartbeatAt: op.lastHeartbeatAt};
				}
			} else {
				delete baseSnapshot.voiceStates[op.key];
				voiceDeletedChannels.add(op.channelId);
			}
		}
		for (const op of callOps) {
			if (op.kind === 'set') {
				baseSnapshot.calls[op.channelId] = op.call;
				if (op.meta) {
					baseSnapshot.callMeta[op.channelId] = op.meta;
				}
			} else {
				delete baseSnapshot.calls[op.channelId];
				delete baseSnapshot.callMeta[op.channelId];
			}
		}
		for (const op of presenceOps) {
			if (op.kind === 'set') baseSnapshot.presences[op.userId] = op.record;
			else delete baseSnapshot.presences[op.userId];
		}

		// Reconcile DM calls after CAS merge so simultaneous participant disconnects never leave a zombie call
		const reconciledDeletes: Array<SyncRealtimeEvent> = [];
		const deletedCallChannels = new Set<string>();
		for (const channelId of voiceDeletedChannels) {
			const call = baseSnapshot.calls[channelId];
			if (!call) continue;
			const liveUserIds = new Set<string>();
			for (const vs of Object.values(baseSnapshot.voiceStates)) {
				if (vs.channelId === channelId) {
					liveUserIds.add(vs.userId);
				}
			}
			const nextVoiceStates = call.voice_states.filter((vs) => liveUserIds.has(vs.user_id));
			if (nextVoiceStates.length === 0 && call.ringing.length === 0) {
				delete baseSnapshot.calls[channelId];
				delete baseSnapshot.callMeta[channelId];
				deletedCallChannels.add(channelId);
				const nextSeq = Math.max(baseSnapshot.seq, this.seq) + 1;
				this.seq = nextSeq;
				baseSnapshot.seq = nextSeq;
				reconciledDeletes.push({
					id: `reconcile-call-delete-${channelId}-${nextSeq}-${now}`,
					seq: nextSeq,
					originInstanceId: '__reconcile__',
					createdAt: now,
					target: {kind: 'users', userIds: call.recipients},
					event: 'CALL_DELETE',
					data: {channel_id: channelId},
				});
			} else if (nextVoiceStates.length !== call.voice_states.length) {
				baseSnapshot.calls[channelId] = {
					...call,
					voice_states: nextVoiceStates,
				};
			}
		}

		const mergedEvents = new Map<string, SyncRealtimeEvent>();
		for (const evt of baseSnapshot.events) {
			if (!isEventExpired(evt, now)) {
				mergedEvents.set(evt.id, evt);
			}
		}
		for (const evt of eventOps) {
			if (
				evt.event === 'CALL_UPDATE' &&
				deletedCallChannels.has(String((evt.data as {channel_id?: unknown} | null)?.channel_id ?? ''))
			) {
				continue;
			}
			mergedEvents.set(evt.id, evt);
		}
		for (const evt of reconciledDeletes) {
			mergedEvents.set(evt.id, evt);
		}
		baseSnapshot.events = [...mergedEvents.values()]
			.sort((a, b) => a.createdAt - b.createdAt || a.seq - b.seq)
			.slice(-MAX_EVENT_TAIL);
		baseSnapshot.seq = Math.max(baseSnapshot.seq, this.seq);
		return reconciledDeletes;
	}

	private async performFlush(): Promise<void> {
		while (this.dirty) {
			this.dirty = false;
			const voiceOps = this.pendingVoiceOps;
			const callOps = this.pendingCallOps;
			const presenceOps = this.pendingPresenceOps;
			const eventOps = this.pendingEvents;
			this.pendingVoiceOps = [];
			this.pendingCallOps = [];
			this.pendingPresenceOps = [];
			this.pendingEvents = [];

			if (voiceOps.length === 0 && callOps.length === 0 && presenceOps.length === 0 && eventOps.length === 0) {
				continue;
			}

			this.inFlightVoiceOps = voiceOps;
			this.inFlightCallOps = callOps;
			this.inFlightPresenceOps = presenceOps;

			if (this.useDatabaseRealtime()) {
				try {
					let baseSnapshot: SyncRealtimeSnapshot = {
						version: 1,
						seq: this.seq,
						voiceStates: {},
						calls: {},
						callMeta: {},
						presences: {},
						events: [],
					};
					const row = await fetchOne<SyncRealtimeStateRow>(
						GET_REALTIME_STATE_QUERY.bind({state_id: REALTIME_ROW_ID}),
					);
					let fetchedRemote = false;
					if (row?.snapshot_json) {
						fetchedRemote = true;
						const parsed = JSON.parse(row.snapshot_json) as Partial<SyncRealtimeSnapshot>;
						baseSnapshot = {
							version: 1,
							seq: parsed.seq ?? 0,
							voiceStates: parsed.voiceStates ?? {},
							calls: parsed.calls ?? {},
							callMeta: parsed.callMeta ?? {},
							presences: parsed.presences ?? {},
							events: parsed.events ?? [],
						};
						if (baseSnapshot.seq > this.seq) {
							this.seq = baseSnapshot.seq;
						}
						if (this.dispatchUnseenRemoteEvents(baseSnapshot.events, Date.now())) {
							this.touchActivity();
						}
					}
					const reconciledDeletes = this.applySnapshotOps(baseSnapshot, voiceOps, callOps, presenceOps, eventOps);
					const updatedAt = Date.now();
					await upsertOne(
						SyncRealtimeState.insert({
							state_id: REALTIME_ROW_ID,
							seq: baseSnapshot.seq,
							snapshot_json: JSON.stringify(baseSnapshot),
							updated_at: updatedAt,
						}),
					);
					this.lastSyncedAt = updatedAt;
					this.lastRemoteUpdatedAt = updatedAt;
					this.clearInFlightOps();
					this.reconcileStateMapsAfterFlush(baseSnapshot, updatedAt, fetchedRemote);
					for (const evt of reconciledDeletes) {
						if (this.recordSeenEvent(evt)) {
							this.dispatchLocal(evt);
						}
					}
				} catch (error) {
					this.pendingVoiceOps = [...voiceOps, ...this.pendingVoiceOps];
					this.pendingCallOps = [...callOps, ...this.pendingCallOps];
					this.pendingPresenceOps = [...presenceOps, ...this.pendingPresenceOps];
					this.pendingEvents = [...eventOps, ...this.pendingEvents];
					this.dirty = true;
					this.clearInFlightOps();
					Logger.warn({error}, '[SYNC Realtime] Failed to flush database realtime snapshot; queued for retry');
					this.scheduleBackgroundFlush(100);
					break;
				}
				continue;
			}

			if (!this.useFirebaseRealtime() && !this.useBlobRealtime()) {
				this.clearInFlightOps();
				continue;
			}

			const useFirebase = this.useFirebaseRealtime();

			try {
				for (let attempt = 0; attempt <= MAX_CAS_RETRIES; attempt++) {
					let baseSnapshot: SyncRealtimeSnapshot = {
						version: 1,
						seq: this.seq,
						voiceStates: {},
						calls: {},
						callMeta: {},
						presences: {},
						events: [],
					};
					let currentEtag: string | null = this.remoteEtag;

					let fetchedRemote = false;

					if (attempt > 0 || !currentEtag || currentEtag.startsWith('W/')) {
						if (useFirebase) {
							const fb = await getFirebaseRealtime(null).catch(() => null);
							if (fb && fb.statusCode === 200 && fb.rawJson) {
								fetchedRemote = true;
								const parsed = JSON.parse(fb.rawJson) as Partial<SyncRealtimeSnapshot>;
								baseSnapshot = {
									version: 1,
									seq: parsed.seq ?? 0,
									voiceStates: parsed.voiceStates ?? {},
									calls: parsed.calls ?? {},
									callMeta: parsed.callMeta ?? {},
									presences: parsed.presences ?? {},
									events: parsed.events ?? [],
								};
								if (baseSnapshot.seq > this.seq) {
									this.seq = baseSnapshot.seq;
								}
								if (this.dispatchUnseenRemoteEvents(baseSnapshot.events, Date.now())) {
									this.touchActivity();
								}
							}
							currentEtag = fb?.etag || null;
						} else {
							const [remote, headMeta] = await Promise.all([
								getBlobBuffer(RT_BLOB_PATH, {useCache: false}).catch((err) => {
									this.handleBlobSuspension(err);
									return null;
								}),
								headBlob(RT_BLOB_PATH).catch((err) => {
									this.handleBlobSuspension(err);
									return null;
								}),
							]);
							if (this.blobSuspended) {
								this.clearInFlightOps();
								break;
							}
							if (remote && remote.statusCode === 200 && remote.buffer) {
								fetchedRemote = true;
								const parsed = JSON.parse(remote.buffer.toString('utf8')) as Partial<SyncRealtimeSnapshot>;
								baseSnapshot = {
									version: 1,
									seq: parsed.seq ?? 0,
									voiceStates: parsed.voiceStates ?? {},
									calls: parsed.calls ?? {},
									callMeta: parsed.callMeta ?? {},
									presences: parsed.presences ?? {},
									events: parsed.events ?? [],
								};
								if (baseSnapshot.seq > this.seq) {
									this.seq = baseSnapshot.seq;
								}
								// Dispatch any concurrent remote events immediately so updating remoteEtag below never skips them
								if (this.dispatchUnseenRemoteEvents(baseSnapshot.events, Date.now())) {
									this.touchActivity();
								}
								currentEtag =
									headMeta?.etag || (remote.etag && !remote.etag.startsWith('W/') ? remote.etag : null) || remote.etag || null;
							} else if (headMeta?.etag) {
								currentEtag = headMeta.etag;
							} else {
								currentEtag = null;
							}
						}
					} else {
						for (const [k, v] of this.voiceStates.entries()) baseSnapshot.voiceStates[k] = v;
						for (const [k, v] of this.calls.entries()) baseSnapshot.calls[k] = v;
						for (const [k, v] of this.callMeta.entries()) baseSnapshot.callMeta[k] = v;
						for (const [k, v] of this.presences.entries()) baseSnapshot.presences[k] = v;
						baseSnapshot.events = [...this.recentEvents];
					}

					const reconciledDeletes = this.applySnapshotOps(baseSnapshot, voiceOps, callOps, presenceOps, eventOps);

					try {
						if (useFirebase) {
							const putRes = await putFirebaseRealtime(JSON.stringify(baseSnapshot), currentEtag);
							this.remoteEtag = putRes.etag;
						} else {
							const putRes = await putBlob(RT_BLOB_PATH, JSON.stringify(baseSnapshot), {
								access: 'private',
								allowOverwrite: currentEtag !== null,
								contentType: 'application/json',
								...(currentEtag ? {ifMatch: currentEtag} : {}),
							});
							this.remoteEtag = putRes.etag;
						}
						this.lastSyncedAt = Date.now();
						this.clearInFlightOps();
						this.reconcileStateMapsAfterFlush(baseSnapshot, this.lastSyncedAt, fetchedRemote);
						for (const evt of reconciledDeletes) {
							if (this.recordSeenEvent(evt)) {
								this.dispatchLocal(evt);
							}
						}
						break;
					} catch (error) {
						if (!useFirebase && this.handleBlobSuspension(error)) {
							this.clearInFlightOps();
							break;
						}
						const isCasConflict = useFirebase
							? error instanceof FirebaseCasConflictError ||
								(error instanceof FirebaseError && (error.status === 409 || error.status === 412))
							: error instanceof BlobPreconditionFailedError ||
								(error instanceof VercelBlobError &&
									(error.status === 409 ||
										error.status === 412 ||
										/already exists|precondition|etag/i.test(error.message)));
						if (!isCasConflict || attempt === MAX_CAS_RETRIES) {
							this.pendingVoiceOps = [...voiceOps, ...this.pendingVoiceOps];
							this.pendingCallOps = [...callOps, ...this.pendingCallOps];
							this.pendingPresenceOps = [...presenceOps, ...this.pendingPresenceOps];
							this.pendingEvents = [...eventOps, ...this.pendingEvents];
							this.dirty = true;
							this.clearInFlightOps();
							Logger.warn({error, attempt}, '[SYNC Realtime] Failed to flush realtime snapshot; queued for retry');
							this.scheduleBackgroundFlush(100);
							return;
						}
						await sleep(10 + attempt * 15 + Math.floor(Math.random() * 12));
					}
				}
			} finally {
				this.clearInFlightOps();
			}
		}
	}
}
