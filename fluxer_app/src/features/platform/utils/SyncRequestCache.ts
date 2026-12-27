// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * Lightweight in-memory TTL + in-flight request deduplication cache for read-only
 * SYNC metadata endpoints (account likes, public connections, etc.).
 * Never caches auth tokens, passwords, or private mutations.
 */
interface CacheEntry<T> {
	value: T;
	expiresAt: number;
}

const valueCache = new Map<string, CacheEntry<unknown>>();
const inflightRequests = new Map<string, Promise<unknown>>();
const MAX_ENTRIES = 500;

function pruneIfNeeded(): void {
	if (valueCache.size <= MAX_ENTRIES) return;
	const now = Date.now();
	for (const [k, entry] of valueCache) {
		if (entry.expiresAt <= now) {
			valueCache.delete(k);
		}
	}
	while (valueCache.size > MAX_ENTRIES) {
		const oldest = valueCache.keys().next();
		if (oldest.done) break;
		valueCache.delete(oldest.value);
	}
}

export function getCachedValue<T>(key: string): T | null {
	const entry = valueCache.get(key);
	if (!entry) return null;
	if (Date.now() > entry.expiresAt) {
		valueCache.delete(key);
		return null;
	}
	return entry.value as T;
}

export function setCachedValue<T>(key: string, value: T, ttlMs: number): void {
	valueCache.set(key, {value, expiresAt: Date.now() + ttlMs});
	pruneIfNeeded();
}

export function invalidateCachedPrefix(prefix?: string): void {
	if (!prefix) {
		valueCache.clear();
		return;
	}
	for (const key of valueCache.keys()) {
		if (key.startsWith(prefix)) {
			valueCache.delete(key);
		}
	}
}

export async function fetchWithRequestCache<T>(
	key: string,
	ttlMs: number,
	loader: () => Promise<T>,
	shouldCache: (value: T) => boolean = () => true,
): Promise<T> {
	const cached = getCachedValue<T>(key);
	if (cached !== null) return cached;

	const inflight = inflightRequests.get(key);
	if (inflight) return inflight as Promise<T>;

	const promise = loader()
		.then((value) => {
			if (shouldCache(value)) {
				setCachedValue(key, value, ttlMs);
			}
			return value;
		})
		.finally(() => {
			inflightRequests.delete(key);
		});

	inflightRequests.set(key, promise);
	return promise;
}
