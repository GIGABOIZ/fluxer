// SPDX-License-Identifier: AGPL-3.0-or-later

import SessionManager from '@app/features/platform/state/AuthSession';
import {detectSyncPlatform, type ClientAdLaunchSession, type SyncPlatformId} from '@app/features/rewards/adapters/RewardedAdAdapters';
import {useEffect, useState} from 'react';

export type UraniumTransactionType =
	| 'ad_reward'
	| 'decoration_purchase'
	| 'admin_grant'
	| 'admin_revoke'
	| 'refund'
	| 'promo_reward';

export interface UraniumTransaction {
	id: string;
	userId: string;
	type: UraniumTransactionType;
	amount: number;
	balanceAfter: number;
	description: string;
	referenceId: string | null;
	platform: SyncPlatformId | null;
	createdAt: string;
}

export interface AdAvailability {
	platform: SyncPlatformId;
	available: boolean;
	reason: string | null;
	provider_id: string | null;
	provider_name: string | null;
	reward_amount: number;
	daily_limit: number;
	daily_claimed: number;
	daily_remaining: number;
	launch_config: Record<string, string | null> | null;
	message: string | null;
}

export interface EquippedDecorationEntry {
	id: string;
	name: string;
	css_key: string;
	accent_color: string;
	secondary_color: string;
	animated: boolean;
}

export interface EquippedDecorationsPublic {
	frame: EquippedDecorationEntry | null;
	effect: EquippedDecorationEntry | null;
	name: EquippedDecorationEntry | null;
	background: EquippedDecorationEntry | null;
}

export interface EquippedDecorationIds {
	frame: string | null;
	effect: string | null;
	name: string | null;
	background: string | null;
}

export type DecorationSlot = 'frame' | 'effect' | 'name' | 'background';

export interface WalletSnapshot {
	user_id: string;
	balance: number;
	lifetime_earned: number;
	lifetime_spent: number;
	daily_claimed: number;
	daily_limit: number;
	daily_remaining: number;
	reward_per_ad: number;
	owned_count: number;
	equipped: EquippedDecorationIds;
	ad_availability: AdAvailability;
	recent_transactions: Array<UraniumTransaction>;
}

export interface ShopDecorationItem {
	id: string;
	name: string;
	description: string;
	category:
		| 'profile_frame'
		| 'animated_frame'
		| 'profile_effect'
		| 'profile_background'
		| 'name_decoration'
		| 'exclusive';
	category_label: string;
	slot: DecorationSlot;
	price_uranium: number;
	css_key: string;
	accent_color: string;
	secondary_color: string;
	animated: boolean;
	rarity: 'common' | 'rare' | 'epic' | 'exclusive';
	available: boolean;
	locked: boolean;
	owned: boolean;
	purchased_at: string | null;
	equipped: boolean;
}

export interface ShopCatalogResponse {
	balance: number;
	equipped: EquippedDecorationIds;
	categories: Record<string, string>;
	items: Array<ShopDecorationItem>;
}

export interface AdSessionHistoryItem {
	sessionId: string;
	providerId: string;
	platform: SyncPlatformId;
	rewardAmount: number;
	status: 'pending' | 'completed' | 'expired' | 'rejected';
	createdAt: string;
	completedAt: string | null;
}

type ApiResult<T> =
	| {ok: true; status: number; data: T}
	| {ok: false; status: number; code: string; message: string};

function getAuthHeaders(includeAuth = true): Record<string, string> {
	const headers: Record<string, string> = {
		'Content-Type': 'application/json',
		Accept: 'application/json',
	};
	if (includeAuth && SessionManager.token) {
		headers.Authorization = SessionManager.token;
	}
	return headers;
}

