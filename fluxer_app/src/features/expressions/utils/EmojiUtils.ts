// SPDX-License-Identifier: AGPL-3.0-or-later

import RuntimeConfig from '@app/features/app/state/RuntimeConfig';
import {convertToCodePoints} from '@app/features/expressions/utils/EmojiCodepointUtils';
import {MODE} from '@app/features/platform/types/Env';

const GOOGLE_NOTO_EMOJI_BASE_URL = 'https://fonts.gstatic.com/s/e/notoemoji/latest';
const LOCAL_FALLBACK_EMOJI_VERSION = '2';
const EMOJI_URL_CACHE_LIMIT = 2048;

const NOTO_URL_CACHE = new Map<string, string>();
const FALLBACK_URL_CACHE = new Map<string, string>();

let normalizedEndpointSource = '';
let normalizedEndpoint = '';

function getStaticOrigin(): string | null {
	const endpoint = RuntimeConfig.getSnapshotOrNull()?.staticCdnEndpoint;
	if (endpoint == null) {
		if (typeof window !== 'undefined' && typeof window.location?.origin === 'string' && window.location.origin !== 'null') {
			return `${window.location.origin.replace(/\/+$/, '')}/static`;
		}
		return null;
	}
	if (endpoint !== normalizedEndpointSource) {
		normalizedEndpointSource = endpoint;
		normalizedEndpoint = endpoint.replace(/\/+$/, '');
	}
	return normalizedEndpoint;
}

function cacheSet(cache: Map<string, string>, key: string, value: string): void {
	if (cache.size >= EMOJI_URL_CACHE_LIMIT) {
		const oldest = cache.keys().next();
		if (!oldest.done) {
			cache.delete(oldest.value);
		}
	}
	cache.set(key, value);
}

export function toNotoCodePoints(codePoints: string): string {
	return codePoints
		.split('-')
		.filter(Boolean)
		.join('_')
		.toLowerCase();
}

export function getNotoEmojiURL(codePoints: string): string | null {
	if (MODE === 'test' || !codePoints) {
		return null;
	}
	const notoCodePoints = toNotoCodePoints(codePoints);
	if (!notoCodePoints) {
		return null;
	}
	const cached = NOTO_URL_CACHE.get(notoCodePoints);
	if (cached !== undefined) {
		return cached;
	}
	const url = `${GOOGLE_NOTO_EMOJI_BASE_URL}/${notoCodePoints}/emoji.svg`;
	cacheSet(NOTO_URL_CACHE, notoCodePoints, url);
	return url;
}

export function getLocalEmojiFallbackURL(codePoints: string): string | null {
	if (MODE === 'test' || !codePoints) {
		return null;
	}
	const origin = getStaticOrigin();
	if (origin == null) {
		return null;
	}
	const key = `${origin}:${codePoints}`;
	const cached = FALLBACK_URL_CACHE.get(key);
	if (cached !== undefined) {
		return cached;
	}
	const url = `${origin}/emoji/${codePoints}.svg?v=${LOCAL_FALLBACK_EMOJI_VERSION}`;
	cacheSet(FALLBACK_URL_CACHE, key, url);
	return url;
}

// Keep exported name for backwards compatibility with existing callers; returns authentic Google Noto Color Emoji SVG URLs.
export function getTwemojiURL(codePoints: string): string | null {
	return getNotoEmojiURL(codePoints);
}

export function getEmojiURL(unicode: string): string | null {
	return getNotoEmojiURL(convertToCodePoints(unicode));
}
