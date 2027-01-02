// SPDX-License-Identifier: AGPL-3.0-or-later

import crypto from 'node:crypto';
import {
	FirebaseCasConflictError,
	getFirebaseTable,
	isFirebaseConfigured,
	putFirebaseTable,
} from '@app/api/database/FirebaseClient';
import {Logger} from '@app/api/Logger';
import {
	ALL_SYNC_PLATFORMS,
	getAdProviderById,
	normalizeSyncPlatform,
	resolveConfiguredProviderForPlatform,
	type RewardedAdCallbackPayload,
	type RewardedAdProviderAdapter,
	type SyncPlatformId,
} from '@app/api/rewards/AdProviders';
import {
	DECORATION_BY_ID,
	DECORATION_CATEGORY_LABELS,
	DEFAULT_DECORATION_CATALOG,
	type DecorationCategory,
	type DecorationDefinition,
	type DecorationSlot,
} from '@app/api/rewards/DecorationCatalog';

export const REWARDS_TABLE = 'sync_rewards';
const MAX_CAS_RETRIES = 8;
const MAX_TRANSACTIONS = 5000;
const MAX_AD_SESSIONS = 3000;
const MAX_SUSPICIOUS_EVENTS = 500;
const AD_SESSION_TTL_MS = 10 * 60_000;
const MAX_AD_START_PER_MIN = 12;

export type UraniumTransactionType =
	| 'ad_reward'
	| 'decoration_purchase'
	| 'admin_grant'
	| 'admin_revoke'
	| 'refund'
	| 'promo_reward';

export interface RewardsConfig {
	/** Master kill switch — defaults to false until an approved ad provider is configured. */
	adsEnabled: boolean;
	/** Per-platform availability toggles controlled by administrators. */
	platformAdsEnabled: Record<SyncPlatformId, boolean>;
	/** Server-authoritative Uranium awarded per verified completed ad. */
	uraniumPerAd: number;
	/** Maximum verified ad rewards allowed per user per UTC day (shared across all platforms). */
	dailyAdLimit: number;
	updatedAt: string;
	updatedBy: string | null;
}

export interface UraniumWalletState {
	userId: string;
	balance: number;
	lifetimeEarned: number;
	lifetimeSpent: number;
	dailyAdRewardsByDay: Record<string, number>;
	updatedAt: string;
}

export interface UraniumTransaction {
	id: string;
	idempotencyKey: string | null;
	userId: string;
	type: UraniumTransactionType;
	/** Positive for credits, negative for debits. */
	amount: number;
	balanceAfter: number;
	description: string;
	referenceId: string | null;
	platform: SyncPlatformId | null;
	actorUserId: string | null;
	actorUsername: string | null;
	createdAt: string;
}

export interface AdRewardSession {
	sessionId: string;
	userId: string;
	providerId: string;
	platform: SyncPlatformId;
	rewardAmount: number;
	status: 'pending' | 'completed' | 'expired' | 'rejected';
	providerTransactionId: string | null;
	idempotencyKey: string | null;
	createdAt: string;
	expiresAt: string;
	completedAt: string | null;
}

export interface DecorationOverride {
	priceUranium?: number;
	available?: boolean;
	locked?: boolean;
	updatedAt: string;
	updatedBy: string | null;
}

export interface OwnedDecorationRecord {
	decorationId: string;
	pricePaid: number;
	purchasedAt: string;
	transactionId: string;
}

export interface EquippedDecorations {
	frame: string | null;
	effect: string | null;
	name: string | null;
	background: string | null;
}

export interface SuspiciousRewardEvent {
	id: string;
	at: string;
	reason: string;
	providerId: string;
	sessionId: string | null;
	userId: string | null;
	providerTransactionId: string | null;
	ipHash: string | null;
}

export interface SyncRewardsDoc {
	version: 1;
	config: RewardsConfig;
	walletsByUser: Record<string, UraniumWalletState>;
	transactions: Array<UraniumTransaction>;
	adSessionsById: Record<string, AdRewardSession>;
	claimedCallbackKeys: Record<string, string>;
	decorationsById: Record<string, DecorationOverride>;
	ownedDecorationsByUser: Record<string, Record<string, OwnedDecorationRecord>>;
	equippedByUser: Record<string, EquippedDecorations>;
	suspiciousEvents: Array<SuspiciousRewardEvent>;
}

export interface RewardsStoreAdapter {
	read(): Promise<{doc: SyncRewardsDoc; etag: string | null}>;
	write(doc: SyncRewardsDoc, etag: string | null): Promise<{etag: string | null}>;
}

export function defaultRewardsConfig(): RewardsConfig {
	return {
		adsEnabled: false,
		platformAdsEnabled: {
			web: true,
			windows_exe: true,
			windows_appx: true,
			android_apk: true,
			linux_tar_gz: true,
		},
		uraniumPerAd: 5,
		dailyAdLimit: 10,
		updatedAt: new Date(0).toISOString(),
		updatedBy: null,
	};
}

function emptyRewardsDoc(): SyncRewardsDoc {
	return {
		version: 1,
		config: defaultRewardsConfig(),
		walletsByUser: {},
		transactions: [],
		adSessionsById: {},
		claimedCallbackKeys: {},
		decorationsById: {},
		ownedDecorationsByUser: {},
		equippedByUser: {},
		suspiciousEvents: [],
	};
}