async function apiRequest<T>(
	path: string,
	options: RequestInit & {auth?: boolean; timeoutMs?: number} = {},
): Promise<ApiResult<T>> {
	const {auth = true, timeoutMs = 12_000, ...init} = options;
	const controller = new AbortController();
	const timer = window.setTimeout(() => controller.abort(), timeoutMs);
	try {
		const res = await fetch(path, {
			...init,
			signal: init.signal ?? controller.signal,
			headers: {
				...getAuthHeaders(auth),
				...((init.headers as Record<string, string> | undefined) ?? {}),
			},
		});
		let body: unknown = null;
		try {
			body = await res.json();
		} catch {
			body = null;
		}
		if (res.ok) {
			return {ok: true, status: res.status, data: body as T};
		}
		const errObj = body && typeof body === 'object' ? (body as Record<string, unknown>) : {};
		return {
			ok: false,
			status: res.status,
			code: typeof errObj.code === 'string' ? errObj.code : `HTTP_${res.status}`,
			message:
				typeof errObj.message === 'string'
					? errObj.message
					: `Request failed (${res.status}). Please try again.`,
		};
	} catch (err) {
		const isAbort = err instanceof DOMException && err.name === 'AbortError';
		return {
			ok: false,
			status: 0,
			code: isAbort ? 'REQUEST_TIMEOUT' : 'NETWORK_ERROR',
			message: isAbort
				? 'Request timed out. Please retry.'
				: 'Network error while contacting SYNC Rewards. Please try again.',
		};
	} finally {
		window.clearTimeout(timer);
	}
}

export function fetchWalletSnapshot(platform: SyncPlatformId = detectSyncPlatform()) {
	return apiRequest<WalletSnapshot>(`/api/v1/sync/rewards/wallet?platform=${encodeURIComponent(platform)}`);
}

export function fetchTransactions(type = 'all', limit = 60) {
	return apiRequest<{transactions: Array<UraniumTransaction>}>(
		`/api/v1/sync/rewards/transactions?type=${encodeURIComponent(type)}&limit=${limit}`,
	);
}

export function fetchAdHistory(limit = 30) {
	return apiRequest<{sessions: Array<AdSessionHistoryItem>}>(`/api/v1/sync/rewards/ads/history?limit=${limit}`);
}

export function startAdSession(platform: SyncPlatformId = detectSyncPlatform(), idempotencyKey?: string) {
	return apiRequest<{ok: boolean; session: ClientAdLaunchSession}>('/api/v1/sync/rewards/ads/sessions', {
		method: 'POST',
		body: JSON.stringify({
			platform,
			idempotency_key: idempotencyKey,
		}),
	});
}

export function fetchShopCatalog() {
	return apiRequest<ShopCatalogResponse>('/api/v1/sync/rewards/shop');
}

export function purchaseShopDecoration(
	decorationId: string,
	platform: SyncPlatformId = detectSyncPlatform(),
	idempotencyKey?: string,
) {
	return apiRequest<{ok: boolean; duplicate: boolean; balance: number; transaction: UraniumTransaction | null}>(
		'/api/v1/sync/rewards/shop/purchase',
		{
			method: 'POST',
			body: JSON.stringify({
				decoration_id: decorationId,
				platform,
				idempotency_key: idempotencyKey ?? `${decorationId}:${Date.now()}`,
			}),
		},
	);
}

export function equipShopDecoration(slot: DecorationSlot, decorationId: string | null) {
	return apiRequest<{ok: boolean; equipped: EquippedDecorationIds}>(
		'/api/v1/sync/rewards/shop/equip',
		{
			method: 'POST',
			body: JSON.stringify({slot, decoration_id: decorationId}),
		},
	);
}

export function applyShopDecorations(loadout: Partial<EquippedDecorationIds>) {
	return apiRequest<{ok: boolean; equipped: EquippedDecorationIds}>(
		'/api/v1/sync/rewards/shop/apply',
		{
			method: 'POST',
			body: JSON.stringify(loadout),
		},
	);
}

// ===== Lightweight public cache for rendering equipped cosmetics on user profiles =====

const equippedCache = new Map<string, {value: EquippedDecorationsPublic; fetchedAt: number}>();
const equippedInFlight = new Map<string, Promise<EquippedDecorationsPublic | null>>();
const listeners = new Set<() => void>();
const CACHE_TTL_MS = 60_000;
const EMPTY_EQUIPPED: EquippedDecorationsPublic = {frame: null, effect: null, name: null, background: null};

