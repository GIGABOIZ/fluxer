// SPDX-License-Identifier: AGPL-3.0-or-later

import crypto from 'node:crypto';

export type SyncPlatformId = 'web' | 'windows_exe' | 'windows_appx' | 'android_apk' | 'linux_tar_gz';

export const ALL_SYNC_PLATFORMS: ReadonlyArray<SyncPlatformId> = [
	'web',
	'windows_exe',
	'windows_appx',
	'android_apk',
	'linux_tar_gz',
];

export const SYNC_PLATFORM_LABELS: Record<SyncPlatformId, string> = {
	web: 'Web App',
	windows_exe: 'Windows (.exe)',
	windows_appx: 'Windows (.appx)',
	android_apk: 'Android (.apk)',
	linux_tar_gz: 'Linux (.tar.gz)',
};

export function normalizeSyncPlatform(raw: string | null | undefined): SyncPlatformId {
	const v = (raw ?? '').trim().toLowerCase();
	if (v === 'windows_exe' || v === 'win32_exe' || v === 'exe') return 'windows_exe';
	if (v === 'windows_appx' || v === 'appx' || v === 'msix') return 'windows_appx';
	if (v === 'android_apk' || v === 'android' || v === 'apk') return 'android_apk';
	if (v === 'linux_tar_gz' || v === 'linux' || v === 'tar_gz') return 'linux_tar_gz';
	return 'web';
}

export interface RewardedAdCallbackPayload {
	sessionId: string;
	userId: string;
	providerTransactionId: string;
	timestamp: string;
	signature: string;
	rawPayload?: string;
	/** Optional Google AdMob SSV fields (GET query verification). */
	keyId?: string;
	signedMessage?: string;
}

export interface RewardedAdProviderAdapter {
	readonly id: string;
	readonly displayName: string;
	readonly supportedPlatforms: ReadonlyArray<SyncPlatformId>;
	/** True only when required backend credentials and publisher config are genuinely present. */
	isConfigured(): boolean;
	/** Public non-secret metadata sent to the client to launch the approved provider SDK. */
	getClientLaunchConfig(platform: SyncPlatformId): Record<string, string | null>;
	/** Cryptographically verifies a server-to-server callback notification. */
	verifyCallback(
		payload: RewardedAdCallbackPayload,
	): {valid: boolean; reason?: string} | Promise<{valid: boolean; reason?: string}>;
}

function readCsvPlatforms(envVal: string | undefined, fallback: ReadonlyArray<SyncPlatformId>): Array<SyncPlatformId> {
	if (!envVal || !envVal.trim()) return [...fallback];
	const valid = new Set<SyncPlatformId>();
	for (const part of envVal.split(',')) {
		const norm = part.trim().toLowerCase();
		if (ALL_SYNC_PLATFORMS.includes(norm as SyncPlatformId)) {
			valid.add(norm as SyncPlatformId);
		}
	}
	return valid.size > 0 ? Array.from(valid) : [...fallback];
}

export function computeHmacSignature(
	secret: string,
	fields: {sessionId: string; userId: string; providerTransactionId: string; timestamp: string},
): string {
	const canonical = `${fields.sessionId}.${fields.userId}.${fields.providerTransactionId}.${fields.timestamp}`;
	return crypto.createHmac('sha256', secret).update(canonical).digest('hex');
}

export function verifyHmacSignature(
	secret: string,
	payload: RewardedAdCallbackPayload,
	maxAgeSeconds = 600,
): {valid: boolean; reason?: string} {
	if (!secret) return {valid: false, reason: 'PROVIDER_SECRET_MISSING'};
	if (!payload.signature || !/^[0-9a-f]{64}$/i.test(payload.signature.trim())) {
		return {valid: false, reason: 'INVALID_SIGNATURE_FORMAT'};
	}
	const tsMs = Number(payload.timestamp);
	const parsedMs = Number.isFinite(tsMs) && tsMs > 1_000_000_000 ? (tsMs < 10_000_000_000 ? tsMs * 1000 : tsMs) : Date.parse(payload.timestamp);
	if (!Number.isFinite(parsedMs)) {
		return {valid: false, reason: 'INVALID_TIMESTAMP'};
	}
	if (Math.abs(Date.now() - parsedMs) > maxAgeSeconds * 1000) {
		return {valid: false, reason: 'CALLBACK_TIMESTAMP_EXPIRED'};
	}
	const expectedHex = computeHmacSignature(secret, payload);
	const expected = Buffer.from(expectedHex, 'hex');
	const provided = Buffer.from(payload.signature.trim(), 'hex');
	if (expected.length !== provided.length || !crypto.timingSafeEqual(expected, provided)) {
		return {valid: false, reason: 'SIGNATURE_MISMATCH'};
	}
	return {valid: true};
}

class GoogleGamWebAdapter implements RewardedAdProviderAdapter {
	readonly id = 'google_gam_web';
	readonly displayName = 'Google Ad Manager (Web)';
	readonly supportedPlatforms: ReadonlyArray<SyncPlatformId> = ['web'];

