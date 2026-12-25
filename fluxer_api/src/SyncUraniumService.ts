// SPDX-License-Identifier: AGPL-3.0-or-later

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
	FirebaseCasConflictError,
	getFirebaseTable,
	isFirebaseConfigured,
	putFirebaseTable,
} from '@app/api/database/FirebaseClient';
import {Logger} from '@app/api/Logger';

const URANIUM_TABLE_NAME = 'sync_uranium_state';
const MAX_CAS_RETRIES = 12;
const MAX_TRANSACTIONS_RETAINED = 5000;
const MAX_SUSPICIOUS_FLAGS_RETAINED = 500;
const MAX_USED_IDEMPOTENCY_KEYS = 10000;
const MAX_AD_SESSIONS_RETAINED = 2000;
const AD_SESSION_TTL_MS = 10 * 60_000;
const LOCAL_DEV_STORE_FILE = path.resolve(process.cwd(), '.sync-uranium-dev.json');

export const DECORATION_CATEGORIES = [
	'animated_frame',
	'profile_border',
	'avatar_effect',
	'name_effect',
	'profile_badge',
	'identity_decoration',
	'seasonal',
	'limited_edition',
] as const;

export type DecorationCategory = (typeof DECORATION_CATEGORIES)[number] | (string & {});

export type DecorationRarity = 'common' | 'rare' | 'epic' | 'legendary' | 'mythic' | 'limited';
export type PackAvailability = 'available' | 'limited' | 'sold_out' | 'archived';

export interface SyncUraniumWallet {
	userId: string;
	balance: number;
	totalEarned: number;
	totalSpent: number;
	showBalanceOnProfile: boolean;
	dailyEarnedDate: string;
	dailyEarnedAmount: number;
	hourlyEarnedWindowStart: number;
	hourlyEarnedCount: number;
	lastAdClaimAt: number;
	updatedAt: string;
}

export type SyncUraniumTransactionType = 'ad_reward' | 'purchase' | 'admin_adjust';

export interface SyncUraniumTransaction {
	id: string;
	userId: string;
	type: SyncUraniumTransactionType;
	amount: number;
	balanceAfter: number;
	reason: string;
	refId: string | null;
	idempotencyKey: string | null;
	createdAt: string;
	meta?: Record<string, string | number | boolean | null>;
}

export interface SyncDecorationItem {
	id: string;
	packId: string;
	name: string;
	description: string;
	category: DecorationCategory;
	rarity: DecorationRarity;
	assetUrl: string | null;
	previewUrl: string | null;
	animationType: 'none' | 'pulse' | 'glow' | 'shimmer' | 'glitch' | 'rainbow' | 'float';
	cssEffect: string | null;
	createdAt: string;
	updatedAt: string;
}

export interface SyncDecorationPack {
	id: string;
	slug: string;
	name: string;
	description: string;
	coverAssetUrl: string | null;
	category: DecorationCategory;
	rarity: DecorationRarity;
	priceUranium: number;
	availability: PackAvailability;
	published: boolean;
	releaseInfo: string | null;
	decorationIds: Array<string>;
	createdAt: string;
	updatedAt: string;
	updatedBy: string;
}

export interface SyncUserInventory {
	ownedPackIds: Array<string>;
	ownedDecorationIds: Array<string>;
	equippedByCategory: Record<string, string>;
}

export interface SyncAdSession {
	id: string;
	userId: string;
	provider: string;
	mode: 'live_webhook' | 'development';
	rewardAmount: number;
	nonce: string;
	status: 'pending' | 'completed' | 'cancelled' | 'expired';
	createdAt: number;
	expiresAt: number;
	completedAt: number | null;
	providerTxId: string | null;
}

export interface SyncSuspiciousFlag {
	id: string;
	userId: string;
	reason: string;
	severity: 'low' | 'medium' | 'high';
	details: string | null;
	createdAt: string;
	resolved: boolean;
}

export interface SyncUraniumConfig {
	adsEnabled: boolean;
	adRewardAmount: number;
	dailyEarnLimit: number;
	hourlyAdLimit: number;
	adCooldownSeconds: number;
	updatedAt: string | null;
	updatedBy: string | null;
}

export interface SyncUraniumState {
	version: number;
	config: SyncUraniumConfig;
	wallets: Record<string, SyncUraniumWallet>;
	transactions: Array<SyncUraniumTransaction>;
	usedIdempotencyKeys: Record<string, string>;
	packs: Record<string, SyncDecorationPack>;
	decorations: Record<string, SyncDecorationItem>;
	inventory: Record<string, SyncUserInventory>;
	adSessions: Record<string, SyncAdSession>;
	suspiciousFlags: Array<SyncSuspiciousFlag>;
}

export class UraniumError extends Error {
	readonly status: number;
	readonly code: string;

	constructor(message: string, status = 400, code = 'uranium_error') {
		super(message);
		this.name = 'UraniumError';
		this.status = status;
		this.code = code;
	}
}

export const DEFAULT_URANIUM_CONFIG: SyncUraniumConfig = {
	adsEnabled: true,
	adRewardAmount: 25,
	dailyEarnLimit: 250,
	hourlyAdLimit: 4,
	adCooldownSeconds: 30,
	updatedAt: null,
	updatedBy: null,
};

function createEmptyState(): SyncUraniumState {
	return {
		version: 1,
		config: {...DEFAULT_URANIUM_CONFIG},
		wallets: {},
		transactions: [],
		usedIdempotencyKeys: {},
		packs: {},
		decorations: {},
		inventory: {},
		adSessions: {},
		suspiciousFlags: [],
	};
}

