// SPDX-License-Identifier: AGPL-3.0-or-later

const LOCAL_DEV_SECRET_SEED = 'sync-local-dev-deterministic-seed';
const LOCAL_DEV_INTEGRATIONS_KEY = 'sync-local-dev-integrations-key';

export function isStrictSecretEnvironment(env: NodeJS.ProcessEnv = process.env): boolean {
	return Boolean(env.VERCEL?.trim()) || env.NODE_ENV === 'production' || env.FLUXER_ENV === 'production';
}

/**
 * Resolves the root signing seed for SYNC-derived HMAC secrets.
 * Fails closed in production and Vercel environments (never falls back to
 * DB URLs, storage tokens, project IDs, or hardcoded dev seeds).
 */
export function resolveSyncSecretSeed(env: NodeJS.ProcessEnv = process.env): string {
	const explicit = env.SYNC_SECRET_SEED?.trim();
	if (explicit) {
		return explicit;
	}
	if (isStrictSecretEnvironment(env)) {
		throw new Error(
			'MISSING_SYNC_SECRET_SEED: SYNC_SECRET_SEED must be explicitly set in production and Vercel environments.',
		);
	}
	return LOCAL_DEV_SECRET_SEED;
}

/**
 * Resolves the AES-256-GCM seed for third-party OAuth integration tokens.
 * Preserves precedence: SYNC_INTEGRATIONS_ENCRYPTION_KEY (Production) ->
 * SYNC_SECRET_SEED (Preview compatibility) -> FLUXER_CONNECTION_INITIATION_SECRET.
 * Fails closed in production and Vercel environments when none are set.
 */
export function resolveIntegrationsEncryptionSeed(env: NodeJS.ProcessEnv = process.env): string {
	const explicit =
		env.SYNC_INTEGRATIONS_ENCRYPTION_KEY?.trim() ||
		env.SYNC_SECRET_SEED?.trim() ||
		env.FLUXER_CONNECTION_INITIATION_SECRET?.trim();
	if (explicit) {
		return explicit;
	}
	if (isStrictSecretEnvironment(env)) {
		throw new Error(
			'MISSING_INTEGRATIONS_ENCRYPTION_KEY: Set SYNC_INTEGRATIONS_ENCRYPTION_KEY (or SYNC_SECRET_SEED) in production and Vercel environments.',
		);
	}
	return LOCAL_DEV_INTEGRATIONS_KEY;
}
