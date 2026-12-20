// SPDX-License-Identifier: AGPL-3.0-or-later

import crypto from 'node:crypto';

function normalizeOrigin(rawUrl: string): string {
	const trimmed = rawUrl.trim().replace(/\/+$/, '');
	if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) {
		return new URL(trimmed).origin;
	}
	return `https://${trimmed}`;
}

function resolveDefaultBackendOrigin(): string {
	const explicitBackendUrl = process.env.SYNC_BACKEND_URL?.trim();
	if (explicitBackendUrl) {
		return normalizeOrigin(explicitBackendUrl);
	}
	if (process.env.VERCEL_PROJECT_PRODUCTION_URL?.trim()) {
		return normalizeOrigin(process.env.VERCEL_PROJECT_PRODUCTION_URL);
	}
	if (process.env.VERCEL_URL?.trim()) {
		return normalizeOrigin(process.env.VERCEL_URL);
	}
	const port = process.env.PORT?.trim() || '3000';
	return `http://localhost:${port}`;
}

function collectAllowedOriginAliases(primaryOrigin: string): Array<string> {
	const origins = new Set<string>([primaryOrigin]);
	const candidates = [
		process.env.SYNC_BACKEND_URL,
		process.env.VERCEL_PROJECT_PRODUCTION_URL,
		process.env.VERCEL_URL,
		process.env.VERCEL_BRANCH_URL,
		process.env.FLUXER_APP_ENDPOINT,
		process.env.FLUXER_PUBLIC_ORIGIN,
		...(process.env.FLUXER_APP_ORIGIN_ALIASES?.split(',') ?? []),
	];
	for (const candidate of candidates) {
		const trimmed = candidate?.trim();
		if (!trimmed) continue;
		try {
			origins.add(normalizeOrigin(trimmed));
		} catch {
			// Ignore malformed optional env URLs
		}
	}
	return [...origins];
}

function deriveSecretSeed(): string {
	return (
		process.env.SYNC_SECRET_SEED?.trim() ||
		process.env.BLOB_READ_WRITE_TOKEN?.trim() ||
		process.env.POSTGRES_URL?.trim() ||
		process.env.DATABASE_URL?.trim() ||
		process.env.VERCEL_PROJECT_ID?.trim() ||
		'sync-local-dev-deterministic-seed'
	);
}

function deriveHexSecret(seed: string, purpose: string, bytes = 32): string {
	return crypto.createHmac('sha256', seed).update(`sync:${purpose}`).digest('hex').slice(0, bytes * 2);
}

function deriveBase64Secret(seed: string, purpose: string, bytes = 32): string {
	return crypto.createHmac('sha256', seed).update(`sync:${purpose}`).digest().subarray(0, bytes).toString('base64');
}

function deriveVapidKeys(seed: string): {publicKey: string; privateKey: string} {
	for (let attempt = 0; attempt < 16; attempt++) {
		const priv = crypto.createHmac('sha256', seed).update(`sync:vapid-p256:${attempt}`).digest();
		try {
			const curve = crypto.createECDH('prime256v1');
			curve.setPrivateKey(priv);
			const pub = curve.getPublicKey();
			if (pub.length === 65 && pub[0] === 0x04) {
				return {
					publicKey: pub.toString('base64url'),
					privateKey: priv.toString('base64url'),
				};
			}
		} catch {
			// Retry if scalar is outside curve order
		}
	}
	const curve = crypto.createECDH('prime256v1');
	curve.generateKeys();
	return {
		publicKey: curve.getPublicKey().toString('base64url'),
		privateKey: curve.getPrivateKey().toString('base64url'),
	};
}