function todayUtc(): string {
	return new Date().toISOString().slice(0, 10);
}

function sanitizeSafeUrl(raw: unknown): string | null {
	if (typeof raw !== 'string') return null;
	const trimmed = raw.trim();
	if (!trimmed) return null;
	if (trimmed.startsWith('/')) {
		return trimmed.startsWith('//') ? null : trimmed;
	}
	try {
		const parsed = new URL(trimmed);
		if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
			return parsed.href;
		}
		return null;
	} catch {
		return null;
	}
}

function sanitizeSlug(raw: unknown, fallback: string): string {
	const text = typeof raw === 'string' ? raw : fallback;
	const slug = text
		.trim()
		.toLowerCase()
		.replace(/[^a-z0-9_-]+/g, '_')
		.replace(/^_+|_+$/g, '')
		.slice(0, 64);
	return slug || fallback;
}

function ensurePositiveInt(raw: unknown, min: number, max: number, fallback: number): number {
	const n = Number(raw);
	if (!Number.isFinite(n)) return fallback;
	return Math.min(max, Math.max(min, Math.floor(n)));
}

function normalizeState(raw: Partial<SyncUraniumState> | null | undefined): SyncUraniumState {
	const empty = createEmptyState();
	if (!raw || typeof raw !== 'object') return empty;
	return {
		version: typeof raw.version === 'number' ? raw.version : 1,
		config: {
			adsEnabled: typeof raw.config?.adsEnabled === 'boolean' ? raw.config.adsEnabled : DEFAULT_URANIUM_CONFIG.adsEnabled,
			adRewardAmount: ensurePositiveInt(
				raw.config?.adRewardAmount,
				1,
				100_000,
				DEFAULT_URANIUM_CONFIG.adRewardAmount,
			),
			dailyEarnLimit: ensurePositiveInt(
				raw.config?.dailyEarnLimit,
				1,
				1_000_000,
				DEFAULT_URANIUM_CONFIG.dailyEarnLimit,
			),
			hourlyAdLimit: ensurePositiveInt(raw.config?.hourlyAdLimit, 1, 100, DEFAULT_URANIUM_CONFIG.hourlyAdLimit),
			adCooldownSeconds: ensurePositiveInt(
				raw.config?.adCooldownSeconds,
				5,
				86_400,
				DEFAULT_URANIUM_CONFIG.adCooldownSeconds,
			),
			updatedAt: typeof raw.config?.updatedAt === 'string' ? raw.config.updatedAt : null,
			updatedBy: typeof raw.config?.updatedBy === 'string' ? raw.config.updatedBy : null,
		},
		wallets: raw.wallets && typeof raw.wallets === 'object' ? raw.wallets : {},
		transactions: Array.isArray(raw.transactions) ? raw.transactions : [],
		usedIdempotencyKeys:
			raw.usedIdempotencyKeys && typeof raw.usedIdempotencyKeys === 'object' ? raw.usedIdempotencyKeys : {},
		packs: raw.packs && typeof raw.packs === 'object' ? raw.packs : {},
		decorations: raw.decorations && typeof raw.decorations === 'object' ? raw.decorations : {},
		inventory: raw.inventory && typeof raw.inventory === 'object' ? raw.inventory : {},
		adSessions: raw.adSessions && typeof raw.adSessions === 'object' ? raw.adSessions : {},
		suspiciousFlags: Array.isArray(raw.suspiciousFlags) ? raw.suspiciousFlags : [],
	};
}

function getOrInitWallet(state: SyncUraniumState, userId: string): SyncUraniumWallet {
	const existing = state.wallets[userId];
	if (existing) {
		const today = todayUtc();
		if (existing.dailyEarnedDate !== today) {
			existing.dailyEarnedDate = today;
			existing.dailyEarnedAmount = 0;
		}
		if (Date.now() - existing.hourlyEarnedWindowStart >= 3_600_000) {
			existing.hourlyEarnedWindowStart = Date.now();
			existing.hourlyEarnedCount = 0;
		}
		return existing;
	}
	const wallet: SyncUraniumWallet = {
		userId,
		balance: 0,
		totalEarned: 0,
		totalSpent: 0,
		showBalanceOnProfile: false,
		dailyEarnedDate: todayUtc(),
		dailyEarnedAmount: 0,
		hourlyEarnedWindowStart: Date.now(),
		hourlyEarnedCount: 0,
		lastAdClaimAt: 0,
		updatedAt: new Date().toISOString(),
	};
	state.wallets[userId] = wallet;
	return wallet;
}

function getOrInitInventory(state: SyncUraniumState, userId: string): SyncUserInventory {
	let inv = state.inventory[userId];
	if (!inv) {
		inv = {ownedPackIds: [], ownedDecorationIds: [], equippedByCategory: {}};
		state.inventory[userId] = inv;
	}
	return inv;
}

function appendTransaction(state: SyncUraniumState, tx: SyncUraniumTransaction): void {
	state.transactions.unshift(tx);
	if (state.transactions.length > MAX_TRANSACTIONS_RETAINED) {
		state.transactions.length = MAX_TRANSACTIONS_RETAINED;
	}
	if (tx.idempotencyKey) {
		state.usedIdempotencyKeys[tx.idempotencyKey] = tx.id;
		const keys = Object.keys(state.usedIdempotencyKeys);
		if (keys.length > MAX_USED_IDEMPOTENCY_KEYS) {
			for (const oldKey of keys.slice(0, keys.length - MAX_USED_IDEMPOTENCY_KEYS)) {
				delete state.usedIdempotencyKeys[oldKey];
			}
		}
	}
}