function parseRewardsDoc(rawJson: string | null): SyncRewardsDoc {
	if (!rawJson) return emptyRewardsDoc();
	try {
		const p = JSON.parse(rawJson) as Partial<SyncRewardsDoc>;
		const defCfg = defaultRewardsConfig();
		const cfgIn = p.config && typeof p.config === 'object' ? p.config : {};
		const platIn =
			cfgIn.platformAdsEnabled && typeof cfgIn.platformAdsEnabled === 'object'
				? cfgIn.platformAdsEnabled
				: {};
		const platformAdsEnabled: Record<SyncPlatformId, boolean> = {...defCfg.platformAdsEnabled};
		for (const plat of ALL_SYNC_PLATFORMS) {
			if (typeof platIn[plat] === 'boolean') platformAdsEnabled[plat] = platIn[plat];
		}
		return {
			version: 1,
			config: {
				adsEnabled: cfgIn.adsEnabled === true,
				platformAdsEnabled,
				uraniumPerAd: clampInt(cfgIn.uraniumPerAd, 1, 1000, defCfg.uraniumPerAd),
				dailyAdLimit: clampInt(cfgIn.dailyAdLimit, 0, 100, defCfg.dailyAdLimit),
				updatedAt: typeof cfgIn.updatedAt === 'string' ? cfgIn.updatedAt : defCfg.updatedAt,
				updatedBy: typeof cfgIn.updatedBy === 'string' ? cfgIn.updatedBy : null,
			},
			walletsByUser: p.walletsByUser && typeof p.walletsByUser === 'object' ? p.walletsByUser : {},
			transactions: Array.isArray(p.transactions) ? p.transactions.slice(0, MAX_TRANSACTIONS) : [],
			adSessionsById: p.adSessionsById && typeof p.adSessionsById === 'object' ? p.adSessionsById : {},
			claimedCallbackKeys:
				p.claimedCallbackKeys && typeof p.claimedCallbackKeys === 'object' ? p.claimedCallbackKeys : {},
			decorationsById: p.decorationsById && typeof p.decorationsById === 'object' ? p.decorationsById : {},
			ownedDecorationsByUser:
				p.ownedDecorationsByUser && typeof p.ownedDecorationsByUser === 'object'
					? p.ownedDecorationsByUser
					: {},
			equippedByUser: p.equippedByUser && typeof p.equippedByUser === 'object' ? p.equippedByUser : {},
			suspiciousEvents: Array.isArray(p.suspiciousEvents)
				? p.suspiciousEvents.slice(0, MAX_SUSPICIOUS_EVENTS)
				: [],
		};
	} catch (err) {
		Logger.warn({err}, '[SYNC Rewards] Failed to parse sync_rewards; resetting to empty state');
		return emptyRewardsDoc();
	}
}

const memStore = {doc: emptyRewardsDoc(), etag: 'mem-0'};