let syncChannel: BroadcastChannel | null = null;
function getSyncChannel(): BroadcastChannel | null {
	if (typeof window === 'undefined' || typeof BroadcastChannel === 'undefined') return null;
	if (!syncChannel) {
		try {
			syncChannel = new BroadcastChannel('sync-decorations');
			syncChannel.onmessage = (ev) => {
				const data = ev.data as {type?: string; userId?: string; value?: EquippedDecorationsPublic} | null;
				if (!data?.userId) return;
				if (data.type === 'set' && data.value) {
					equippedCache.set(data.userId, {value: data.value, fetchedAt: Date.now()});
				} else {
					equippedCache.delete(data.userId);
					void loadEquippedDecorations(data.userId, true);
				}
				for (const cb of listeners) cb();
			};
		} catch {
			return null;
		}
	}
	return syncChannel;
}

export function setEquippedCacheEntry(userId: string, value: EquippedDecorationsPublic): void {
	if (!userId || userId === '0') return;
	equippedCache.set(userId, {value, fetchedAt: Date.now()});
	for (const cb of listeners) cb();
	getSyncChannel()?.postMessage({type: 'set', userId, value});
}

export function invalidateEquippedCache(userId: string): void {
	equippedCache.delete(userId);
	void loadEquippedDecorations(userId, true);
	for (const cb of listeners) cb();
	getSyncChannel()?.postMessage({type: 'invalidate', userId});
}

const batchQueue = new Set<string>();
let batchTimer: number | null = null;

function flushEquippedBatch(): void {
	batchTimer = null;
	if (batchQueue.size === 0) return;
	const ids = Array.from(batchQueue).slice(0, 100);
	for (const id of ids) batchQueue.delete(id);
	if (batchQueue.size > 0 && typeof window !== 'undefined') {
		batchTimer = window.setTimeout(flushEquippedBatch, 30);
	}
	void (async () => {
		const res = await apiRequest<{equipped: Record<string, EquippedDecorationsPublic>}>(
			`/api/v1/sync/rewards/equipped?user_ids=${encodeURIComponent(ids.join(','))}`,
			{auth: false},
		);
		const now = Date.now();
		if (!res.ok) {
			for (const id of ids) equippedInFlight.delete(id);
			return;
		}
		for (const id of ids) {
			const raw = res.data.equipped[id];
			const val: EquippedDecorationsPublic = raw
				? {
						frame: raw.frame ?? null,
						effect: raw.effect ?? null,
						name: raw.name ?? null,
						background: raw.background ?? null,
					}
				: EMPTY_EQUIPPED;
			equippedCache.set(id, {value: val, fetchedAt: now});
			equippedInFlight.delete(id);
		}
		for (const cb of listeners) cb();
	})();
}

export async function loadEquippedDecorations(
	userId: string,
	force = false,
): Promise<EquippedDecorationsPublic | null> {
	if (!userId || userId === '0') return null;
	const cached = equippedCache.get(userId);
	if (!force && cached && Date.now() - cached.fetchedAt < CACHE_TTL_MS) {
		return cached.value;
	}
	if (!force && equippedInFlight.has(userId)) {
		return equippedInFlight.get(userId) ?? null;
	}
	if (typeof window === 'undefined') return null;
	// Mark in-flight and enqueue into 25ms micro-batch so 40 avatars fire 1 HTTP request
	batchQueue.add(userId);
	const marker = Promise.resolve(null as EquippedDecorationsPublic | null);
	equippedInFlight.set(userId, marker);
	if (batchTimer === null) {
		batchTimer = window.setTimeout(flushEquippedBatch, 25);
	}
	return marker;
}

export function useEquippedDecorations(userId: string | null | undefined): EquippedDecorationsPublic | null {
	const [tick, setTick] = useState(0);
	useEffect(() => {
		if (!userId || userId === '0') return;
		getSyncChannel();
		const onChange = () => setTick((n) => n + 1);
		listeners.add(onChange);
		void loadEquippedDecorations(userId);
		return () => {
			listeners.delete(onChange);
		};
	}, [userId]);
	if (!userId || userId === '0') return null;
	void tick;
	return equippedCache.get(userId)?.value ?? null;
}