function recordSuspicious(
	state: SyncUraniumState,
	userId: string,
	reason: string,
	severity: SyncSuspiciousFlag['severity'],
	details: string | null = null,
): void {
	state.suspiciousFlags.unshift({
		id: `flag_${crypto.randomBytes(6).toString('hex')}`,
		userId,
		reason,
		severity,
		details,
		createdAt: new Date().toISOString(),
		resolved: false,
	});
	if (state.suspiciousFlags.length > MAX_SUSPICIOUS_FLAGS_RETAINED) {
		state.suspiciousFlags.length = MAX_SUSPICIOUS_FLAGS_RETAINED;
	}
}

function pruneAdSessions(state: SyncUraniumState, now: number): void {
	const entries = Object.entries(state.adSessions);
	for (const [id, session] of entries) {
		if (session.status === 'pending' && session.expiresAt < now) {
			session.status = 'expired';
		}
		if (entries.length > MAX_AD_SESSIONS_RETAINED && session.status !== 'pending') {
			delete state.adSessions[id];
		}
	}
}

export function getRewardedAdProviderStatus(): {
	provider: string;
	providerConfigured: boolean;
	mode: 'live_webhook' | 'development';
	devAdsEnabled: boolean;
} {
	const provider = (process.env.SYNC_REWARDED_AD_PROVIDER || '').trim();
	const secret = (process.env.SYNC_REWARDED_AD_WEBHOOK_SECRET || '').trim();
	const providerConfigured = Boolean(provider && secret);
	const devAdsEnabled =
		!providerConfigured &&
		(process.env.NODE_ENV !== 'production' || process.env.SYNC_URANIUM_ENABLE_DEV_ADS === 'true');
	return {
		provider: providerConfigured ? provider : 'unconfigured',
		providerConfigured,
		mode: providerConfigured ? 'live_webhook' : 'development',
		devAdsEnabled,
	};
}

export function verifyRewardedAdSignature(rawBody: string, signatureHeader: string | null): boolean {
	const secret = (process.env.SYNC_REWARDED_AD_WEBHOOK_SECRET || '').trim();
	if (!secret || !signatureHeader) return false;
	const provided = signatureHeader.trim().replace(/^sha256=/i, '');
	const expected = crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
	try {
		const a = Buffer.from(provided, 'hex');
		const b = Buffer.from(expected, 'hex');
		return a.length === b.length && a.length > 0 && crypto.timingSafeEqual(a, b);
	} catch {
		return false;
	}
}

export interface SyncUraniumPersistence {
	read: () => Promise<{state: SyncUraniumState; etag: string | null}>;
	write: (state: SyncUraniumState, etag: string | null) => Promise<{etag: string | null}>;
}

class MemoryAndFilePersistence implements SyncUraniumPersistence {
	private state: SyncUraniumState | null = null;
	private version = 0;

	constructor(private readonly persistToDisk: boolean) {}

	async read(): Promise<{state: SyncUraniumState; etag: string | null}> {
		if (!this.state) {
			if (this.persistToDisk && fs.existsSync(LOCAL_DEV_STORE_FILE)) {
				try {
					const raw = JSON.parse(fs.readFileSync(LOCAL_DEV_STORE_FILE, 'utf8')) as Partial<SyncUraniumState>;
					this.state = normalizeState(raw);
				} catch {
					this.state = createEmptyState();
				}
			} else {
				this.state = createEmptyState();
			}
		}
		return {
			state: structuredClone(this.state),
			etag: String(this.version),
		};
	}

	async write(state: SyncUraniumState, etag: string | null): Promise<{etag: string | null}> {
		if (etag !== null && etag !== String(this.version)) {
			throw new FirebaseCasConflictError('Local Uranium store CAS conflict');
		}
		this.version += 1;
		this.state = structuredClone(state);
		if (this.persistToDisk) {
			try {
				fs.writeFileSync(LOCAL_DEV_STORE_FILE, JSON.stringify(this.state), 'utf8');
			} catch (error) {
				Logger.warn({error}, '[SYNC Uranium] Failed to write local dev store');
			}
		}
		return {etag: String(this.version)};
	}
}

class FirebaseUraniumPersistence implements SyncUraniumPersistence {
	async read(): Promise<{state: SyncUraniumState; etag: string | null}> {
		const res = await getFirebaseTable(URANIUM_TABLE_NAME);
		if (!res || res.statusCode !== 200 || !res.rawJson) {
			return {state: createEmptyState(), etag: res?.etag ?? null};
		}
		try {
			return {
				state: normalizeState(JSON.parse(res.rawJson) as Partial<SyncUraniumState>),
				etag: res.etag ?? null,
			};
		} catch {
			return {state: createEmptyState(), etag: res.etag ?? null};
		}
	}

	async write(state: SyncUraniumState, etag: string | null): Promise<{etag: string | null}> {
		const res = await putFirebaseTable(URANIUM_TABLE_NAME, JSON.stringify(state), etag);
		return {etag: res?.etag ?? null};
	}
}

function buildDefaultPersistence(): SyncUraniumPersistence {
	if (isFirebaseConfigured()) {
		return new FirebaseUraniumPersistence();
	}
	return new MemoryAndFilePersistence(process.env.NODE_ENV !== 'test');
}