function applyPostgresDefaultsIfConfigured(): void {
	const dbUrl = (
		process.env.FLUXER_POSTGRES_URL ||
		process.env.DATABASE_URL_POOLED ||
		process.env.POSTGRES_URL ||
		process.env.DATABASE_URL ||
		''
	).trim();
	if (!dbUrl) {
		process.env.FLUXER_DATABASE_BACKEND ??= 'cassandra';
		process.env.FLUXER_CASSANDRA_HOSTS ??= '127.0.0.1';
		process.env.FLUXER_CASSANDRA_KEYSPACE ??= 'sync_local';
		process.env.FLUXER_CASSANDRA_LOCAL_DC ??= 'datacenter1';
		return;
	}
	process.env.FLUXER_DATABASE_BACKEND ??= 'postgres';
	process.env.FLUXER_POSTGRES_URL ??= dbUrl;
	if (
		!process.env.FLUXER_POSTGRES_SSL &&
		!dbUrl.includes('sslmode=disable') &&
		!dbUrl.includes('localhost') &&
		!dbUrl.includes('127.0.0.1')
	) {
		process.env.FLUXER_POSTGRES_SSL = 'true';
	}
}

export function initializeSyncEnvironment(): void {
	const origin = resolveDefaultBackendOrigin();
	const parsed = new URL(origin);
	const scheme = parsed.protocol.replace(/:$/, '');
	const wsScheme = scheme === 'https' ? 'wss' : 'ws';
	const host = parsed.host;
	const hostname = parsed.hostname;
	const port = parsed.port ? parsed.port : scheme === 'https' ? '443' : '80';
	const seed = deriveSecretSeed();
	const hasSmtp = Boolean(process.env.FLUXER_EMAIL_SMTP_HOST?.trim());
	const isServerless = Boolean(process.env.VERCEL);

	process.env.NODE_ENV ??= isServerless ? 'production' : 'development';
	process.env.FLUXER_ENV ??= isServerless ? 'production' : 'development';
	process.env.FLUXER_SELF_HOSTED ??= 'true';
	// Keep setup.configured false on initial boot so ensureAccountIdentityMode() honors FLUXER_ACCOUNT_IDENTITY=username;
	// SyncRuntime.bootstrapDefaultInstanceConfig() marks setup.configured=true right after initialization.
	process.env.FLUXER_INSTANCE_SETUP_CONFIGURED ??= 'false';
	if (!hasSmtp) {
		process.env.FLUXER_ACCOUNT_IDENTITY ??= 'username';
		process.env.FLUXER_TAG_STYLE ??= 'none';
	}

	process.env.FLUXER_APP_PRODUCT_NAME ??= 'SYNC';
	process.env.FLUXER_APP_THEME_COLOR ??= '#5865F2';

	process.env.FLUXER_BASE_DOMAIN ??= hostname;
	process.env.FLUXER_PUBLIC_ORIGIN ??= origin;
	process.env.FLUXER_PUBLIC_SCHEME ??= scheme;
	process.env.FLUXER_PUBLIC_PORT ??= port;
	process.env.FLUXER_API_ENDPOINT ??= `${origin}/api`;
	process.env.FLUXER_API_CLIENT_ENDPOINT ??= `${origin}/api`;
	process.env.FLUXER_APP_ENDPOINT ??= origin;
	process.env.FLUXER_ADMIN_ENDPOINT ??= `${origin}/admin`;
	process.env.FLUXER_MARKETING_ENDPOINT ??= origin;
	process.env.FLUXER_STATIC_CDN_ENDPOINT ??= `${origin}/static`;
	process.env.FLUXER_MEDIA_ENDPOINT ??= `${origin}/media`;
	process.env.FLUXER_GATEWAY_ENDPOINT ??= `${wsScheme}://${host}/gateway`;
	process.env.FLUXER_INVITE_ENDPOINT ??= `${origin}/invite`;
	process.env.FLUXER_GIFT_ENDPOINT ??= `${origin}/gift`;
	process.env.FLUXER_MEDIA_PROXY_UPLOAD_RELAY_ENDPOINT ??= origin;
	process.env.FLUXER_INTERNAL_MEDIA_PROXY_ENDPOINT ??= 'http://127.0.0.1:8080';
	process.env.FLUXER_APP_ORIGIN_ALIASES ??= collectAllowedOriginAliases(origin).join(',');

	process.env.FLUXER_TRUST_CLIENT_IP_HEADER ??= 'true';
	process.env.FLUXER_CLIENT_IP_HEADER_NAME ??= 'x-forwarded-for';

	process.env.FLUXER_TEST_MODE_ENABLED ??= isServerless ? 'false' : 'true';
	process.env.FLUXER_DISABLE_RATE_LIMITS ??= isServerless ? 'false' : 'true';
	process.env.FLUXER_RELAX_REGISTRATION_RATE_LIMITS ??= 'true';
	process.env.FLUXER_CAPTCHA_PROVIDER ??= 'none';
	process.env.FLUXER_KLIPY_API_KEY ??= 'WxTzDYYifUKkt4NmxzKicPV8lApQRgHC6lysQ5aVALpUmiWS0oK0gPCRJ59XMXVw';
	process.env.FLUXER_VOICE_P2P_STUN_URLS ??=
		'stun:stun.l.google.com:19302,stun:stun1.l.google.com:19302,stun:stun.cloudflare.com:3478,stun:stun.cloudflare.com:3478?transport=tcp';

	process.env.FLUXER_SUDO_MODE_SECRET ??= deriveHexSecret(seed, 'sudo-mode');
	process.env.FLUXER_CONNECTION_INITIATION_SECRET ??= deriveHexSecret(seed, 'connection-init');
	process.env.FLUXER_PROFILE_PSEUDONYM_SECRET ??= deriveHexSecret(seed, 'profile-pseudonym');
	process.env.FLUXER_ADMIN_SECRET_KEY_BASE ??= deriveHexSecret(seed, 'admin-key-base', 64);
	process.env.FLUXER_ADMIN_OAUTH_CLIENT_SECRET ??= deriveHexSecret(seed, 'admin-oauth-client');
	process.env.FLUXER_MEDIA_PROXY_SECRET_KEY ??= deriveHexSecret(seed, 'media-proxy-key');
	process.env.FLUXER_MEDIA_PROXY_UPLOAD_RELAY_SECRET_BASE64 ??= deriveBase64Secret(seed, 'upload-relay');
	process.env.FLUXER_MEDIA_PROXY_ATTACHMENT_URL_SECRETS_BASE64 ??= deriveBase64Secret(seed, 'attachment-urls');
	process.env.FLUXER_GATEWAY_RPC_AUTH_TOKEN ??= deriveHexSecret(seed, 'gateway-rpc');
	if (!process.env.FLUXER_VAPID_PUBLIC_KEY || !process.env.FLUXER_VAPID_PRIVATE_KEY) {
		const vapid = deriveVapidKeys(seed);
		process.env.FLUXER_VAPID_PUBLIC_KEY ??= vapid.publicKey;
		process.env.FLUXER_VAPID_PRIVATE_KEY ??= vapid.privateKey;
	}

	applyPostgresDefaultsIfConfigured();

	process.env.FLUXER_KV_URL ??= 'redis://127.0.0.1:6379';
	process.env.FLUXER_S3_BUCKET_CDN ??= 'fluxer-cdn';
	process.env.FLUXER_S3_BUCKET_UPLOADS ??= 'fluxer-uploads';
	process.env.FLUXER_S3_BUCKET_REPORTS ??= 'fluxer-reports';
	process.env.FLUXER_S3_BUCKET_HARVESTS ??= 'fluxer-harvests';
	process.env.FLUXER_S3_ACCESS_KEY_ID ??= 'sync';
	process.env.FLUXER_S3_SECRET_ACCESS_KEY ??= 'syncsecret';
	process.env.FLUXER_S3_REGION ??= 'us-east-1';
	process.env.FLUXER_S3_ENDPOINT ??= 'http://127.0.0.1:9000';
}

initializeSyncEnvironment();
