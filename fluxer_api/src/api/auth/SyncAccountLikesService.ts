// SPDX-License-Identifier: AGPL-3.0-or-later

import {
	FirebaseCasConflictError,
	getFirebaseTable,
	isFirebaseConfigured,
	putFirebaseTable,
} from '@app/api/database/FirebaseClient';
import {Logger} from '@app/api/Logger';

export interface AccountLikeEdge {
	likerId: string;
	targetId: string;
	createdAt: string;
}

interface AccountLikesTableDoc {
	version: 1;
	edges: Record<string, AccountLikeEdge>;
	/** Optional owner/admin display bonus stored as a single integer per user (zero fake rows). */
	adminBonusByUser?: Record<string, number>;
}

export interface AccountLikesStoreAdapter {
	read(): Promise<{doc: AccountLikesTableDoc; etag: string | null}>;
	write(doc: AccountLikesTableDoc, etag: string | null): Promise<{etag: string | null}>;
}

const TABLE_NAME = 'sync_account_likes';
const MAX_CAS_RETRIES = 8;
const SNOWFLAKE_RE = /^\d{1,22}$/;
const RATE_WINDOW_MS = 60_000;
const MAX_LIKES_PER_WINDOW = 30;

function emptyDoc(): AccountLikesTableDoc {
	return {version: 1, edges: {}, adminBonusByUser: {}};
}

function parseDoc(rawJson: string | null): AccountLikesTableDoc {
	if (!rawJson) return emptyDoc();
	try {
		const parsed = JSON.parse(rawJson) as Partial<AccountLikesTableDoc>;
		if (parsed && typeof parsed === 'object' && parsed.edges && typeof parsed.edges === 'object') {
			return {
				version: 1,
				edges: parsed.edges,
				adminBonusByUser:
					parsed.adminBonusByUser && typeof parsed.adminBonusByUser === 'object' ? parsed.adminBonusByUser : {},
			};
		}
	} catch (error) {
		Logger.warn({error}, '[SYNC Likes] Failed to parse sync_account_likes payload; starting fresh');
	}
	return emptyDoc();
}

const inMemoryFallback = {
	doc: emptyDoc(),
	etag: 'mem-0',
};