export class SyncUraniumService {
	private readonly persistence: SyncUraniumPersistence;

	constructor(persistence?: SyncUraniumPersistence) {
		this.persistence = persistence ?? buildDefaultPersistence();
	}

	private async readState(): Promise<SyncUraniumState> {
		return (await this.persistence.read()).state;
	}

	private async mutate<T>(fn: (state: SyncUraniumState) => T): Promise<T> {
		for (let attempt = 0; attempt < MAX_CAS_RETRIES; attempt += 1) {
			const {state, etag} = await this.persistence.read();
			const result = fn(state);
			try {
				await this.persistence.write(state, etag);
				return result;
			} catch (error) {
				if (error instanceof FirebaseCasConflictError && attempt < MAX_CAS_RETRIES - 1) {
					continue;
				}
				throw error;
			}
		}
		throw new UraniumError('Concurrent update conflict, please retry', 409, 'conflict');
	}

	async getWalletSummary(userId: string, txLimit = 20) {
		const state = await this.readState();
		const wallet = getOrInitWallet(state, userId);
		const now = Date.now();
		const dailyRemaining = Math.max(0, state.config.dailyEarnLimit - wallet.dailyEarnedAmount);
		const hourlyRemaining = Math.max(0, state.config.hourlyAdLimit - wallet.hourlyEarnedCount);
		const cooldownRemainingMs = Math.max(0, wallet.lastAdClaimAt + state.config.adCooldownSeconds * 1000 - now);
		const transactions = state.transactions
			.filter((tx) => tx.userId === userId)
			.slice(0, Math.min(Math.max(1, txLimit), 100));
		const adProvider = getRewardedAdProviderStatus();
		return {
			wallet: {
				balance: wallet.balance,
				total_earned: wallet.totalEarned,
				total_spent: wallet.totalSpent,
				show_balance_on_profile: wallet.showBalanceOnProfile,
				updated_at: wallet.updatedAt,
			},
			earning: {
				ads_enabled: state.config.adsEnabled,
				reward_amount: state.config.adRewardAmount,
				daily_limit: state.config.dailyEarnLimit,
				daily_earned: wallet.dailyEarnedAmount,
				daily_remaining: dailyRemaining,
				hourly_limit: state.config.hourlyAdLimit,
				hourly_count: wallet.hourlyEarnedCount,
				hourly_remaining: hourlyRemaining,
				cooldown_seconds: state.config.adCooldownSeconds,
				cooldown_remaining_seconds: Math.ceil(cooldownRemainingMs / 1000),
				...adProvider,
			},
			transactions,
		};
	}

	async listTransactions(userId: string, limit = 50) {
		const state = await this.readState();
		return {
			transactions: state.transactions
				.filter((tx) => tx.userId === userId)
				.slice(0, Math.min(Math.max(1, limit), 200)),
		};
	}

	async setPrivacy(userId: string, showBalanceOnProfile: boolean) {
		return this.mutate((state) => {
			const wallet = getOrInitWallet(state, userId);
			wallet.showBalanceOnProfile = Boolean(showBalanceOnProfile);
			wallet.updatedAt = new Date().toISOString();
			return {
				show_balance_on_profile: wallet.showBalanceOnProfile,
			};
		});
	}

	async getProfileUraniumAndDecorations(targetUserId: string, viewerUserId: string | null) {
		const state = await this.readState();
		const wallet = state.wallets[targetUserId];
		const inventory = state.inventory[targetUserId];
		const isOwner = viewerUserId !== null && viewerUserId === targetUserId;
		const showBalance = Boolean(wallet?.showBalanceOnProfile);

		const equipped: Record<string, SyncDecorationItem> = {};
		if (inventory) {
			for (const [category, decorationId] of Object.entries(inventory.equippedByCategory)) {
				const item = state.decorations[decorationId];
				if (item && inventory.ownedDecorationIds.includes(decorationId)) {
					equipped[category] = item;
				}
			}
		}

		// Strictly enforce privacy on the backend: never include balance when private and viewer is not owner
		if (isOwner || showBalance) {
			return {
				user_id: targetUserId,
				show_balance_on_profile: showBalance,
				balance: wallet?.balance ?? 0,
				equipped,
			};
		}
		return {
			user_id: targetUserId,
			show_balance_on_profile: false,
			equipped,
		};
	}

	async getMarketplace(userId: string) {
		const state = await this.readState();
		const inv = state.inventory[userId] ?? {ownedPackIds: [], ownedDecorationIds: [], equippedByCategory: {}};
		const ownedPacks = new Set(inv.ownedPackIds);
		const ownedDecorations = new Set(inv.ownedDecorationIds);

		const categories = new Set<string>(DECORATION_CATEGORIES);
		const packs = Object.values(state.packs)
			.filter((pack) => pack.published)
			.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
			.map((pack) => {
				categories.add(pack.category);
				const items = pack.decorationIds
					.map((id) => state.decorations[id])
					.filter((item): item is SyncDecorationItem => Boolean(item))
					.map((item) => {
						categories.add(item.category);
						return {
							...item,
							owned: ownedDecorations.has(item.id),
							equipped: inv.equippedByCategory[item.category] === item.id,
						};
					});
				return {
					...pack,
					owned: ownedPacks.has(pack.id),
					decorations: items,
				};
			});

		return {
			categories: Array.from(categories),
			packs,
			balance: state.wallets[userId]?.balance ?? 0,
			equipped_by_category: inv.equippedByCategory,
		};
	}