export const firebaseRewardsAdapter: RewardsStoreAdapter = {
	async read() {
		if (!isFirebaseConfigured()) {
			return {doc: structuredClone(memStore.doc), etag: memStore.etag};
		}
		const res = await getFirebaseTable(REWARDS_TABLE);
		return {doc: parseRewardsDoc(res.rawJson), etag: res.etag};
	},
	async write(doc, etag) {
		if (!isFirebaseConfigured()) {
			if (etag !== null && etag !== memStore.etag) {
				throw new FirebaseCasConflictError('In-memory CAS conflict');
			}
			memStore.doc = structuredClone(doc);
			memStore.etag = `mem-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
			return {etag: memStore.etag};
		}
		return putFirebaseTable(REWARDS_TABLE, JSON.stringify(doc), etag);
	},
};

let mutexChain: Promise<void> = Promise.resolve();
function withMutex<T>(fn: () => Promise<T>): Promise<T> {
	const next = mutexChain.then(fn, fn);
	mutexChain = next.then(
		() => undefined,
		() => undefined,
	);
	return next;
}

async function mutateRewards<T>(
	adapter: RewardsStoreAdapter,
	mutator: (doc: SyncRewardsDoc) => T | Promise<T>,
): Promise<T> {
	return withMutex(async () => {
		for (let attempt = 0; attempt < MAX_CAS_RETRIES; attempt += 1) {
			const {doc, etag} = await adapter.read();
			const result = await mutator(doc);
			try {
				await adapter.write(doc, etag);
				return result;
			} catch (err) {
				if (err instanceof FirebaseCasConflictError && attempt < MAX_CAS_RETRIES - 1) {
					continue;
				}
				throw err;
			}
		}
		throw new FirebaseCasConflictError('Exceeded CAS retries on sync_rewards');
	});
}

function clampInt(raw: unknown, min: number, max: number, fallback: number): number {
	const n = typeof raw === 'number' ? raw : Number(raw);
	if (!Number.isFinite(n)) return fallback;
	return Math.max(min, Math.min(max, Math.floor(n)));
}

export function utcDayKey(nowMs = Date.now()): string {
	return new Date(nowMs).toISOString().slice(0, 10);
}

function ensureWallet(doc: SyncRewardsDoc, userId: string): UraniumWalletState {
	let wallet = doc.walletsByUser[userId];
	if (!wallet) {
		wallet = {
			userId,
			balance: 0,
			lifetimeEarned: 0,
			lifetimeSpent: 0,
			dailyAdRewardsByDay: {},
			updatedAt: new Date().toISOString(),
		};
		doc.walletsByUser[userId] = wallet;
	}
	if (!wallet.dailyAdRewardsByDay || typeof wallet.dailyAdRewardsByDay !== 'object') {
		wallet.dailyAdRewardsByDay = {};
	}
	return wallet;
}

function pushTransaction(
	doc: SyncRewardsDoc,
	tx: Omit<UraniumTransaction, 'id' | 'createdAt'>,
): UraniumTransaction {
	const entry: UraniumTransaction = {
		id: crypto.randomUUID(),
		createdAt: new Date().toISOString(),
		...tx,
	};
	doc.transactions.unshift(entry);
	if (doc.transactions.length > MAX_TRANSACTIONS) {
		doc.transactions = doc.transactions.slice(0, MAX_TRANSACTIONS);
	}
	return entry;
}

function pushSuspicious(
	doc: SyncRewardsDoc,
	evt: Omit<SuspiciousRewardEvent, 'id' | 'at'>,
): SuspiciousRewardEvent {
	const entry: SuspiciousRewardEvent = {
		id: crypto.randomUUID(),
		at: new Date().toISOString(),
		...evt,
	};
	doc.suspiciousEvents.unshift(entry);
	if (doc.suspiciousEvents.length > MAX_SUSPICIOUS_EVENTS) {
		doc.suspiciousEvents = doc.suspiciousEvents.slice(0, MAX_SUSPICIOUS_EVENTS);
	}
	return entry;
}

function pruneOldAdSessions(doc: SyncRewardsDoc): void {
	const keys = Object.keys(doc.adSessionsById);
	if (keys.length <= MAX_AD_SESSIONS) return;
	const sorted = keys.sort(
		(a, b) =>
			(Date.parse(doc.adSessionsById[a]?.createdAt ?? '') || 0) -
			(Date.parse(doc.adSessionsById[b]?.createdAt ?? '') || 0),
	);
	const drop = sorted.length - MAX_AD_SESSIONS;
	for (let i = 0; i < drop; i += 1) {
		const id = sorted[i];
		if (id) delete doc.adSessionsById[id];
	}
}

function pruneOldDailyCounters(wallet: UraniumWalletState, todayKey: string): void {
	const cutoff = new Date(Date.parse(`${todayKey}T00:00:00Z`) - 30 * 86_400_000).toISOString().slice(0, 10);
	for (const day of Object.keys(wallet.dailyAdRewardsByDay)) {
		if (day < cutoff) delete wallet.dailyAdRewardsByDay[day];
	}
}

const adStartRateBuckets = new Map<string, {count: number; resetAt: number}>();
export function checkAdStartRateLimit(userId: string, now = Date.now()): boolean {
	const cur = adStartRateBuckets.get(userId);
	if (!cur || now >= cur.resetAt) {
		adStartRateBuckets.set(userId, {count: 1, resetAt: now + 60_000});
		return true;
	}
	if (cur.count >= MAX_AD_START_PER_MIN) return false;
	cur.count += 1;
	return true;
}

export function resolveEffectiveDecoration(
	def: DecorationDefinition,
	override?: DecorationOverride,
): DecorationDefinition & {price_uranium: number; available: boolean; locked: boolean} {
	const price =
		typeof override?.priceUranium === 'number' && Number.isFinite(override.priceUranium) && override.priceUranium >= 0
			? Math.floor(override.priceUranium)
			: def.defaultPriceUranium;
	return {
		...def,
		price_uranium: price,
		available: override?.available !== false,
		locked: override?.locked === true,
	};
}

// ===== PUBLIC READS =====

export async function getWalletSnapshot(
	userId: string,
	platformRaw?: string | null,
	adapter: RewardsStoreAdapter = firebaseRewardsAdapter,
	adapters?: ReadonlyArray<RewardedAdProviderAdapter>,
) {
	const {doc} = await adapter.read();
	const wallet = doc.walletsByUser[userId];
	const day = utcDayKey();
	const claimedToday = wallet?.dailyAdRewardsByDay?.[day] ?? 0;
	const dailyRemaining = Math.max(0, doc.config.dailyAdLimit - claimedToday);
	const recentTransactions = doc.transactions.filter((t) => t.userId === userId).slice(0, 15);
	const availability = buildAdAvailability(doc, userId, normalizeSyncPlatform(platformRaw), adapters);
	return {
		user_id: userId,
		balance: wallet?.balance ?? 0,
		lifetime_earned: wallet?.lifetimeEarned ?? 0,
		lifetime_spent: wallet?.lifetimeSpent ?? 0,
		daily_claimed: claimedToday,
		daily_limit: doc.config.dailyAdLimit,
		daily_remaining: dailyRemaining,
		reward_per_ad: doc.config.uraniumPerAd,
		owned_count: Object.keys(doc.ownedDecorationsByUser[userId] ?? {}).length,
		equipped: normalizeEquipped(doc.equippedByUser[userId]),
		ad_availability: availability,
		recent_transactions: recentTransactions,
	};
}

export async function getUserTransactions(
	userId: string,
	opts: {type?: string; limit?: number} = {},
	adapter: RewardsStoreAdapter = firebaseRewardsAdapter,
): Promise<Array<UraniumTransaction>> {
	const {doc} = await adapter.read();
	const limit = Math.min(200, Math.max(1, opts.limit ?? 50));
	const typeFilter = opts.type && opts.type !== 'all' ? opts.type : null;
	return doc.transactions
		.filter((t) => t.userId === userId && (!typeFilter || t.type === typeFilter))
		.slice(0, limit);
}

export async function getUserAdHistory(
	userId: string,
	limit = 30,
	adapter: RewardsStoreAdapter = firebaseRewardsAdapter,
): Promise<Array<AdRewardSession>> {
	const {doc} = await adapter.read();
	return Object.values(doc.adSessionsById)
		.filter((s) => s.userId === userId)
		.sort((a, b) => (Date.parse(b.createdAt) || 0) - (Date.parse(a.createdAt) || 0))
		.slice(0, Math.min(100, Math.max(1, limit)));
}

function buildAdAvailability(
	doc: SyncRewardsDoc,
	userId: string,
	platform: SyncPlatformId,
	adapters?: ReadonlyArray<RewardedAdProviderAdapter>,
) {
	const day = utcDayKey();
	const claimedToday = doc.walletsByUser[userId]?.dailyAdRewardsByDay?.[day] ?? 0;
	const dailyRemaining = Math.max(0, doc.config.dailyAdLimit - claimedToday);
	const base = {
		platform,
		reward_amount: doc.config.uraniumPerAd,
		daily_limit: doc.config.dailyAdLimit,
		daily_claimed: claimedToday,
		daily_remaining: dailyRemaining,
	};

	if (!doc.config.adsEnabled) {
		return {
			...base,
			available: false,
			reason: 'ADS_DISABLED',
			provider_id: null,
			provider_name: null,
			launch_config: null,
			message: 'No advertisements are available right now. Please try again later.',
		};
	}
	if (!doc.config.platformAdsEnabled[platform]) {
		return {
			...base,
			available: false,
			reason: 'PLATFORM_DISABLED',
			provider_id: null,
			provider_name: null,
			launch_config: null,
			message: 'No advertisements are available right now. Please try again later.',
		};
	}
	const provider = resolveConfiguredProviderForPlatform(platform, adapters);
	if (!provider) {
		return {
			...base,
			available: false,
			reason: 'NO_PROVIDER',
			provider_id: null,
			provider_name: null,
			launch_config: null,
			message: 'No advertisements are available right now. Please try again later.',
		};
	}
	if (dailyRemaining <= 0) {
		return {
			...base,
			available: false,
			reason: 'DAILY_LIMIT_REACHED',
			provider_id: provider.id,
			provider_name: provider.displayName,
			launch_config: null,
			message: 'You have reached your daily Uranium ad limit. Come back tomorrow!',
		};
	}
	return {
		...base,
		available: true,
		reason: null,
		provider_id: provider.id,
		provider_name: provider.displayName,
		launch_config: provider.getClientLaunchConfig(platform),
		message: null,
	};
}

export async function getAdAvailability(
	userId: string,
	platformRaw: string | null | undefined,
	adapter: RewardsStoreAdapter = firebaseRewardsAdapter,
	adapters?: ReadonlyArray<RewardedAdProviderAdapter>,
) {
	const {doc} = await adapter.read();
	return buildAdAvailability(doc, userId, normalizeSyncPlatform(platformRaw), adapters);
}

// ===== REWARDED AD SESSION & VERIFIED S2S CALLBACK =====

export async function startAdRewardSession(
	params: {
		userId: string;
		platformRaw?: string | null;
		idempotencyKey?: string | null;
	},
	adapter: RewardsStoreAdapter = firebaseRewardsAdapter,
	adapters?: ReadonlyArray<RewardedAdProviderAdapter>,
): Promise<
	| {ok: true; session: AdRewardSession; launch_config: Record<string, string | null>; provider_name: string}
	| {ok: false; status: number; code: string; message: string}
> {
	const platform = normalizeSyncPlatform(params.platformRaw);
	const idem = params.idempotencyKey?.trim() || null;

	return mutateRewards(adapter, (doc) => {
		if (idem) {
			const existing = Object.values(doc.adSessionsById).find(
				(s) => s.userId === params.userId && s.idempotencyKey === idem,
			);
			if (existing) {
				const prov = getAdProviderById(existing.providerId, adapters);
				return {
					ok: true as const,
					session: existing,
					launch_config: prov ? prov.getClientLaunchConfig(existing.platform) : {},
					provider_name: prov?.displayName ?? existing.providerId,
				};
			}
		}

		const availability = buildAdAvailability(doc, params.userId, platform, adapters);
		if (!availability.available || !availability.provider_id) {
			return {
				ok: false as const,
				status: availability.reason === 'DAILY_LIMIT_REACHED' ? 429 : 503,
				code: availability.reason ?? 'NO_PROVIDER',
				message: availability.message ?? 'No advertisements are available right now. Please try again later.',
			};
		}

		const nowMs = Date.now();
		const session: AdRewardSession = {
			sessionId: crypto.randomUUID(),
			userId: params.userId,
			providerId: availability.provider_id,
			platform,
			rewardAmount: doc.config.uraniumPerAd,
			status: 'pending',
			providerTransactionId: null,
			idempotencyKey: idem,
			createdAt: new Date(nowMs).toISOString(),
			expiresAt: new Date(nowMs + AD_SESSION_TTL_MS).toISOString(),
			completedAt: null,
		};
		doc.adSessionsById[session.sessionId] = session;
		pruneOldAdSessions(doc);
		return {
			ok: true as const,
			session,
			launch_config: availability.launch_config ?? {},
			provider_name: availability.provider_name ?? availability.provider_id,
		};
	});
}

export async function processVerifiedAdCallback(
	params: {
		providerId: string;
		payload: RewardedAdCallbackPayload;
		ipHash: string | null;
	},
	adapter: RewardsStoreAdapter = firebaseRewardsAdapter,
	adapters?: ReadonlyArray<RewardedAdProviderAdapter>,
): Promise<
	| {
			ok: true;
			duplicate: boolean;
			verificationOnly?: boolean;
			session: AdRewardSession | null;
			wallet: UraniumWalletState | null;
			transaction: UraniumTransaction | null;
	  }
	| {ok: false; status: number; code: string; message: string}
> {
	const provider = getAdProviderById(params.providerId, adapters);
	if (!provider || !provider.isConfigured()) {
		await mutateRewards(adapter, (doc) => {
			pushSuspicious(doc, {
				reason: 'UNKNOWN_OR_UNCONFIGURED_PROVIDER',
				providerId: params.providerId,
				sessionId: params.payload.sessionId || null,
				userId: params.payload.userId || null,
				providerTransactionId: params.payload.providerTransactionId || null,
				ipHash: params.ipHash,
			});
		});
		return {ok: false, status: 403, code: 'PROVIDER_NOT_CONFIGURED', message: 'Ad provider is not configured.'};
	}

	const sigCheck = await provider.verifyCallback(params.payload);
	if (!sigCheck.valid) {
		await mutateRewards(adapter, (doc) => {
			pushSuspicious(doc, {
				reason: sigCheck.reason ?? 'INVALID_SIGNATURE',
				providerId: provider.id,
				sessionId: params.payload.sessionId || null,
				userId: params.payload.userId || null,
				providerTransactionId: params.payload.providerTransactionId || null,
				ipHash: params.ipHash,
			});
		});
		return {
			ok: false,
			status: 403,
			code: sigCheck.reason ?? 'INVALID_SIGNATURE',
			message: 'Reward callback signature verification failed.',
		};
	}

	// Google AdMob Console "Verify URL" pings send a valid Google-signed GET request
	// without custom_data/user_id (or with no active session). Acknowledge 200 OK without crediting anything.
	const preSessionId = params.payload.sessionId.trim();
	const preUserId = params.payload.userId.trim();
	if (provider.id === 'google_admob_ssv' && (!preSessionId || !preUserId)) {
		return {
			ok: true,
			duplicate: false,
			verificationOnly: true,
			session: null,
			wallet: null,
			transaction: null,
		};
	}

	return mutateRewards(adapter, (doc) => {
		const sessionId = params.payload.sessionId.trim();
		const providerTxId = params.payload.providerTransactionId.trim();
		if (!sessionId || !providerTxId) {
			return {ok: false as const, status: 400, code: 'INVALID_PAYLOAD', message: 'Missing session or transaction ID.'};
		}

		const replayKey = `${provider.id}:${providerTxId}`;
		const existingSessionIdForTx = doc.claimedCallbackKeys[replayKey];
		if (existingSessionIdForTx) {
			const existingSession = doc.adSessionsById[existingSessionIdForTx];
			if (existingSession && existingSessionIdForTx === sessionId) {
				// Idempotent replay of the exact same completed callback — do NOT double credit.
				return {
					ok: true as const,
					duplicate: true,
					session: existingSession,
					wallet: ensureWallet(doc, existingSession.userId),
					transaction: null,
				};
			}
			pushSuspicious(doc, {
				reason: 'REPLAYED_PROVIDER_TRANSACTION',
				providerId: provider.id,
				sessionId,
				userId: params.payload.userId || null,
				providerTransactionId: providerTxId,
				ipHash: params.ipHash,
			});
			return {ok: false as const, status: 409, code: 'DUPLICATE_CALLBACK', message: 'Transaction ID already claimed.'};
		}

		const session = doc.adSessionsById[sessionId];
		if (!session) {
			pushSuspicious(doc, {
				reason: 'UNKNOWN_SESSION',
				providerId: provider.id,
				sessionId,
				userId: params.payload.userId || null,
				providerTransactionId: providerTxId,
				ipHash: params.ipHash,
			});
			return {ok: false as const, status: 404, code: 'UNKNOWN_SESSION', message: 'Ad reward session not found.'};
		}
		if (session.providerId !== provider.id || session.userId !== params.payload.userId.trim()) {
			pushSuspicious(doc, {
				reason: 'SESSION_IDENTITY_MISMATCH',
				providerId: provider.id,
				sessionId,
				userId: params.payload.userId || null,
				providerTransactionId: providerTxId,
				ipHash: params.ipHash,
			});
			return {ok: false as const, status: 403, code: 'SESSION_MISMATCH', message: 'Session does not match callback.'};
		}
		if (session.status === 'completed') {
			return {
				ok: true as const,
				duplicate: true,
				session,
				wallet: ensureWallet(doc, session.userId),
				transaction: null,
			};
		}
		if (session.status !== 'pending') {
			return {ok: false as const, status: 409, code: 'SESSION_CLOSED', message: 'Ad reward session is no longer active.'};
		}

		const nowMs = Date.now();
		if (nowMs > Date.parse(session.expiresAt)) {
			session.status = 'expired';
			pushSuspicious(doc, {
				reason: 'EXPIRED_SESSION_CALLBACK',
				providerId: provider.id,
				sessionId,
				userId: session.userId,
				providerTransactionId: providerTxId,
				ipHash: params.ipHash,
			});
			return {ok: false as const, status: 410, code: 'SESSION_EXPIRED', message: 'Ad reward session expired.'};
		}

		const wallet = ensureWallet(doc, session.userId);
		const day = utcDayKey(nowMs);
		pruneOldDailyCounters(wallet, day);
		const claimedToday = wallet.dailyAdRewardsByDay[day] ?? 0;
		if (claimedToday >= doc.config.dailyAdLimit) {
			session.status = 'rejected';
			return {
				ok: false as const,
				status: 429,
				code: 'DAILY_LIMIT_REACHED',
				message: 'Daily Uranium ad limit already reached.',
			};
		}

		// Credit strictly using the server-locked session rewardAmount (never client/callback input!)
		const credit = Math.max(0, Math.floor(session.rewardAmount));
		wallet.balance += credit;
		wallet.lifetimeEarned += credit;
		wallet.dailyAdRewardsByDay[day] = claimedToday + 1;
		wallet.updatedAt = new Date(nowMs).toISOString();

		session.status = 'completed';
		session.providerTransactionId = providerTxId;
		session.completedAt = wallet.updatedAt;
		doc.claimedCallbackKeys[replayKey] = session.sessionId;

		const tx = pushTransaction(doc, {
			idempotencyKey: replayKey,
			userId: session.userId,
			type: 'ad_reward',
			amount: credit,
			balanceAfter: wallet.balance,
			description: `Watched rewarded ad via ${provider.displayName}`,
			referenceId: session.sessionId,
			platform: session.platform,
			actorUserId: null,
			actorUsername: null,
		});

		return {ok: true as const, duplicate: false, session, wallet, transaction: tx};
	});
}

// ===== DECORATION SHOP =====

export async function getShopCatalogForUser(
	userId: string,
	adapter: RewardsStoreAdapter = firebaseRewardsAdapter,
) {
	const {doc} = await adapter.read();
	const wallet = doc.walletsByUser[userId];
	const owned = doc.ownedDecorationsByUser[userId] ?? {};
	const equipped = normalizeEquipped(doc.equippedByUser[userId]);

	const items = DEFAULT_DECORATION_CATALOG.map((def) => {
		const eff = resolveEffectiveDecoration(def, doc.decorationsById[def.id]);
		const ownedRecord = owned[def.id] ?? null;
		const isEquipped = equipped[def.slot] === def.id;
		return {
			id: eff.id,
			name: eff.name,
			description: eff.description,
			category: eff.category,
			category_label: DECORATION_CATEGORY_LABELS[eff.category],
			slot: eff.slot,
			price_uranium: eff.price_uranium,
			css_key: eff.cssKey,
			accent_color: eff.accentColor,
			secondary_color: eff.secondaryColor,
			animated: eff.animated,
			rarity: eff.rarity,
			available: eff.available,
			locked: eff.locked,
			owned: Boolean(ownedRecord),
			purchased_at: ownedRecord?.purchasedAt ?? null,
			equipped: isEquipped,
		};
	});

	return {
		balance: wallet?.balance ?? 0,
		equipped,
		categories: DECORATION_CATEGORY_LABELS,
		items,
	};
}

export async function purchaseDecoration(
	params: {
		userId: string;
		decorationId: string;
		platformRaw?: string | null;
		idempotencyKey?: string | null;
	},
	adapter: RewardsStoreAdapter = firebaseRewardsAdapter,
): Promise<
	| {ok: true; duplicate: boolean; balance: number; owned: OwnedDecorationRecord; transaction: UraniumTransaction | null}
	| {ok: false; status: number; code: string; message: string}
> {
	const def = DECORATION_BY_ID.get(params.decorationId);
	if (!def) {
		return {ok: false, status: 404, code: 'UNKNOWN_DECORATION', message: 'Decoration item not found.'};
	}
	const platform = normalizeSyncPlatform(params.platformRaw);
	const idem = params.idempotencyKey?.trim() || null;

	return mutateRewards(adapter, (doc) => {
		const ownedMap = (doc.ownedDecorationsByUser[params.userId] ??= {});
		const existingOwned = ownedMap[def.id];
		if (existingOwned) {
			if (idem) {
				const priorTx = doc.transactions.find(
					(t) => t.userId === params.userId && t.idempotencyKey === idem,
				);
				if (priorTx) {
					return {
						ok: true as const,
						duplicate: true,
						balance: ensureWallet(doc, params.userId).balance,
						owned: existingOwned,
						transaction: priorTx,
					};
				}
			}
			return {
				ok: false as const,
				status: 409,
				code: 'ALREADY_OWNED',
				message: 'You already own this decoration.',
			};
		}

		const eff = resolveEffectiveDecoration(def, doc.decorationsById[def.id]);
		if (!eff.available) {
			return {
				ok: false as const,
				status: 400,
				code: 'UNAVAILABLE',
				message: 'This decoration is currently unavailable for purchase.',
			};
		}
		if (eff.locked) {
			return {
				ok: false as const,
				status: 403,
				code: 'LOCKED',
				message: 'This decoration is currently locked.',
			};
		}

		const wallet = ensureWallet(doc, params.userId);
		const price = eff.price_uranium;
		if (wallet.balance < price) {
			return {
				ok: false as const,
				status: 400,
				code: 'INSUFFICIENT_URANIUM',
				message: `Not enough Uranium. Need ${price}, you have ${wallet.balance}.`,
			};
		}

		// Atomic deduction + ownership grant; rollback/refund on unexpected failure
		const prevBalance = wallet.balance;
		const prevSpent = wallet.lifetimeSpent;
		wallet.balance -= price;
		wallet.lifetimeSpent += price;
		wallet.updatedAt = new Date().toISOString();

		const tx = pushTransaction(doc, {
			idempotencyKey: idem ?? `purchase:${params.userId}:${def.id}`,
			userId: params.userId,
			type: 'decoration_purchase',
			amount: -price,
			balanceAfter: wallet.balance,
			description: `Purchased ${def.name} (${DECORATION_CATEGORY_LABELS[def.category]})`,
			referenceId: def.id,
			platform,
			actorUserId: params.userId,
			actorUsername: null,
		});

		try {
			const record: OwnedDecorationRecord = {
				decorationId: def.id,
				pricePaid: price,
				purchasedAt: wallet.updatedAt,
				transactionId: tx.id,
			};
			ownedMap[def.id] = record;
			return {
				ok: true as const,
				duplicate: false,
				balance: wallet.balance,
				owned: record,
				transaction: tx,
			};
		} catch {
			// Guaranteed refund if ownership assignment ever throws
			wallet.balance = prevBalance;
			wallet.lifetimeSpent = prevSpent;
			pushTransaction(doc, {
				idempotencyKey: `refund:${tx.id}`,
				userId: params.userId,
				type: 'refund',
				amount: price,
				balanceAfter: wallet.balance,
				description: `Automatic refund for failed purchase: ${def.name}`,
				referenceId: tx.id,
				platform,
				actorUserId: null,
				actorUsername: null,
			});
			return {
				ok: false as const,
				status: 500,
				code: 'PURCHASE_FAILED_REFUNDED',
				message: 'Purchase failed and your Uranium was automatically refunded.',
			};
		}
	});
}

function normalizeEquipped(raw: Partial<EquippedDecorations> | null | undefined): EquippedDecorations {
	return {
		frame: typeof raw?.frame === 'string' && raw.frame.trim() ? raw.frame.trim() : null,
		effect: typeof raw?.effect === 'string' && raw.effect.trim() ? raw.effect.trim() : null,
		name: typeof raw?.name === 'string' && raw.name.trim() ? raw.name.trim() : null,
		background: typeof raw?.background === 'string' && raw.background.trim() ? raw.background.trim() : null,
	};
}

export async function equipOrUnequipDecoration(
	params: {userId: string; decorationId: string | null; slot: DecorationSlot},
	adapter: RewardsStoreAdapter = firebaseRewardsAdapter,
): Promise<{ok: true; equipped: EquippedDecorations} | {ok: false; status: number; code: string; message: string}> {
	return mutateRewards(adapter, (doc) => {
		const equipped = normalizeEquipped(doc.equippedByUser[params.userId]);
		doc.equippedByUser[params.userId] = equipped;
		if (params.decorationId === null || params.decorationId === '') {
			equipped[params.slot] = null;
			return {ok: true as const, equipped: {...equipped}};
		}
		const def = DECORATION_BY_ID.get(params.decorationId);
		if (!def) {
			return {ok: false as const, status: 404, code: 'UNKNOWN_DECORATION', message: 'Decoration not found.'};
		}
		if (def.slot !== params.slot) {
			return {ok: false as const, status: 400, code: 'SLOT_MISMATCH', message: 'Decoration does not fit that slot.'};
		}
		const owned = doc.ownedDecorationsByUser[params.userId]?.[def.id];
		if (!owned) {
			return {ok: false as const, status: 403, code: 'NOT_OWNED', message: 'You do not own this decoration.'};
		}
		equipped[def.slot] = def.id;
		return {ok: true as const, equipped: {...equipped}};
	});
}

/**
 * Atomically saves/applies a full profile customization loadout across all 4 slots.
 * Rejects any unowned, unknown, or mismatched decoration WITHOUT overwriting the saved state.
 */
export async function applyEquippedDecorations(
	params: {
		userId: string;
		loadout: Partial<Record<DecorationSlot, string | null>>;
	},
	adapter: RewardsStoreAdapter = firebaseRewardsAdapter,
): Promise<{ok: true; equipped: EquippedDecorations} | {ok: false; status: number; code: string; message: string}> {
	return mutateRewards(adapter, (doc) => {
		const current = normalizeEquipped(doc.equippedByUser[params.userId]);
		const next: EquippedDecorations = {...current};
		const ownedMap = doc.ownedDecorationsByUser[params.userId] ?? {};
		const slots: DecorationSlot[] = ['frame', 'effect', 'name', 'background'];

		for (const slot of slots) {
			if (!(slot in params.loadout)) continue;
			const rawId = params.loadout[slot];
			if (rawId === null || rawId === '' || rawId === undefined) {
				next[slot] = null;
				continue;
			}
			const id = String(rawId).trim();
			const def = DECORATION_BY_ID.get(id);
			if (!def) {
				return {ok: false as const, status: 404, code: 'UNKNOWN_DECORATION', message: `Decoration "${id}" not found.`};
			}
			if (def.slot !== slot) {
				return {ok: false as const, status: 400, code: 'SLOT_MISMATCH', message: `${def.name} cannot be equipped in the ${slot} slot.`};
			}
			if (!ownedMap[def.id]) {
				return {ok: false as const, status: 403, code: 'NOT_OWNED', message: `You do not own "${def.name}".`};
			}
			next[slot] = def.id;
		}

		doc.equippedByUser[params.userId] = next;
		return {ok: true as const, equipped: {...next}};
	});
}

export interface EquippedDecorationPublic {
	frame: {id: string; name: string; css_key: string; accent_color: string; secondary_color: string; animated: boolean} | null;
	effect: {id: string; name: string; css_key: string; accent_color: string; secondary_color: string; animated: boolean} | null;
	name: {id: string; name: string; css_key: string; accent_color: string; secondary_color: string; animated: boolean} | null;
	background: {id: string; name: string; css_key: string; accent_color: string; secondary_color: string; animated: boolean} | null;
}

function mapPublicDecoration(id: string | null) {
	if (!id) return null;
	const def = DECORATION_BY_ID.get(id);
	if (!def) return null;
	return {
		id: def.id,
		name: def.name,
		css_key: def.cssKey,
		accent_color: def.accentColor,
		secondary_color: def.secondaryColor,
		animated: def.animated,
	};
}

export async function getEquippedDecorationsMap(
	userIds: Array<string>,
	adapter: RewardsStoreAdapter = firebaseRewardsAdapter,
): Promise<Record<string, EquippedDecorationPublic>> {
	const {doc} = await adapter.read();
	const out: Record<string, EquippedDecorationPublic> = {};
	for (const uid of userIds.slice(0, 100)) {
		const eq = doc.equippedByUser[uid];
		out[uid] = {
			frame: mapPublicDecoration(eq?.frame ?? null),
			effect: mapPublicDecoration(eq?.effect ?? null),
			name: mapPublicDecoration(eq?.name ?? null),
			background: mapPublicDecoration(eq?.background ?? null),
		};
	}
	return out;
}

// ===== ADMIN CONTROLS =====

export async function getRewardsAdminConfig(
	adapter: RewardsStoreAdapter = firebaseRewardsAdapter,
) {
	const {doc} = await adapter.read();
	return doc.config;
}

export async function updateRewardsAdminConfig(
	params: {
		actorUserId: string;
		adsEnabled?: boolean;
		platformAdsEnabled?: Partial<Record<SyncPlatformId, boolean>>;
		uraniumPerAd?: number;
		dailyAdLimit?: number;
	},
	adapter: RewardsStoreAdapter = firebaseRewardsAdapter,
): Promise<RewardsConfig> {
	return mutateRewards(adapter, (doc) => {
		if (typeof params.adsEnabled === 'boolean') {
			doc.config.adsEnabled = params.adsEnabled;
		}
		if (params.platformAdsEnabled && typeof params.platformAdsEnabled === 'object') {
			for (const plat of ALL_SYNC_PLATFORMS) {
				if (typeof params.platformAdsEnabled[plat] === 'boolean') {
					doc.config.platformAdsEnabled[plat] = params.platformAdsEnabled[plat]!;
				}
			}
		}
		if (params.uraniumPerAd !== undefined) {
			doc.config.uraniumPerAd = clampInt(params.uraniumPerAd, 1, 1000, doc.config.uraniumPerAd);
		}
		if (params.dailyAdLimit !== undefined) {
			doc.config.dailyAdLimit = clampInt(params.dailyAdLimit, 0, 100, doc.config.dailyAdLimit);
		}
		doc.config.updatedAt = new Date().toISOString();
		doc.config.updatedBy = params.actorUserId;
		return {...doc.config, platformAdsEnabled: {...doc.config.platformAdsEnabled}};
	});
}

export async function listDecorationsForAdmin(
	adapter: RewardsStoreAdapter = firebaseRewardsAdapter,
) {
	const {doc} = await adapter.read();
	return DEFAULT_DECORATION_CATALOG.map((def) => {
		const ov = doc.decorationsById[def.id];
		const eff = resolveEffectiveDecoration(def, ov);
		let ownersCount = 0;
		for (const ownedMap of Object.values(doc.ownedDecorationsByUser)) {
			if (ownedMap?.[def.id]) ownersCount += 1;
		}
		return {
			id: eff.id,
			name: eff.name,
			description: eff.description,
			category: eff.category as DecorationCategory,
			category_label: DECORATION_CATEGORY_LABELS[eff.category],
			slot: eff.slot,
			default_price_uranium: def.defaultPriceUranium,
			price_uranium: eff.price_uranium,
			available: eff.available,
			locked: eff.locked,
			rarity: eff.rarity,
			animated: eff.animated,
			accent_color: eff.accentColor,
			owners_count: ownersCount,
		};
	});
}

export async function updateDecorationOverride(
	params: {
		decorationId: string;
		priceUranium?: number;
		available?: boolean;
		locked?: boolean;
		actorUserId: string;
	},
	adapter: RewardsStoreAdapter = firebaseRewardsAdapter,
): Promise<{ok: true; override: DecorationOverride} | {ok: false; status: number; message: string}> {
	if (!DECORATION_BY_ID.has(params.decorationId)) {
		return {ok: false, status: 404, message: 'Decoration not found.'};
	}
	return mutateRewards(adapter, (doc) => {
		const prev = doc.decorationsById[params.decorationId] ?? {
			updatedAt: new Date().toISOString(),
			updatedBy: null,
		};
		const next: DecorationOverride = {
			...prev,
			updatedAt: new Date().toISOString(),
			updatedBy: params.actorUserId,
		};
		if (params.priceUranium !== undefined) {
			const n = Math.floor(Number(params.priceUranium));
			if (!Number.isFinite(n) || n < 0 || n > 1_000_000) {
				return {ok: false as const, status: 400, message: 'Price must be between 0 and 1,000,000 Uranium.'};
			}
			next.priceUranium = n;
		}
		if (typeof params.available === 'boolean') next.available = params.available;
		if (typeof params.locked === 'boolean') next.locked = params.locked;
		doc.decorationsById[params.decorationId] = next;
		return {ok: true as const, override: next};
	});
}

export async function adjustUserUraniumByAdmin(
	params: {
		targetUserId: string;
		amount: number;
		type: 'admin_grant' | 'admin_revoke' | 'refund' | 'promo_reward';
		reason: string;
		actorUserId: string;
		actorUsername: string;
		idempotencyKey?: string | null;
	},
	adapter: RewardsStoreAdapter = firebaseRewardsAdapter,
): Promise<
	| {ok: true; wallet: UraniumWalletState; transaction: UraniumTransaction}
	| {ok: false; status: number; code: string; message: string}
> {
	const rawAmt = Math.floor(Number(params.amount));
	if (!Number.isFinite(rawAmt) || rawAmt <= 0 || rawAmt > 1_000_000) {
		return {ok: false, status: 400, code: 'INVALID_AMOUNT', message: 'Amount must be between 1 and 1,000,000 Uranium.'};
	}
	const reason = params.reason.trim();
	if (reason.length < 3) {
		return {ok: false, status: 400, code: 'REASON_REQUIRED', message: 'Provide a clear reason (min 3 characters).'};
	}
	const signedDelta = params.type === 'admin_revoke' ? -rawAmt : rawAmt;

	return mutateRewards(adapter, (doc) => {
		const wallet = ensureWallet(doc, params.targetUserId);
		if (wallet.balance + signedDelta < 0) {
			return {
				ok: false as const,
				status: 400,
				code: 'NEGATIVE_BALANCE_BLOCKED',
				message: `Cannot revoke ${rawAmt} Uranium — user balance is ${wallet.balance}.`,
			};
		}
		wallet.balance += signedDelta;
		if (signedDelta > 0) wallet.lifetimeEarned += signedDelta;
		wallet.updatedAt = new Date().toISOString();

		const tx = pushTransaction(doc, {
			idempotencyKey: params.idempotencyKey?.trim() || null,
			userId: params.targetUserId,
			type: params.type,
			amount: signedDelta,
			balanceAfter: wallet.balance,
			description: reason,
			referenceId: null,
			platform: null,
			actorUserId: params.actorUserId,
			actorUsername: params.actorUsername,
		});
		return {ok: true as const, wallet: {...wallet}, transaction: tx};
	});
}

export async function listRewardsAdminTransactions(
	opts: {type?: string; userId?: string; limit?: number} = {},
	adapter: RewardsStoreAdapter = firebaseRewardsAdapter,
): Promise<Array<UraniumTransaction>> {
	const {doc} = await adapter.read();
	const limit = Math.min(250, Math.max(1, opts.limit ?? 100));
	return doc.transactions
		.filter(
			(t) =>
				(!opts.type || opts.type === 'all' || t.type === opts.type) &&
				(!opts.userId || t.userId === opts.userId),
		)
		.slice(0, limit);
}

export async function listSuspiciousRewardEvents(
	limit = 100,
	adapter: RewardsStoreAdapter = firebaseRewardsAdapter,
): Promise<Array<SuspiciousRewardEvent>> {
	const {doc} = await adapter.read();
	return doc.suspiciousEvents.slice(0, Math.min(250, Math.max(1, limit)));
}

export function resetRewardsTestState(): void {
	memStore.doc = emptyRewardsDoc();
	memStore.etag = 'mem-0';
	adStartRateBuckets.clear();
}
