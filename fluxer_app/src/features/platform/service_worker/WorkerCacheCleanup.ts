// SPDX-License-Identifier: AGPL-3.0-or-later

export const WORKER_CACHE_PREFIX = 'fluxer';
export const WORKER_NAVIGATION_CACHE_PREFIX = `${WORKER_CACHE_PREFIX}-navigation-`;
export const WORKER_IMMUTABLE_CACHE_PREFIX = `${WORKER_CACHE_PREFIX}-immutable-`;
export const WORKER_MEDIA_CACHE_PREFIX = `${WORKER_CACHE_PREFIX}-media-`;

export function shouldDeleteWorkerCache(cacheName: string, expectedCaches: ReadonlySet<string>): boolean {
	return cacheName.startsWith(`${WORKER_CACHE_PREFIX}-`) && !expectedCaches.has(cacheName);
}