	async getInventory(userId: string) {
		const state = await this.readState();
		const inv = state.inventory[userId] ?? {ownedPackIds: [], ownedDecorationIds: [], equippedByCategory: {}};
		const ownedPacks = inv.ownedPackIds
			.map((id) => state.packs[id])
			.filter((p): p is SyncDecorationPack => Boolean(p));
		const ownedDecorations = inv.ownedDecorationIds
			.map((id) => state.decorations[id])
			.filter((d): d is SyncDecorationItem => Boolean(d))
			.map((d) => ({
				...d,
				equipped: inv.equippedByCategory[d.category] === d.id,
			}));
		return {
			owned_packs: ownedPacks,
			owned_decorations: ownedDecorations,
			equipped_by_category: inv.equippedByCategory,
		};
	}

	async purchasePack(userId: string, packId: string, idempotencyKey: string | null) {
		return this.mutate((state) => {
			const cleanKey = idempotencyKey ? `purchase:${userId}:${idempotencyKey.slice(0, 128)}` : null;
			if (cleanKey && state.usedIdempotencyKeys[cleanKey]) {
				const existingTx = state.transactions.find((t) => t.id === state.usedIdempotencyKeys[cleanKey]);
				return {
					duplicate: true,
					balance: state.wallets[userId]?.balance ?? 0,
					transaction: existingTx ?? null,
					inventory: getOrInitInventory(state, userId),
				};
			}

			const pack = state.packs[packId];
			if (!pack || !pack.published) {
				throw new UraniumError('Decoration pack not found or unavailable', 404, 'pack_not_found');
			}
			if (pack.availability === 'sold_out' || pack.availability === 'archived') {
				throw new UraniumError('This pack is no longer available for purchase', 400, 'pack_unavailable');
			}
			const price = ensurePositiveInt(pack.priceUranium, 0, 100_000_000, 0);
			const inv = getOrInitInventory(state, userId);
			if (inv.ownedPackIds.includes(pack.id)) {
				throw new UraniumError('You already own this decoration pack', 409, 'already_owned');
			}
			const wallet = getOrInitWallet(state, userId);
			if (wallet.balance < price) {
				throw new UraniumError(
					`Insufficient Uranium balance. Need ${price} U, have ${wallet.balance} U.`,
					400,
					'insufficient_balance',
				);
			}

			wallet.balance -= price;
			wallet.totalSpent += price;
			wallet.updatedAt = new Date().toISOString();

			inv.ownedPackIds.push(pack.id);
			for (const decoId of pack.decorationIds) {
				if (state.decorations[decoId] && !inv.ownedDecorationIds.includes(decoId)) {
					inv.ownedDecorationIds.push(decoId);
				}
			}

			const tx: SyncUraniumTransaction = {
				id: `utx_${crypto.randomBytes(8).toString('hex')}`,
				userId,
				type: 'purchase',
				amount: -price,
				balanceAfter: wallet.balance,
				reason: `Unlocked pack: ${pack.name}`,
				refId: pack.id,
				idempotencyKey: cleanKey,
				createdAt: new Date().toISOString(),
				meta: {packId: pack.id, packName: pack.name},
			};
			appendTransaction(state, tx);
			return {
				duplicate: false,
				balance: wallet.balance,
				transaction: tx,
				inventory: inv,
			};
		});
	}

	async equipDecoration(userId: string, category: string, decorationId: string | null) {
		const cleanCategory = sanitizeSlug(category, '');
		if (!cleanCategory) {
			throw new UraniumError('Valid decoration category is required', 400, 'invalid_category');
		}
		return this.mutate((state) => {
			const inv = getOrInitInventory(state, userId);
			if (decorationId === null || decorationId === '') {
				delete inv.equippedByCategory[cleanCategory];
				return {equipped_by_category: {...inv.equippedByCategory}};
			}
			if (!inv.ownedDecorationIds.includes(decorationId)) {
				throw new UraniumError('You do not own this decoration', 403, 'not_owned');
			}
			const item = state.decorations[decorationId];
			if (!item) {
				throw new UraniumError('Decoration not found', 404, 'decoration_not_found');
			}
			inv.equippedByCategory[item.category] = item.id;
			return {equipped_by_category: {...inv.equippedByCategory}};
		});
	}