const firebaseAdapter: AccountLikesStoreAdapter = {
	async read() {
		if (!isFirebaseConfigured()) {
			return {doc: structuredClone(inMemoryFallback.doc), etag: inMemoryFallback.etag};
		}
		const res = await getFirebaseTable(TABLE_NAME);
		return {doc: parseDoc(res.rawJson), etag: res.etag};
	},
	async write(doc, etag) {
		if (!isFirebaseConfigured()) {
			if (etag !== null && etag !== inMemoryFallback.etag) {
				throw new FirebaseCasConflictError('In-memory CAS conflict');
			}
			inMemoryFallback.doc = structuredClone(doc);
			inMemoryFallback.etag = `mem-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
			return {etag: inMemoryFallback.etag};
		}
		return putFirebaseTable(TABLE_NAME, JSON.stringify(doc), etag);
	},
};

// Serializes mutations within one runtime instance so parallel requests cannot race ahead of CAS
let localMutex: Promise<void> = Promise.resolve();
function withLocalMutex<T>(fn: () => Promise<T>): Promise<T> {
	const next = localMutex.then(fn, fn);
	localMutex = next.then(
		() => undefined,
		() => undefined,
	);
	return next;
}

const rateBuckets = new Map<string, {count: number; resetAt: number}>();

function checkLikeRateLimit(likerId: string, now = Date.now()): {allowed: boolean; retryAfterMs: number} {
	const cur = rateBuckets.get(likerId);
	if (!cur || now >= cur.resetAt) {
		rateBuckets.set(likerId, {count: 1, resetAt: now + RATE_WINDOW_MS});
		if (rateBuckets.size > 5000) {
			for (const [k, v] of rateBuckets) {
				if (now >= v.resetAt) rateBuckets.delete(k);
			}
		}
		return {allowed: true, retryAfterMs: 0};
	}
	if (cur.count >= MAX_LIKES_PER_WINDOW) {
		return {allowed: false, retryAfterMs: cur.resetAt - now};
	}
	cur.count += 1;
	return {allowed: true, retryAfterMs: 0};
}

export function resetAccountLikesTestState(): void {
	inMemoryFallback.doc = emptyDoc();
	inMemoryFallback.etag = 'mem-0';
	rateBuckets.clear();
}

export function isValidSnowflakeId(value: string): boolean {
	return SNOWFLAKE_RE.test(value);
}

function edgeKey(likerId: string, targetId: string): string {
	return `${likerId}:${targetId}`;
}

function countRealLikesForTarget(doc: AccountLikesTableDoc, targetId: string): number {
	let count = 0;
	for (const edge of Object.values(doc.edges)) {
		if (edge && edge.targetId === targetId) {
			count += 1;
		}
	}
	return count;
}

function getBonusForTarget(doc: AccountLikesTableDoc, targetId: string): number {
	const raw = doc.adminBonusByUser?.[targetId];
	if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) return 0;
	return Math.floor(raw);
}

function countLikesForTarget(doc: AccountLikesTableDoc, targetId: string): number {
	return countRealLikesForTarget(doc, targetId) + getBonusForTarget(doc, targetId);
}

export async function setAdminLikeBonus(
	targetUserId: string,
	bonus: number,
	options?: {onlyIfUnset?: boolean; adapter?: AccountLikesStoreAdapter},
): Promise<{user_id: string; real_count: number; admin_bonus: number; count: number}> {
	const adapter = options?.adapter ?? firebaseAdapter;
	const normalizedBonus = Number.isFinite(bonus) ? Math.max(0, Math.floor(bonus)) : 0;
	return withLocalMutex(async () => {
		for (let attempt = 0; attempt < MAX_CAS_RETRIES; attempt += 1) {
			const {doc, etag} = await adapter.read();
			const map = {...(doc.adminBonusByUser ?? {})};
			const realCount = countRealLikesForTarget(doc, targetUserId);
			if (options?.onlyIfUnset && Object.prototype.hasOwnProperty.call(map, targetUserId)) {
				const existingBonus = getBonusForTarget(doc, targetUserId);
				return {
					user_id: targetUserId,
					real_count: realCount,
					admin_bonus: existingBonus,
					count: realCount + existingBonus,
				};
			}
			map[targetUserId] = normalizedBonus;
			const nextDoc: AccountLikesTableDoc = {
				version: 1,
				edges: doc.edges,
				adminBonusByUser: map,
			};
			try {
				await adapter.write(nextDoc, etag);
				return {
					user_id: targetUserId,
					real_count: realCount,
					admin_bonus: normalizedBonus,
					count: realCount + normalizedBonus,
				};
			} catch (error) {
				if (error instanceof FirebaseCasConflictError && attempt < MAX_CAS_RETRIES - 1) {
					continue;
				}
				throw error;
			}
		}
		throw new FirebaseCasConflictError('Exceeded CAS retries updating admin like bonus');
	});
}

export interface GetAccountLikesResult {
	user_id: string;
	count: number;
	liked_by_me: boolean;
}

export type AddAccountLikeResult =
	| {ok: true; status: 201; data: GetAccountLikesResult}
	| {ok: false; status: 400 | 404 | 409 | 429 | 500; code: string; message: string; data?: GetAccountLikesResult; retryAfterSec?: number};

export async function getAccountLikesSummary(
	targetUserId: string,
	viewerUserId: string | null,
	adapter: AccountLikesStoreAdapter = firebaseAdapter,
): Promise<GetAccountLikesResult> {
	if (!isValidSnowflakeId(targetUserId)) {
		return {user_id: targetUserId, count: 0, liked_by_me: false};
	}
	const {doc} = await adapter.read();
	const count = countLikesForTarget(doc, targetUserId);
	const likedByMe = Boolean(viewerUserId && doc.edges[edgeKey(viewerUserId, targetUserId)]);
	return {
		user_id: targetUserId,
		count,
		liked_by_me: likedByMe,
	};
}

export async function addPermanentAccountLike(params: {
	likerUserId: string;
	targetUserId: string;
	verifyTargetExists: (targetUserId: string) => Promise<boolean>;
	adapter?: AccountLikesStoreAdapter;
	bypassRateLimit?: boolean;
}): Promise<AddAccountLikeResult> {
	const {likerUserId, targetUserId, verifyTargetExists, adapter = firebaseAdapter, bypassRateLimit = false} = params;
	if (!isValidSnowflakeId(likerUserId) || !isValidSnowflakeId(targetUserId)) {
		return {ok: false, status: 400, code: 'INVALID_USER_ID', message: 'Invalid user ID.'};
	}
	if (likerUserId === targetUserId) {
		return {ok: false, status: 400, code: 'CANNOT_LIKE_SELF', message: 'You cannot like your own account.'};
	}
	if (!bypassRateLimit) {
		const rl = checkLikeRateLimit(likerUserId);
		if (!rl.allowed) {
			return {
				ok: false,
				status: 429,
				code: 'RATE_LIMITED',
				message: 'Too many likes sent recently. Please try again shortly.',
				retryAfterSec: Math.max(1, Math.ceil(rl.retryAfterMs / 1000)),
			};
		}
	}
	const exists = await verifyTargetExists(targetUserId);
	if (!exists) {
		return {ok: false, status: 404, code: 'UNKNOWN_USER', message: 'That account could not be found.'};
	}

	const key = edgeKey(likerUserId, targetUserId);
	return withLocalMutex(async () => {
		for (let attempt = 0; attempt < MAX_CAS_RETRIES; attempt += 1) {
			const {doc, etag} = await adapter.read();
			const existingCount = countLikesForTarget(doc, targetUserId);
			if (doc.edges[key]) {
				return {
					ok: false,
					status: 409,
					code: 'ALREADY_LIKED',
					message: 'You have already liked this account.',
					data: {user_id: targetUserId, count: existingCount, liked_by_me: true},
				};
			}
			const nextDoc: AccountLikesTableDoc = {
				version: 1,
				edges: {
					...doc.edges,
					[key]: {
						likerId: likerUserId,
						targetId: targetUserId,
						createdAt: new Date().toISOString(),
					},
				},
				adminBonusByUser: doc.adminBonusByUser ?? {},
			};
			try {
				await adapter.write(nextDoc, etag);
				return {
					ok: true,
					status: 201,
					data: {
						user_id: targetUserId,
						count: existingCount + 1,
						liked_by_me: true,
					},
				};
			} catch (error) {
				if (error instanceof FirebaseCasConflictError && attempt < MAX_CAS_RETRIES - 1) {
					continue;
				}
				Logger.error({error, targetUserId}, '[SYNC Likes] Failed to persist permanent account like');
				return {
					ok: false,
					status: 500,
					code: 'LIKE_PERSIST_FAILED',
					message: 'Could not save your like right now. Please try again.',
				};
			}
		}
		return {
			ok: false,
			status: 409,
			code: 'LIKE_CONFLICT',
			message: 'Could not record your like due to concurrent updates. Please try again.',
		};
	});
}
