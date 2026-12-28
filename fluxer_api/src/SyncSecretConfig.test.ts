// SPDX-License-Identifier: AGPL-3.0-or-later

import fs from 'node:fs';
import path from 'node:path';
import {
	decryptIntegrationTokens,
	encryptIntegrationTokens,
} from '@app/api/connection/SyncIntegrationsService';
import {initializeSyncEnvironment} from '@app/SyncEnvSetup';
import {
	isStrictSecretEnvironment,
	resolveIntegrationsEncryptionSeed,
	resolveSyncSecretSeed,
} from '@app/SyncSecretConfig';
import {describe, expect, it} from 'vitest';

describe('PR-1: Strict Secrets & Fail-Closed Defaults', () => {
	describe('isStrictSecretEnvironment', () => {
		it('treats Vercel and production environments as strict', () => {
			expect(isStrictSecretEnvironment({VERCEL: '1'})).toBe(true);
			expect(isStrictSecretEnvironment({NODE_ENV: 'production'})).toBe(true);
			expect(isStrictSecretEnvironment({FLUXER_ENV: 'production'})).toBe(true);
			expect(isStrictSecretEnvironment({NODE_ENV: 'development'})).toBe(false);
			expect(isStrictSecretEnvironment({NODE_ENV: 'test'})).toBe(false);
			expect(isStrictSecretEnvironment({})).toBe(false);
		});
	});

	describe('resolveSyncSecretSeed', () => {
		it('returns trimmed SYNC_SECRET_SEED when provided', () => {
			expect(resolveSyncSecretSeed({VERCEL: '1', SYNC_SECRET_SEED: '  prod-seed-123  '})).toBe('prod-seed-123');
		});

		it('fails closed in Vercel/production even when DB/Blob/project ID vars are set', () => {
			const fallbackNoise = {
				BLOB_READ_WRITE_TOKEN: 'blob-tok',
				POSTGRES_URL: 'postgres://db',
				DATABASE_URL: 'postgres://db2',
				FIREBASE_DATABASE_URL: 'https://example.firebaseio.com',
				VERCEL_PROJECT_ID: 'prj_12345',
			};
			expect(() => resolveSyncSecretSeed({VERCEL: '1', ...fallbackNoise})).toThrow(/MISSING_SYNC_SECRET_SEED/);
			expect(() => resolveSyncSecretSeed({NODE_ENV: 'production', ...fallbackNoise})).toThrow(
				/MISSING_SYNC_SECRET_SEED/,
			);
			expect(() => resolveSyncSecretSeed({FLUXER_ENV: 'production', ...fallbackNoise})).toThrow(
				/MISSING_SYNC_SECRET_SEED/,
			);
			expect(() => resolveSyncSecretSeed({VERCEL: '1', SYNC_SECRET_SEED: '   '})).toThrow(/MISSING_SYNC_SECRET_SEED/);
		});

		it('allows deterministic local dev seed only outside strict environments', () => {
			expect(resolveSyncSecretSeed({NODE_ENV: 'development'})).toBe('sync-local-dev-deterministic-seed');
			expect(resolveSyncSecretSeed({NODE_ENV: 'test', BLOB_READ_WRITE_TOKEN: 'blob-tok'})).toBe(
				'sync-local-dev-deterministic-seed',
			);
		});
	});

	describe('resolveIntegrationsEncryptionSeed & token encryption', () => {
		it('preserves production precedence: SYNC_INTEGRATIONS_ENCRYPTION_KEY over SYNC_SECRET_SEED', () => {
			const prodEnv = {
				VERCEL: '1',
				NODE_ENV: 'production',
				SYNC_INTEGRATIONS_ENCRYPTION_KEY: 'prod-int-key',
				SYNC_SECRET_SEED: 'prod-seed',
			};
			const previewEnv = {
				VERCEL: '1',
				NODE_ENV: 'production',
				SYNC_SECRET_SEED: 'prod-seed',
			};
			expect(resolveIntegrationsEncryptionSeed(prodEnv)).toBe('prod-int-key');
			expect(resolveIntegrationsEncryptionSeed(previewEnv)).toBe('prod-seed');

			const prodEnvelope = encryptIntegrationTokens({accessToken: 'tok_prod'}, prodEnv);
			expect(decryptIntegrationTokens(prodEnvelope, {VERCEL: '1', SYNC_INTEGRATIONS_ENCRYPTION_KEY: 'prod-int-key'})?.accessToken).toBe(
				'tok_prod',
			);
			expect(decryptIntegrationTokens(prodEnvelope, previewEnv)).toBeNull();

			// Preview compatibility (no SYNC_INTEGRATIONS_ENCRYPTION_KEY, only SYNC_SECRET_SEED)
			const previewEnvelope = encryptIntegrationTokens({accessToken: 'tok_prev'}, previewEnv);
			expect(decryptIntegrationTokens(previewEnvelope, previewEnv)?.accessToken).toBe('tok_prev');
		});

		it('fails closed in Vercel/production when no encryption key or seed is set', () => {
			expect(() => resolveIntegrationsEncryptionSeed({VERCEL: '1'})).toThrow(/MISSING_INTEGRATIONS_ENCRYPTION_KEY/);
			expect(() => resolveIntegrationsEncryptionSeed({NODE_ENV: 'production'})).toThrow(
				/MISSING_INTEGRATIONS_ENCRYPTION_KEY/,
			);
			expect(() => encryptIntegrationTokens({accessToken: 'tok'}, {VERCEL: '1'})).toThrow(
				/MISSING_INTEGRATIONS_ENCRYPTION_KEY/,
			);
			expect(() =>
				decryptIntegrationTokens({v: 1, iv: 'AA', tag: 'AA', data: 'AA'}, {VERCEL: '1'}),
			).toThrow(/MISSING_INTEGRATIONS_ENCRYPTION_KEY/);
		});

		it('returns null (not throw) for wrong key or tampered payload when secret IS configured', () => {
			const envA = {VERCEL: '1', SYNC_INTEGRATIONS_ENCRYPTION_KEY: 'key-a'};
			const envB = {VERCEL: '1', SYNC_INTEGRATIONS_ENCRYPTION_KEY: 'key-b'};
			const envelope = encryptIntegrationTokens({accessToken: 'tok_secret'}, envA);
			expect(decryptIntegrationTokens(envelope, envB)).toBeNull();
			expect(decryptIntegrationTokens({...envelope, tag: 'AAAA'}, envA)).toBeNull();
		});
	});

	describe('initializeSyncEnvironment', () => {
		it('fails closed in Vercel/production when SYNC_SECRET_SEED is missing', () => {
			const env: NodeJS.ProcessEnv = {VERCEL: '1', VERCEL_PROJECT_ID: 'prj_abc', BLOB_READ_WRITE_TOKEN: 'tok'};
			expect(() => initializeSyncEnvironment(env)).toThrow(/MISSING_SYNC_SECRET_SEED/);
		});

		it('defaults FLUXER_TEST_MODE_ENABLED to false and does not inject hardcoded Klipy API key', () => {
			const devEnv: NodeJS.ProcessEnv = {NODE_ENV: 'development'};
			initializeSyncEnvironment(devEnv);
			expect(devEnv.FLUXER_TEST_MODE_ENABLED).toBe('false');
			expect(devEnv.FLUXER_KLIPY_API_KEY).toBeUndefined();

			const prodEnv: NodeJS.ProcessEnv = {VERCEL: '1', SYNC_SECRET_SEED: 'unit-prod-seed-1234567890'};
			initializeSyncEnvironment(prodEnv);
			expect(prodEnv.FLUXER_TEST_MODE_ENABLED).toBe('false');
			expect(prodEnv.FLUXER_DISABLE_RATE_LIMITS).toBe('false');
			expect(prodEnv.FLUXER_KLIPY_API_KEY).toBeUndefined();
			expect(prodEnv.FLUXER_SUDO_MODE_SECRET).toBeTruthy();
			expect(prodEnv.FLUXER_MEDIA_PROXY_UPLOAD_RELAY_SECRET_BASE64).toBeTruthy();
			expect(prodEnv.FLUXER_VAPID_PRIVATE_KEY).toBeTruthy();
		});

		it('contains no hardcoded production Klipy/VAPID/relay secrets in setup files', () => {
			const syncEnvSrc = fs.readFileSync(path.resolve(__dirname, 'SyncEnvSetup.ts'), 'utf8');
			const legacyEnvSrc = fs.readFileSync(path.resolve(__dirname, 'EnvSetup.ts'), 'utf8');
			for (const src of [syncEnvSrc, legacyEnvSrc]) {
				expect(src).not.toContain('WxTzDYY');
				expect(src).not.toContain('Xgi-3P8J');
				expect(src).not.toContain('AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=');
			}
			expect(legacyEnvSrc).toContain("setDefaultEnv('FLUXER_TEST_MODE_ENABLED', 'false')");
			expect(syncEnvSrc).toContain("env.FLUXER_TEST_MODE_ENABLED ??= 'false'");
		});
	});
});