	async startAdSession(userId: string) {
		const providerStatus = getRewardedAdProviderStatus();
		if (!providerStatus.providerConfigured && !providerStatus.devAdsEnabled) {
			throw new UraniumError(
				'Rewarded advertising provider is not configured yet.',
				503,
				'ad_provider_unconfigured',
			);
		}
		return this.mutate((state) => {
			if (!state.config.adsEnabled) {
				throw new UraniumError(
					'Rewarded advertisements are currently disabled by an administrator.',
					503,
					'ads_disabled',
				);
			}
			const now = Date.now();
			pruneAdSessions(state, now);
			const wallet = getOrInitWallet(state, userId);
			const cooldownMs = state.config.adCooldownSeconds * 1000;
			if (wallet.lastAdClaimAt > 0 && now - wallet.lastAdClaimAt < cooldownMs) {
				const retryAfter = Math.ceil((cooldownMs - (now - wallet.lastAdClaimAt)) / 1000);
				recordSuspicious(state, userId, 'ad_cooldown_violation', 'low', `Retry attempted ${retryAfter}s early`);
				throw new UraniumError(
					`Please wait ${retryAfter}s before starting another rewarded ad.`,
					429,
					'ad_cooldown',
				);
			}
			if (wallet.hourlyEarnedCount >= state.config.hourlyAdLimit) {
				recordSuspicious(state, userId, 'hourly_ad_limit_hit', 'low');
				throw new UraniumError('Hourly rewarded ad limit reached. Please try again later.', 429, 'hourly_limit');
			}
			if (wallet.dailyEarnedAmount + state.config.adRewardAmount > state.config.dailyEarnLimit) {
				throw new UraniumError('Daily Uranium earning limit reached. Come back tomorrow!', 429, 'daily_limit');
			}

			const session: SyncAdSession = {
				id: `ads_${crypto.randomBytes(10).toString('hex')}`,
				userId,
				provider: providerStatus.provider,
				mode: providerStatus.mode,
				rewardAmount: state.config.adRewardAmount,
				nonce: crypto.randomBytes(12).toString('hex'),
				status: 'pending',
				createdAt: now,
				expiresAt: now + AD_SESSION_TTL_MS,
				completedAt: null,
				providerTxId: null,
			};
			state.adSessions[session.id] = session;
			return {
				session_id: session.id,
				provider: session.provider,
				mode: session.mode,
				reward_amount: session.rewardAmount,
				expires_at: new Date(session.expiresAt).toISOString(),
			};
		});
	}

	async cancelAdSession(userId: string, sessionId: string) {
		return this.mutate((state) => {
			const session = state.adSessions[sessionId];
			if (!session || session.userId !== userId) {
				throw new UraniumError('Ad session not found', 404, 'session_not_found');
			}
			if (session.status === 'pending') {
				session.status = 'cancelled';
			}
			return {status: session.status};
		});
	}

	async completeVerifiedAdReward(params: {
		sessionId: string;
		providerTxId: string;
		source: 'webhook' | 'dev_test';
	}) {
		const {sessionId, providerTxId, source} = params;
		const cleanProviderTxId = providerTxId.trim().slice(0, 128);
		if (!cleanProviderTxId) {
			throw new UraniumError('provider_tx_id is required', 400, 'invalid_provider_tx');
		}
		return this.mutate((state) => {
			if (!state.config.adsEnabled) {
				throw new UraniumError(
					'Rewarded advertisements are currently disabled by an administrator.',
					503,
					'ads_disabled',
				);
			}
			const now = Date.now();
			pruneAdSessions(state, now);
			const session = state.adSessions[sessionId];
			if (!session) {
				throw new UraniumError('Ad session not found', 404, 'session_not_found');
			}
			const idemKey = `ad_reward:${session.provider}:${cleanProviderTxId}`;
			if (state.usedIdempotencyKeys[idemKey]) {
				recordSuspicious(
					state,
					session.userId,
					'duplicate_ad_reward_replay',
					'medium',
					`provider_tx_id=${cleanProviderTxId}`,
				);
				return {
					duplicate: true,
					balance: state.wallets[session.userId]?.balance ?? 0,
					reward_amount: 0,
					session_status: session.status,
				};
			}
			if (session.status === 'completed') {
				recordSuspicious(
					state,
					session.userId,
					'duplicate_ad_session_complete',
					'medium',
					`session=${sessionId}`,
				);
				return {
					duplicate: true,
					balance: state.wallets[session.userId]?.balance ?? 0,
					reward_amount: 0,
					session_status: session.status,
				};
			}
			if (session.status !== 'pending' || session.expiresAt < now) {
				session.status = 'expired';
				throw new UraniumError('Ad session has expired or was cancelled', 400, 'session_expired');
			}

			const wallet = getOrInitWallet(state, session.userId);
			if (
				wallet.hourlyEarnedCount >= state.config.hourlyAdLimit ||
				wallet.dailyEarnedAmount + session.rewardAmount > state.config.dailyEarnLimit
			) {
				session.status = 'expired';
				recordSuspicious(state, session.userId, 'ad_limit_exceeded_on_callback', 'high');
				throw new UraniumError('Earning limit exceeded', 429, 'limit_exceeded');
			}

			session.status = 'completed';
			session.completedAt = now;
			session.providerTxId = cleanProviderTxId;

			wallet.balance += session.rewardAmount;
			wallet.totalEarned += session.rewardAmount;
			wallet.dailyEarnedAmount += session.rewardAmount;
			wallet.hourlyEarnedCount += 1;
			wallet.lastAdClaimAt = now;
			wallet.updatedAt = new Date().toISOString();

			const tx: SyncUraniumTransaction = {
				id: `utx_${crypto.randomBytes(8).toString('hex')}`,
				userId: session.userId,
				type: 'ad_reward',
				amount: session.rewardAmount,
				balanceAfter: wallet.balance,
				reason:
					source === 'dev_test'
						? 'Rewarded ad test completion (development mode)'
						: `Rewarded ad completion (${session.provider})`,
				refId: session.id,
				idempotencyKey: idemKey,
				createdAt: new Date().toISOString(),
				meta: {provider: session.provider, source},
			};
			appendTransaction(state, tx);
			return {
				duplicate: false,
				balance: wallet.balance,
				reward_amount: session.rewardAmount,
				session_status: session.status,
				transaction: tx,
			};
		});
	}

	async recordInvalidAdWebhook(reason: string): Promise<void> {
		await this.mutate((state) => {
			recordSuspicious(state, 'system', 'invalid_ad_webhook_signature', 'high', reason);
		}).catch(() => {});
	}