	isConfigured(): boolean {
		return Boolean(process.env.SYNC_WEB_AD_UNIT_ID?.trim() && process.env.SYNC_WEB_AD_SIGNING_SECRET?.trim());
	}

	getClientLaunchConfig(): Record<string, string | null> {
		return {
			ad_unit_id: process.env.SYNC_WEB_AD_UNIT_ID?.trim() || null,
		};
	}

	verifyCallback(payload: RewardedAdCallbackPayload): {valid: boolean; reason?: string} {
		const secret = process.env.SYNC_WEB_AD_SIGNING_SECRET?.trim() ?? '';
		return verifyHmacSignature(secret, payload);
	}
}

const ADMOB_VERIFIER_KEYS_URL = 'https://www.gstatic.com/admob/reward/verifier-keys.json';
const ADMOB_KEY_CACHE_TTL_MS = 12 * 60 * 60 * 1000;
let cachedAdMobKeys: {keys: Record<string, string>; fetchedAt: number} | null = null;

async function fetchAdMobPublicKeyPem(keyId: string): Promise<string | null> {
	const now = Date.now();
	if (cachedAdMobKeys && now - cachedAdMobKeys.fetchedAt < ADMOB_KEY_CACHE_TTL_MS) {
		const hit = cachedAdMobKeys.keys[keyId];
		if (hit) return hit;
	}
	try {
		const res = await fetch(ADMOB_VERIFIER_KEYS_URL, {
			method: 'GET',
			signal: AbortSignal.timeout(8_000),
		});
		if (!res.ok) return cachedAdMobKeys?.keys[keyId] ?? null;
		const body = (await res.json()) as {keys?: Array<{keyId?: number | string; pem?: string}>};
		const map: Record<string, string> = {};
		for (const k of body.keys ?? []) {
			if (k.keyId != null && typeof k.pem === 'string') {
				map[String(k.keyId)] = k.pem;
			}
		}
		cachedAdMobKeys = {keys: map, fetchedAt: now};
		return map[keyId] ?? null;
	} catch {
		return cachedAdMobKeys?.keys[keyId] ?? null;
	}
}

export function extractAdMobSignedQueryMessage(rawSearch: string): string | null {
	const qs = rawSearch.startsWith('?') ? rawSearch.slice(1) : rawSearch;
	const sigIdx = qs.indexOf('&signature=');
	if (sigIdx > 0) return qs.slice(0, sigIdx);
	const altIdx = qs.indexOf('signature=');
	if (altIdx > 0 && qs[altIdx - 1] === '&') return qs.slice(0, altIdx - 1);
	return null;
}

export async function verifyAdMobSsvSignature(
	payload: RewardedAdCallbackPayload,
	keyLoader: (keyId: string) => Promise<string | null> = fetchAdMobPublicKeyPem,
): Promise<{valid: boolean; reason?: string}> {
	if (!payload.keyId || !payload.signedMessage || !payload.signature) {
		return {valid: false, reason: 'MISSING_ADMOB_SSV_FIELDS'};
	}
	const tsMs = Number(payload.timestamp);
	const parsedMs =
		Number.isFinite(tsMs) && tsMs > 1_000_000_000
			? tsMs < 10_000_000_000
				? tsMs * 1000
				: tsMs
			: Date.parse(payload.timestamp);
	if (!Number.isFinite(parsedMs) || Math.abs(Date.now() - parsedMs) > 15 * 60 * 1000) {
		return {valid: false, reason: 'CALLBACK_TIMESTAMP_EXPIRED'};
	}
	const pem = await keyLoader(payload.keyId.trim());
	if (!pem) {
		return {valid: false, reason: 'UNKNOWN_ADMOB_KEY_ID'};
	}
	try {
		const sigBytes = Buffer.from(payload.signature.trim().replace(/-/g, '+').replace(/_/g, '/'), 'base64');
		const ok = crypto.verify('sha256', Buffer.from(payload.signedMessage, 'utf8'), pem, sigBytes);
		return ok ? {valid: true} : {valid: false, reason: 'ADMOB_SIGNATURE_MISMATCH'};
	} catch {
		return {valid: false, reason: 'ADMOB_SIGNATURE_INVALID'};
	}
}

class GoogleAdMobSsvAdapter implements RewardedAdProviderAdapter {
	readonly id = 'google_admob_ssv';
	readonly displayName = 'Google AdMob Rewarded (Android SSV)';
	readonly supportedPlatforms: ReadonlyArray<SyncPlatformId> = ['android_apk'];

	isConfigured(): boolean {
		return Boolean(process.env.SYNC_ADMOB_APP_ID?.trim() && process.env.SYNC_ADMOB_REWARDED_UNIT_ID?.trim());
	}

	getClientLaunchConfig(): Record<string, string | null> {
		return {
			app_id: process.env.SYNC_ADMOB_APP_ID?.trim() || null,
			ad_unit_id: process.env.SYNC_ADMOB_REWARDED_UNIT_ID?.trim() || null,
		};
	}