	// ── Admin Operations ──────────────────────────────────────────────────

	async getAdminOverview() {
		const state = await this.readState();
		const totalSupply = Object.values(state.wallets).reduce((sum, w) => sum + w.balance, 0);
		return {
			config: state.config,
			ad_provider: getRewardedAdProviderStatus(),
			stats: {
				wallet_count: Object.keys(state.wallets).length,
				total_uranium_in_circulation: totalSupply,
				pack_count: Object.keys(state.packs).length,
				published_pack_count: Object.values(state.packs).filter((p) => p.published).length,
				decoration_count: Object.keys(state.decorations).length,
				transaction_count: state.transactions.length,
				open_flag_count: state.suspiciousFlags.filter((f) => !f.resolved).length,
			},
			packs: Object.values(state.packs)
				.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
				.map((pack) => ({
					...pack,
					decorations: pack.decorationIds
						.map((id) => state.decorations[id])
						.filter((item): item is SyncDecorationItem => Boolean(item)),
				})),
			decorations: Object.values(state.decorations),
			recent_transactions: state.transactions.slice(0, 100),
			suspicious_flags: state.suspiciousFlags.slice(0, 100),
		};
	}

	async updateConfig(patch: Partial<SyncUraniumConfig>, adminUsername: string) {
		return this.mutate((state) => {
			state.config = {
				adsEnabled: typeof patch.adsEnabled === 'boolean' ? patch.adsEnabled : state.config.adsEnabled,
				adRewardAmount: ensurePositiveInt(patch.adRewardAmount, 1, 100_000, state.config.adRewardAmount),
				dailyEarnLimit: ensurePositiveInt(patch.dailyEarnLimit, 1, 1_000_000, state.config.dailyEarnLimit),
				hourlyAdLimit: ensurePositiveInt(patch.hourlyAdLimit, 1, 100, state.config.hourlyAdLimit),
				adCooldownSeconds: ensurePositiveInt(patch.adCooldownSeconds, 5, 86_400, state.config.adCooldownSeconds),
				updatedAt: new Date().toISOString(),
				updatedBy: adminUsername,
			};
			return state.config;
		});
	}

	async createPack(input: Record<string, unknown>, adminUsername: string) {
		const name = typeof input.name === 'string' ? input.name.trim().slice(0, 80) : '';
		if (!name) {
			throw new UraniumError('Pack name is required', 400, 'invalid_name');
		}
		const allowedRarity = new Set<DecorationRarity>(['common', 'rare', 'epic', 'legendary', 'mythic', 'limited']);
		const allowedAvailability = new Set<PackAvailability>(['available', 'limited', 'sold_out', 'archived']);
		const now = new Date().toISOString();
		const id = `pack_${crypto.randomBytes(6).toString('hex')}`;
		const pack: SyncDecorationPack = {
			id,
			slug: sanitizeSlug(input.slug ?? name, id),
			name,
			description: typeof input.description === 'string' ? input.description.trim().slice(0, 600) : '',
			coverAssetUrl: sanitizeSafeUrl(input.coverAssetUrl ?? input.cover_asset_url),
			category: sanitizeSlug(input.category, 'animated_frame'),
			rarity: allowedRarity.has(input.rarity as DecorationRarity) ? (input.rarity as DecorationRarity) : 'rare',
			priceUranium: ensurePositiveInt(input.priceUranium ?? input.price_uranium, 0, 100_000_000, 100),
			availability: allowedAvailability.has(input.availability as PackAvailability)
				? (input.availability as PackAvailability)
				: 'available',
			published: Boolean(input.published),
			releaseInfo:
				typeof (input.releaseInfo ?? input.release_info) === 'string'
					? String(input.releaseInfo ?? input.release_info).trim().slice(0, 200) || null
					: null,
			decorationIds: [],
			createdAt: now,
			updatedAt: now,
			updatedBy: adminUsername,
		};
		return this.mutate((state) => {
			state.packs[id] = pack;
			return pack;
		});
	}

	async updatePack(packId: string, input: Record<string, unknown>, adminUsername: string) {
		const allowedRarity = new Set<DecorationRarity>(['common', 'rare', 'epic', 'legendary', 'mythic', 'limited']);
		const allowedAvailability = new Set<PackAvailability>(['available', 'limited', 'sold_out', 'archived']);
		return this.mutate((state) => {
			const pack = state.packs[packId];
			if (!pack) {
				throw new UraniumError('Pack not found', 404, 'pack_not_found');
			}
			if (typeof input.name === 'string' && input.name.trim()) {
				pack.name = input.name.trim().slice(0, 80);
			}
			if (typeof input.description === 'string') {
				pack.description = input.description.trim().slice(0, 600);
			}
			if ('coverAssetUrl' in input || 'cover_asset_url' in input) {
				pack.coverAssetUrl = sanitizeSafeUrl(input.coverAssetUrl ?? input.cover_asset_url);
			}
			if (typeof input.category === 'string' && input.category.trim()) {
				pack.category = sanitizeSlug(input.category, pack.category);
			}
			if (allowedRarity.has(input.rarity as DecorationRarity)) {
				pack.rarity = input.rarity as DecorationRarity;
			}
			if ('priceUranium' in input || 'price_uranium' in input) {
				pack.priceUranium = ensurePositiveInt(
					input.priceUranium ?? input.price_uranium,
					0,
					100_000_000,
					pack.priceUranium,
				);
			}
			if (allowedAvailability.has(input.availability as PackAvailability)) {
				pack.availability = input.availability as PackAvailability;
			}
			if (typeof input.published === 'boolean') {
				pack.published = input.published;
			}
			if ('releaseInfo' in input || 'release_info' in input) {
				const val = input.releaseInfo ?? input.release_info;
				pack.releaseInfo = typeof val === 'string' ? val.trim().slice(0, 200) || null : null;
			}
			pack.updatedAt = new Date().toISOString();
			pack.updatedBy = adminUsername;
			return pack;
		});
	}

	async deletePack(packId: string) {
		return this.mutate((state) => {
			const pack = state.packs[packId];
			if (!pack) {
				throw new UraniumError('Pack not found', 404, 'pack_not_found');
			}
			pack.published = false;
			pack.availability = 'archived';
			pack.updatedAt = new Date().toISOString();
			return {archived: true, pack_id: packId};
		});
	}

	async createDecoration(input: Record<string, unknown>) {
		const packId = typeof (input.packId ?? input.pack_id) === 'string' ? String(input.packId ?? input.pack_id) : '';
		const name = typeof input.name === 'string' ? input.name.trim().slice(0, 80) : '';
		if (!packId || !name) {
			throw new UraniumError('pack_id and decoration name are required', 400, 'invalid_decoration');
		}
		const allowedRarity = new Set<DecorationRarity>(['common', 'rare', 'epic', 'legendary', 'mythic', 'limited']);
		const allowedAnim = new Set<SyncDecorationItem['animationType']>([
			'none',
			'pulse',
			'glow',
			'shimmer',
			'glitch',
			'rainbow',
			'float',
		]);
		return this.mutate((state) => {
			const pack = state.packs[packId];
			if (!pack) {
				throw new UraniumError('Target pack not found', 404, 'pack_not_found');
			}
			const now = new Date().toISOString();
			const id = `deco_${crypto.randomBytes(6).toString('hex')}`;
			const item: SyncDecorationItem = {
				id,
				packId,
				name,
				description: typeof input.description === 'string' ? input.description.trim().slice(0, 300) : '',
				category: sanitizeSlug(input.category, pack.category),
				rarity: allowedRarity.has(input.rarity as DecorationRarity)
					? (input.rarity as DecorationRarity)
					: pack.rarity,
				assetUrl: sanitizeSafeUrl(input.assetUrl ?? input.asset_url),
				previewUrl: sanitizeSafeUrl(input.previewUrl ?? input.preview_url),
				animationType: allowedAnim.has((input.animationType ?? input.animation_type) as SyncDecorationItem['animationType'])
					? ((input.animationType ?? input.animation_type) as SyncDecorationItem['animationType'])
					: 'none',
				cssEffect:
					typeof (input.cssEffect ?? input.css_effect) === 'string'
						? String(input.cssEffect ?? input.css_effect).trim().slice(0, 200) || null
						: null,
				createdAt: now,
				updatedAt: now,
			};
			state.decorations[id] = item;
			if (!pack.decorationIds.includes(id)) {
				pack.decorationIds.push(id);
			}
			pack.updatedAt = now;
			return item;
		});
	}

	async removeDecorationFromPack(decorationId: string) {
		return this.mutate((state) => {
			const item = state.decorations[decorationId];
			if (!item) {
				throw new UraniumError('Decoration not found', 404, 'decoration_not_found');
			}
			const pack = state.packs[item.packId];
			if (pack) {
				pack.decorationIds = pack.decorationIds.filter((id) => id !== decorationId);
				pack.updatedAt = new Date().toISOString();
			}
			return {removed: true, decoration_id: decorationId};
		});
	}

	async adminAdjustBalance(userId: string, deltaAmount: number, reason: string, adminUsername: string) {
		const cleanUserId = userId.trim();
		const delta = Math.trunc(Number(deltaAmount));
		const cleanReason = reason.trim().slice(0, 200);
		if (!/^\d+$/.test(cleanUserId)) {
			throw new UraniumError('Valid numeric user_id is required', 400, 'invalid_user_id');
		}
		if (!Number.isFinite(delta) || delta === 0 || Math.abs(delta) > 10_000_000) {
			throw new UraniumError('Adjustment amount must be a non-zero integer within ±10,000,000', 400, 'invalid_amount');
		}
		if (!cleanReason) {
			throw new UraniumError('Reason is required for audited adjustments', 400, 'invalid_reason');
		}
		return this.mutate((state) => {
			const wallet = getOrInitWallet(state, cleanUserId);
			const nextBalance = wallet.balance + delta;
			if (nextBalance < 0) {
				throw new UraniumError('Adjustment would cause a negative balance', 400, 'negative_balance');
			}
			wallet.balance = nextBalance;
			if (delta > 0) wallet.totalEarned += delta;
			else wallet.totalSpent += Math.abs(delta);
			wallet.updatedAt = new Date().toISOString();
			const tx: SyncUraniumTransaction = {
				id: `utx_${crypto.randomBytes(8).toString('hex')}`,
				userId: cleanUserId,
				type: 'admin_adjust',
				amount: delta,
				balanceAfter: wallet.balance,
				reason: `${cleanReason} (by ${adminUsername})`,
				refId: null,
				idempotencyKey: null,
				createdAt: new Date().toISOString(),
				meta: {admin: adminUsername},
			};
			appendTransaction(state, tx);
			return {balance: wallet.balance, transaction: tx};
		});
	}
}