	verifyCallback(
		payload: RewardedAdCallbackPayload,
	): {valid: boolean; reason?: string} | Promise<{valid: boolean; reason?: string}> {
		// Official Google AdMob SSV uses ECDSA P-256 public keys via GET query string.
		if (payload.keyId && payload.signedMessage) {
			return verifyAdMobSsvSignature(payload);
		}
		// Optional HMAC-SHA256 fallback only when SYNC_ADMOB_SSV_SECRET is explicitly configured.
		const secret = process.env.SYNC_ADMOB_SSV_SECRET?.trim() ?? '';
		if (!secret) {
			return {valid: false, reason: 'MISSING_ADMOB_SSV_FIELDS'};
		}
		return verifyHmacSignature(secret, payload);
	}
}

class UnityAdsS2sAdapter implements RewardedAdProviderAdapter {
	readonly id = 'unity_ads_s2s';
	readonly displayName = 'Unity Ads Rewarded (S2S)';
	readonly supportedPlatforms: ReadonlyArray<SyncPlatformId> = ['android_apk'];

	isConfigured(): boolean {
		return Boolean(
			process.env.SYNC_UNITY_ADS_GAME_ID?.trim() &&
				process.env.SYNC_UNITY_ADS_PLACEMENT_ID?.trim() &&
				process.env.SYNC_UNITY_ADS_S2S_SECRET?.trim(),
		);
	}

	getClientLaunchConfig(): Record<string, string | null> {
		return {
			game_id: process.env.SYNC_UNITY_ADS_GAME_ID?.trim() || null,
			placement_id: process.env.SYNC_UNITY_ADS_PLACEMENT_ID?.trim() || null,
		};
	}

	verifyCallback(payload: RewardedAdCallbackPayload): {valid: boolean; reason?: string} {
		const secret = process.env.SYNC_UNITY_ADS_S2S_SECRET?.trim() ?? '';
		return verifyHmacSignature(secret, payload);
	}
}

class CustomS2sAdapter implements RewardedAdProviderAdapter {
	readonly id = 'custom_s2s';
	get displayName(): string {
		return process.env.SYNC_REWARDED_AD_PROVIDER_NAME?.trim() || 'Custom Signed S2S Provider';
	}
	get supportedPlatforms(): ReadonlyArray<SyncPlatformId> {
		return readCsvPlatforms(process.env.SYNC_REWARDED_AD_PLATFORMS, ['web']);
	}

	isConfigured(): boolean {
		return Boolean(process.env.SYNC_REWARDED_AD_SIGNING_SECRET?.trim());
	}

	getClientLaunchConfig(platform: SyncPlatformId): Record<string, string | null> {
		return {
			platform,
			sdk_url: process.env.SYNC_REWARDED_AD_CLIENT_URL?.trim() || null,
			placement_id: process.env.SYNC_REWARDED_AD_PLACEMENT_ID?.trim() || null,
		};
	}

	verifyCallback(payload: RewardedAdCallbackPayload): {valid: boolean; reason?: string} {
		const secret = process.env.SYNC_REWARDED_AD_SIGNING_SECRET?.trim() ?? '';
		return verifyHmacSignature(secret, payload);
	}
}

const DEFAULT_ADAPTERS: ReadonlyArray<RewardedAdProviderAdapter> = [
	new GoogleGamWebAdapter(),
	new GoogleAdMobSsvAdapter(),
	new UnityAdsS2sAdapter(),
	new CustomS2sAdapter(),
];

export function listAdProviders(
	adapters: ReadonlyArray<RewardedAdProviderAdapter> = DEFAULT_ADAPTERS,
): Array<RewardedAdProviderAdapter> {
	return [...adapters];
}

export function getAdProviderById(
	providerId: string,
	adapters: ReadonlyArray<RewardedAdProviderAdapter> = DEFAULT_ADAPTERS,
): RewardedAdProviderAdapter | null {
	const key = providerId.trim().toLowerCase();
	return adapters.find((a) => a.id === key) ?? null;
}

export function resolveConfiguredProviderForPlatform(
	platform: SyncPlatformId,
	adapters: ReadonlyArray<RewardedAdProviderAdapter> = DEFAULT_ADAPTERS,
): RewardedAdProviderAdapter | null {
	for (const adapter of adapters) {
		if (adapter.supportedPlatforms.includes(platform) && adapter.isConfigured()) {
			return adapter;
		}
	}
	return null;
}

export function getProviderConfigSummary(
	adapters: ReadonlyArray<RewardedAdProviderAdapter> = DEFAULT_ADAPTERS,
): Array<{
	id: string;
	display_name: string;
	supported_platforms: ReadonlyArray<SyncPlatformId>;
	configured: boolean;
}> {
	return adapters.map((a) => ({
		id: a.id,
		display_name: a.displayName,
		supported_platforms: a.supportedPlatforms,
		configured: a.isConfigured(),
	}));
}
