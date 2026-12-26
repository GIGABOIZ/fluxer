// SPDX-License-Identifier: AGPL-3.0-or-later

import crypto from 'node:crypto';
import {
	normalizeDomainName,
	SYNC_DOMAIN_TXT_PREFIX,
	SYNC_DOMAIN_TXT_VALUE_PREFIX,
	SYNC_DOMAIN_WELL_KNOWN_PATH,
	type DomainVerificationDeps,
	verifySyncDomainOwnership,
} from '@app/api/connection/SyncDomainVerification';
import {
	FirebaseCasConflictError,
	getFirebaseTable,
	isFirebaseConfigured,
	putFirebaseTable,
} from '@app/api/database/FirebaseClient';
import {Logger} from '@app/api/Logger';

export type IntegrationProviderId =
	| 'steam'
	| 'spotify'
	| 'twitch'
	| 'youtube'
	| 'github'
	| 'reddit'
	| 'roblox'
	| 'battlenet'
	| 'epicgames'
	| 'xbox'
	| 'riotgames'
	| 'psn'
	| 'domain';

export type IntegrationCategory = 'gaming' | 'music' | 'social' | 'development' | 'other';
export type IntegrationVisibility = 'everyone' | 'friends' | 'mutual_guilds';
export type IntegrationAvailability = 'available' | 'awaiting_credentials' | 'unsupported_no_public_api';
export type IntegrationAuthKind = 'openid2' | 'oauth2' | 'dns_domain' | 'none';

export interface IntegrationProviderMeta {
	id: IntegrationProviderId;
	name: string;
	category: IntegrationCategory;
	description: string;
	authKind: IntegrationAuthKind;
	supportsPkce: boolean;
	scopes: ReadonlyArray<string>;
	requiredEnv: ReadonlyArray<string>;
	altEnv?: Record<string, ReadonlyArray<string>>;
	optionalEnv?: ReadonlyArray<string>;
	requiresApproval?: boolean;
	unsupportedReason?: string;
	docsNote: string;
}

export interface IntegrationPublicCatalogEntry {
	id: IntegrationProviderId;
	name: string;
	category: IntegrationCategory;
	description: string;
	auth_kind: IntegrationAuthKind;
	availability: IntegrationAvailability;
	configured: boolean;
	missing_env: Array<string>;
	requires_approval: boolean;
	unsupported_reason: string | null;
	callback_url: string | null;
	docs_note: string;
}

interface EncryptedTokenEnvelope {
	v: 1;
	iv: string;
	tag: string;
	data: string;
}

export interface IntegrationRecord {
	connectionId: string;
	userId: string;
	provider: IntegrationProviderId;
	externalId: string;
	displayName: string;
	username: string | null;
	profileUrl: string | null;
	avatarUrl: string | null;
	verified: boolean;
	verificationMethod: 'openid2' | 'oauth2' | 'dns_txt' | 'well_known' | null;
	visibility: IntegrationVisibility;
	status: 'connected' | 'expired';
	connectedAt: string;
	updatedAt: string;
	lastVerifiedAt: string | null;
	tokenExpiresAt: string | null;
	encryptedTokens: EncryptedTokenEnvelope | null;
}

export interface PublicIntegrationView {
	connection_id: string;
	provider: IntegrationProviderId;
	provider_name: string;
	category: IntegrationCategory;
	external_id: string;
	display_name: string;
	username: string | null;
	profile_url: string | null;
	avatar_url: string | null;
	verified: boolean;
	visibility: IntegrationVisibility;
	status: 'connected' | 'expired';
	connected_at: string;
	updated_at: string;
}

interface PendingOAuthState {
	stateHash: string;
	userId: string;
	provider: IntegrationProviderId;
	redirectUri: string;
	codeVerifier: string | null;
	nonce: string;
	createdAtMs: number;
	expiresAtMs: number;
}

interface PendingDomainChallenge {
	challengeId: string;
	userId: string;
	domain: string;
	token: string;
	createdAtMs: number;
	expiresAtMs: number;
}

export interface IntegrationAuditEntry {
	at: string;
	action:
		| 'oauth_started'
		| 'connected'
		| 'connection_failed'
		| 'disconnected'
		| 'visibility_updated'
		| 'domain_challenge_created'
		| 'domain_verified'
		| 'domain_verify_failed'
		| 'token_refreshed';
	userId: string | null;
	provider: IntegrationProviderId;
	reason?: string;
}

interface IntegrationsTableDoc {
	version: 1;
	connectionsByUser: Record<string, Record<string, IntegrationRecord>>;
	ownerByProviderAccount: Record<string, string>;
	ownerByVerifiedDomain: Record<string, string>;
	pendingOAuthStates: Record<string, PendingOAuthState>;
	pendingDomainChallenges: Record<string, PendingDomainChallenge>;
	auditLog: Array<IntegrationAuditEntry>;
}

export interface IntegrationsStoreAdapter {
	read(): Promise<{doc: IntegrationsTableDoc; etag: string | null}>;
	write(doc: IntegrationsTableDoc, etag: string | null): Promise<{etag: string | null}>;
}

export interface OAuthTokenPayload {
	accessToken: string;
	refreshToken?: string | null;
	tokenType?: string;
	scope?: string;
	expiresAtIso?: string | null;
}

export interface ViewerRelationshipContext {
	viewerUserId: string | null;
	isFriend: boolean;
	sharesMutualGuild: boolean;
}

const TABLE_NAME = 'sync_integrations';
const MAX_CAS_RETRIES = 8;
const MAX_AUDIT_ENTRIES = 400;
const OAUTH_STATE_TTL_MS = 10 * 60_000;
const DOMAIN_CHALLENGE_TTL_MS = 24 * 60 * 60_000;
const MAX_CONNECTIONS_PER_USER = 30;
const RATE_WINDOW_MS = 60_000;
const MAX_STARTS_PER_WINDOW = 20;
const MAX_DOMAIN_CHECKS_PER_WINDOW = 15;
const STEAM_ID64_RE = /^\d{17}$/;
const STEAM_CLAIMED_ID_RE = /^https:\/\/steamcommunity\.com\/openid\/id\/(\d{17})$/;

export const SYNC_INTEGRATION_PROVIDERS: ReadonlyArray<IntegrationProviderMeta> = [
	{
		id: 'steam',
		name: 'Steam',
		category: 'gaming',
		description: 'Link your Steam profile via official Steam OpenID 2.0 verification.',
		authKind: 'openid2',
		supportsPkce: false,
		scopes: [],
		requiredEnv: [],
		optionalEnv: ['STEAM_WEB_API_KEY'],
		docsNote: 'Works immediately with zero client secret using Steam OpenID 2.0. Optional STEAM_WEB_API_KEY enriches persona names.',
	},
	{
		id: 'spotify',
		name: 'Spotify',
		category: 'music',
		description: 'Display your verified Spotify account on your SYNC profile.',
		authKind: 'oauth2',
		supportsPkce: true,
		scopes: ['user-read-private'],
		requiredEnv: ['SPOTIFY_CLIENT_ID', 'SPOTIFY_CLIENT_SECRET'],
		docsNote: 'Create an app in the Spotify Developer Dashboard and add the callback URL.',
	},
	{
		id: 'twitch',
		name: 'Twitch',
		category: 'social',
		description: 'Connect your Twitch channel using official Twitch OAuth 2.0.',
		authKind: 'oauth2',
		supportsPkce: false,
		scopes: [],
		requiredEnv: ['TWITCH_CLIENT_ID', 'TWITCH_CLIENT_SECRET'],
		docsNote: 'Register an OAuth application in the Twitch Developer Console.',
	},
	{
		id: 'youtube',
		name: 'YouTube',
		category: 'social',
		description: 'Showcase your verified YouTube channel using read-only Google OAuth.',
		authKind: 'oauth2',
		supportsPkce: true,
		scopes: ['https://www.googleapis.com/auth/youtube.readonly'],
		requiredEnv: ['YOUTUBE_CLIENT_ID', 'YOUTUBE_CLIENT_SECRET'],
		altEnv: {
			YOUTUBE_CLIENT_ID: ['GOOGLE_OAUTH_CLIENT_ID'],
			YOUTUBE_CLIENT_SECRET: ['GOOGLE_OAUTH_CLIENT_SECRET'],
		},
		docsNote: 'Enable YouTube Data API v3 in Google Cloud Console and configure the OAuth redirect URI.',
	},
	{
		id: 'github',
		name: 'GitHub',
		category: 'development',
		description: 'Link your GitHub developer profile with minimal read:user access.',
		authKind: 'oauth2',
		supportsPkce: false,
		scopes: ['read:user'],
		requiredEnv: ['GITHUB_OAUTH_CLIENT_ID', 'GITHUB_OAUTH_CLIENT_SECRET'],
		docsNote: 'Create a GitHub OAuth App under Developer Settings and add the callback URL.',
	},
	{
		id: 'reddit',
		name: 'Reddit',
		category: 'social',
		description: 'Verify your Reddit username using official Reddit identity OAuth.',
		authKind: 'oauth2',
		supportsPkce: false,
		scopes: ['identity'],
		requiredEnv: ['REDDIT_CLIENT_ID', 'REDDIT_CLIENT_SECRET'],
		docsNote: 'Register a web app at reddit.com/prefs/apps with the callback URL.',
	},
	{
		id: 'roblox',
		name: 'Roblox',
		category: 'gaming',
		description: 'Connect your Roblox account via official Roblox OAuth 2.0.',
		authKind: 'oauth2',
		supportsPkce: true,
		scopes: ['openid', 'profile'],
		requiredEnv: ['ROBLOX_CLIENT_ID', 'ROBLOX_CLIENT_SECRET'],
		docsNote: 'Create an OAuth 2.0 app in the Roblox Creator Hub.',
	},
	{
		id: 'battlenet',
		name: 'Battle.net',
		category: 'gaming',
		description: 'Link your Blizzard BattleTag via official Battle.net OAuth 2.0.',
		authKind: 'oauth2',
		supportsPkce: true,
		scopes: ['openid'],
		requiredEnv: ['BATTLENET_CLIENT_ID', 'BATTLENET_CLIENT_SECRET'],
		docsNote: 'Register an API client on the Blizzard Battle.net Developer Portal.',
	},
	{
		id: 'epicgames',
		name: 'Epic Games',
		category: 'gaming',
		description: 'Connect your Epic Games account through Epic Account Services.',
		authKind: 'oauth2',
		supportsPkce: false,
		scopes: ['basic_profile'],
		requiredEnv: ['EPIC_CLIENT_ID', 'EPIC_CLIENT_SECRET'],
		docsNote: 'Configure Epic Account Services in the Epic Games Developer Portal.',
	},
	{
		id: 'xbox',
		name: 'Xbox',
		category: 'gaming',
		description: 'Verify your Xbox Gamertag via Microsoft Identity and Xbox Live XSTS.',
		authKind: 'oauth2',
		supportsPkce: true,
		scopes: ['XboxLive.signin', 'offline_access'],
		requiredEnv: ['XBOX_CLIENT_ID', 'XBOX_CLIENT_SECRET'],
		docsNote: 'Register a personal Microsoft consumer app in Azure/Entra with XboxLive.signin permission.',
	},
	{
		id: 'riotgames',
		name: 'Riot Games',
		category: 'gaming',
		description: 'Connect your Riot ID via official Riot Sign On (RSO).',
		authKind: 'oauth2',
		supportsPkce: false,
		scopes: ['openid'],
		requiredEnv: ['RIOT_CLIENT_ID', 'RIOT_CLIENT_SECRET'],
		requiresApproval: true,
		docsNote: 'Requires Riot Games Developer Portal production RSO approval before public users can link.',
	},
	{
		id: 'psn',
		name: 'PlayStation Network',
		category: 'gaming',
		description: 'Sony does not currently provide a public third-party OAuth API for PSN linking.',
		authKind: 'none',
		supportsPkce: false,
		scopes: [],
		requiredEnv: [],
		unsupportedReason:
			'Sony does not offer an official public third-party OAuth API for PlayStation Network account linking. SYNC will not scrape profiles or collect PlayStation credentials.',
		docsNote: 'Unavailable until Sony publishes an official third-party OAuth integration.',
	},
	{
		id: 'domain',
		name: 'Domain',
		category: 'other',
		description: 'Verify ownership of your personal website via DNS TXT or .well-known file.',
		authKind: 'dns_domain',
		supportsPkce: false,
		scopes: [],
		requiredEnv: [],
		docsNote: `Add TXT record _sync.<domain> with sync-verification=<token> or host https://<domain>${SYNC_DOMAIN_WELL_KNOWN_PATH}.`,
	},
];

const PROVIDER_META_BY_ID = new Map<IntegrationProviderId, IntegrationProviderMeta>(
	SYNC_INTEGRATION_PROVIDERS.map((meta) => [meta.id, meta]),
);

function emptyDoc(): IntegrationsTableDoc {
	return {
		version: 1,
		connectionsByUser: {},
		ownerByProviderAccount: {},
		ownerByVerifiedDomain: {},
		pendingOAuthStates: {},
		pendingDomainChallenges: {},
		auditLog: [],
	};
}

function parseDoc(rawJson: string | null): IntegrationsTableDoc {
	if (!rawJson) return emptyDoc();
	try {
		const parsed = JSON.parse(rawJson) as Partial<IntegrationsTableDoc>;
		return {
			version: 1,
			connectionsByUser:
				parsed.connectionsByUser && typeof parsed.connectionsByUser === 'object' ? parsed.connectionsByUser : {},
			ownerByProviderAccount:
				parsed.ownerByProviderAccount && typeof parsed.ownerByProviderAccount === 'object'
					? parsed.ownerByProviderAccount
					: {},
			ownerByVerifiedDomain:
				parsed.ownerByVerifiedDomain && typeof parsed.ownerByVerifiedDomain === 'object'
					? parsed.ownerByVerifiedDomain
					: {},
			pendingOAuthStates:
				parsed.pendingOAuthStates && typeof parsed.pendingOAuthStates === 'object'
					? parsed.pendingOAuthStates
					: {},
			pendingDomainChallenges:
				parsed.pendingDomainChallenges && typeof parsed.pendingDomainChallenges === 'object'
					? parsed.pendingDomainChallenges
					: {},
			auditLog: Array.isArray(parsed.auditLog) ? parsed.auditLog.slice(-MAX_AUDIT_ENTRIES) : [],
		};
	} catch (error) {
		Logger.warn({error}, '[SYNC Integrations] Failed to parse sync_integrations table; starting empty');
		return emptyDoc();
	}
}

const inMemoryFallback = {
	doc: emptyDoc(),
	etag: 'mem-0',
};

const firebaseAdapter: IntegrationsStoreAdapter = {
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
function checkRateLimit(bucketKey: string, maxRequests: number, now = Date.now()): boolean {
	const cur = rateBuckets.get(bucketKey);
	if (!cur || now >= cur.resetAt) {
		rateBuckets.set(bucketKey, {count: 1, resetAt: now + RATE_WINDOW_MS});
		if (rateBuckets.size > 5000) {
			for (const [k, v] of rateBuckets) {
				if (now >= v.resetAt) rateBuckets.delete(k);
			}
		}
		return true;
	}
	if (cur.count >= maxRequests) return false;
	cur.count += 1;
	return true;
}

function appendAudit(doc: IntegrationsTableDoc, entry: Omit<IntegrationAuditEntry, 'at'>): void {
	doc.auditLog.push({at: new Date().toISOString(), ...entry});
	if (doc.auditLog.length > MAX_AUDIT_ENTRIES) {
		doc.auditLog = doc.auditLog.slice(-MAX_AUDIT_ENTRIES);
	}
}

function pruneExpired(doc: IntegrationsTableDoc, nowMs: number): void {
	for (const [k, st] of Object.entries(doc.pendingOAuthStates)) {
		if (!st || st.expiresAtMs <= nowMs) delete doc.pendingOAuthStates[k];
	}
	for (const [k, ch] of Object.entries(doc.pendingDomainChallenges)) {
		if (!ch || ch.expiresAtMs <= nowMs) delete doc.pendingDomainChallenges[k];
	}
}

async function mutateStore<T>(
	adapter: IntegrationsStoreAdapter,
	mutator: (doc: IntegrationsTableDoc) => T | Promise<T>,
): Promise<T> {
	return withLocalMutex(async () => {
		for (let attempt = 0; attempt < MAX_CAS_RETRIES; attempt += 1) {
			const {doc, etag} = await adapter.read();
			pruneExpired(doc, Date.now());
			const result = await mutator(doc);
			try {
				await adapter.write(doc, etag);
				return result;
			} catch (error) {
				if (error instanceof FirebaseCasConflictError && attempt < MAX_CAS_RETRIES - 1) {
					continue;
				}
				throw error;
			}
		}
		throw new FirebaseCasConflictError('Exceeded CAS retries updating sync_integrations');
	});
}

function deriveEncryptionKey(env: NodeJS.ProcessEnv = process.env): Buffer {
	const seed =
		env.SYNC_INTEGRATIONS_ENCRYPTION_KEY?.trim() ||
		env.SYNC_SECRET_SEED?.trim() ||
		env.FLUXER_CONNECTION_INITIATION_SECRET?.trim() ||
		'sync-local-dev-integrations-key';
	return crypto.createHash('sha256').update(`sync:integrations:aes256gcm:v1:${seed}`).digest();
}

export function encryptIntegrationTokens(
	payload: OAuthTokenPayload,
	env: NodeJS.ProcessEnv = process.env,
): EncryptedTokenEnvelope {
	const key = deriveEncryptionKey(env);
	const iv = crypto.randomBytes(12);
	const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
	const plaintext = Buffer.from(JSON.stringify(payload), 'utf8');
	const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
	const tag = cipher.getAuthTag();
	return {
		v: 1,
		iv: iv.toString('base64url'),
		tag: tag.toString('base64url'),
		data: ciphertext.toString('base64url'),
	};
}

export function decryptIntegrationTokens(
	envelope: EncryptedTokenEnvelope | null,
	env: NodeJS.ProcessEnv = process.env,
): OAuthTokenPayload | null {
	if (!envelope || envelope.v !== 1) return null;
	try {
		const key = deriveEncryptionKey(env);
		const iv = Buffer.from(envelope.iv, 'base64url');
		const tag = Buffer.from(envelope.tag, 'base64url');
		const ciphertext = Buffer.from(envelope.data, 'base64url');
		const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
		decipher.setAuthTag(tag);
		const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
		const parsed = JSON.parse(decrypted) as Partial<OAuthTokenPayload>;
		if (typeof parsed.accessToken !== 'string' || !parsed.accessToken) return null;
		return {
			accessToken: parsed.accessToken,
			refreshToken: typeof parsed.refreshToken === 'string' ? parsed.refreshToken : null,
			tokenType: typeof parsed.tokenType === 'string' ? parsed.tokenType : undefined,
			scope: typeof parsed.scope === 'string' ? parsed.scope : undefined,
			expiresAtIso: typeof parsed.expiresAtIso === 'string' ? parsed.expiresAtIso : null,
		};
	} catch {
		return null;
	}
}

function sha256Hex(value: string): string {
	return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

function getEnvValue(meta: IntegrationProviderMeta, key: string, env: NodeJS.ProcessEnv): string | null {
	const direct = env[key]?.trim();
	if (direct) return direct;
	const alts = meta.altEnv?.[key] ?? [];
	for (const alt of alts) {
		const val = env[alt]?.trim();
		if (val) return val;
	}
	return null;
}

export function getProviderMeta(providerId: string): IntegrationProviderMeta | null {
	return PROVIDER_META_BY_ID.get(providerId as IntegrationProviderId) ?? null;
}

export function getProviderEnvCredentials(
	providerId: IntegrationProviderId,
	env: NodeJS.ProcessEnv = process.env,
): {clientId: string | null; clientSecret: string | null; missing: Array<string>} {
	const meta = getProviderMeta(providerId);
	if (!meta) return {clientId: null, clientSecret: null, missing: []};
	const missing: Array<string> = [];
	const values: Array<string | null> = [];
	for (const envName of meta.requiredEnv) {
		const val = getEnvValue(meta, envName, env);
		values.push(val);
		if (!val) missing.push(envName);
	}
	return {
		clientId: values[0] ?? null,
		clientSecret: values[1] ?? null,
		missing,
	};
}

export function buildCallbackUrl(origin: string, providerId: IntegrationProviderId): string {
	const cleanOrigin = origin.replace(/\/+$/, '');
	return `${cleanOrigin}/api/v1/sync/integrations/callback/${encodeURIComponent(providerId)}`;
}

export function getPublicIntegrationCatalog(
	origin: string,
	env: NodeJS.ProcessEnv = process.env,
): Array<IntegrationPublicCatalogEntry> {
	return SYNC_INTEGRATION_PROVIDERS.map((meta) => {
		if (meta.authKind === 'none') {
			return {
				id: meta.id,
				name: meta.name,
				category: meta.category,
				description: meta.description,
				auth_kind: meta.authKind,
				availability: 'unsupported_no_public_api',
				configured: false,
				missing_env: [],
				requires_approval: false,
				unsupported_reason: meta.unsupportedReason ?? 'No official public API available.',
				callback_url: null,
				docs_note: meta.docsNote,
			};
		}
		if (meta.authKind === 'openid2' || meta.authKind === 'dns_domain') {
			return {
				id: meta.id,
				name: meta.name,
				category: meta.category,
				description: meta.description,
				auth_kind: meta.authKind,
				availability: 'available',
				configured: true,
				missing_env: [],
				requires_approval: false,
				unsupported_reason: null,
				callback_url: meta.authKind === 'openid2' ? buildCallbackUrl(origin, meta.id) : null,
				docs_note: meta.docsNote,
			};
		}
		const creds = getProviderEnvCredentials(meta.id, env);
		const configured = creds.missing.length === 0;
		return {
			id: meta.id,
			name: meta.name,
			category: meta.category,
			description: meta.description,
			auth_kind: meta.authKind,
			availability: configured ? 'available' : 'awaiting_credentials',
			configured,
			missing_env: creds.missing,
			requires_approval: Boolean(meta.requiresApproval),
			unsupported_reason: null,
			callback_url: buildCallbackUrl(origin, meta.id),
			docs_note: meta.docsNote,
		};
	});
}

function toPublicView(record: IntegrationRecord): PublicIntegrationView {
	const meta = getProviderMeta(record.provider);
	const isExpired =
		record.status === 'expired' ||
		(record.tokenExpiresAt !== null && Date.parse(record.tokenExpiresAt) < Date.now() && !record.encryptedTokens);
	return {
		connection_id: record.connectionId,
		provider: record.provider,
		provider_name: meta?.name ?? record.provider,
		category: meta?.category ?? 'other',
		external_id: record.externalId,
		display_name: record.displayName,
		username: record.username,
		profile_url: record.profileUrl,
		avatar_url: record.avatarUrl,
		verified: record.verified,
		visibility: record.visibility,
		status: isExpired ? 'expired' : 'connected',
		connected_at: record.connectedAt,
		updated_at: record.updatedAt,
	};
}

function providerAccountKey(provider: IntegrationProviderId, externalId: string): string {
	return `${provider}:${externalId.toLowerCase()}`;
}

export function canViewerSeeIntegration(
	record: IntegrationRecord,
	viewer: ViewerRelationshipContext,
): boolean {
	if (!record.verified) return false;
	if (viewer.viewerUserId && viewer.viewerUserId === record.userId) return true;
	if (record.status === 'expired') return false;
	if (record.visibility === 'everyone') return true;
	if (record.visibility === 'friends') return viewer.isFriend;
	if (record.visibility === 'mutual_guilds') return viewer.isFriend || viewer.sharesMutualGuild;
	return false;
}

export async function listUserIntegrations(
	userId: string,
	adapter: IntegrationsStoreAdapter = firebaseAdapter,
): Promise<Array<PublicIntegrationView>> {
	const {doc} = await adapter.read();
	const userMap = doc.connectionsByUser[userId] ?? {};
	return Object.values(userMap)
		.sort((a, b) => b.connectedAt.localeCompare(a.connectedAt))
		.map(toPublicView);
}

export async function listPublicUserIntegrations(
	targetUserId: string,
	viewer: ViewerRelationshipContext,
	adapter: IntegrationsStoreAdapter = firebaseAdapter,
): Promise<Array<PublicIntegrationView>> {
	const {doc} = await adapter.read();
	const userMap = doc.connectionsByUser[targetUserId] ?? {};
	return Object.values(userMap)
		.filter((rec) => canViewerSeeIntegration(rec, viewer))
		.sort((a, b) => b.connectedAt.localeCompare(a.connectedAt))
		.map(toPublicView);
}

function generatePkcePair(): {verifier: string; challenge: string} {
	const verifier = crypto.randomBytes(32).toString('base64url');
	const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
	return {verifier, challenge};
}

interface OAuthEndpoints {
	authorizeUrl: string;
	tokenUrl: string;
	tokenAuthStyle: 'body' | 'basic';
	extraAuthorizeParams?: Record<string, string>;
}

function getOAuthEndpoints(provider: IntegrationProviderId): OAuthEndpoints | null {
	switch (provider) {
		case 'spotify':
			return {
				authorizeUrl: 'https://accounts.spotify.com/authorize',
				tokenUrl: 'https://accounts.spotify.com/api/token',
				tokenAuthStyle: 'basic',
			};
		case 'twitch':
			return {
				authorizeUrl: 'https://id.twitch.tv/oauth2/authorize',
				tokenUrl: 'https://id.twitch.tv/oauth2/token',
				tokenAuthStyle: 'body',
			};
		case 'youtube':
			return {
				authorizeUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
				tokenUrl: 'https://oauth2.googleapis.com/token',
				tokenAuthStyle: 'body',
				extraAuthorizeParams: {access_type: 'offline', prompt: 'consent'},
			};
		case 'github':
			return {
				authorizeUrl: 'https://github.com/login/oauth/authorize',
				tokenUrl: 'https://github.com/login/oauth/access_token',
				tokenAuthStyle: 'body',
			};
		case 'reddit':
			return {
				authorizeUrl: 'https://www.reddit.com/api/v1/authorize',
				tokenUrl: 'https://www.reddit.com/api/v1/access_token',
				tokenAuthStyle: 'basic',
				extraAuthorizeParams: {duration: 'permanent'},
			};
		case 'roblox':
			return {
				authorizeUrl: 'https://apis.roblox.com/oauth/v1/authorize',
				tokenUrl: 'https://apis.roblox.com/oauth/v1/token',
				tokenAuthStyle: 'body',
			};
		case 'battlenet':
			return {
				authorizeUrl: 'https://oauth.battle.net/authorize',
				tokenUrl: 'https://oauth.battle.net/token',
				tokenAuthStyle: 'basic',
			};
		case 'epicgames':
			return {
				authorizeUrl: 'https://www.epicgames.com/id/authorize',
				tokenUrl: 'https://api.epicgames.dev/epic/oauth/v2/token',
				tokenAuthStyle: 'basic',
			};
		case 'xbox':
			return {
				authorizeUrl: 'https://login.microsoftonline.com/consumers/oauth2/v2.0/authorize',
				tokenUrl: 'https://login.microsoftonline.com/consumers/oauth2/v2.0/token',
				tokenAuthStyle: 'body',
				extraAuthorizeParams: {prompt: 'select_account'},
			};
		case 'riotgames':
			return {
				authorizeUrl: 'https://auth.riotgames.com/authorize',
				tokenUrl: 'https://auth.riotgames.com/token',
				tokenAuthStyle: 'basic',
			};
		default:
			return null;
	}
}

export async function startIntegrationAuthorization(params: {
	userId: string;
	providerId: string;
	origin: string;
	env?: NodeJS.ProcessEnv;
	adapter?: IntegrationsStoreAdapter;
	bypassRateLimit?: boolean;
}): Promise<
	| {ok: true; auth_url: string; expires_in: number; provider: IntegrationProviderId}
	| {ok: false; status: number; code: string; message: string; missing_env?: Array<string>}
> {
	const env = params.env ?? process.env;
	const adapter = params.adapter ?? firebaseAdapter;
	const meta = getProviderMeta(params.providerId);
	if (!meta) {
		return {ok: false, status: 404, code: 'UNKNOWN_PROVIDER', message: 'Unknown integration provider.'};
	}
	if (meta.authKind === 'none') {
		return {
			ok: false,
			status: 422,
			code: 'PROVIDER_UNSUPPORTED',
			message: meta.unsupportedReason ?? 'This provider does not offer a public third-party OAuth API.',
		};
	}
	if (meta.authKind === 'dns_domain') {
		return {
			ok: false,
			status: 400,
			code: 'USE_DOMAIN_FLOW',
			message: 'Use the domain verification flow to connect a domain.',
		};
	}
	if (!params.bypassRateLimit && !checkRateLimit(`start:${params.userId}`, MAX_STARTS_PER_WINDOW)) {
		return {
			ok: false,
			status: 429,
			code: 'RATE_LIMITED',
			message: 'Too many connection attempts. Please wait a minute and try again.',
		};
	}

	const redirectUri = buildCallbackUrl(params.origin, meta.id);
	const rawState = crypto.randomBytes(24).toString('base64url');
	const stateHash = sha256Hex(rawState);
	const nonce = crypto.randomBytes(16).toString('base64url');

	if (meta.authKind === 'openid2' && meta.id === 'steam') {
		const returnToUrl = new URL(redirectUri);
		returnToUrl.searchParams.set('sync_state', rawState);

		const steamUrl = new URL('https://steamcommunity.com/openid/login');
		steamUrl.searchParams.set('openid.ns', 'http://specs.openid.net/auth/2.0');
		steamUrl.searchParams.set('openid.mode', 'checkid_setup');
		steamUrl.searchParams.set('openid.return_to', returnToUrl.toString());
		steamUrl.searchParams.set('openid.realm', params.origin.replace(/\/+$/, ''));
		steamUrl.searchParams.set('openid.identity', 'http://specs.openid.net/auth/2.0/identifier_select');
		steamUrl.searchParams.set('openid.claimed_id', 'http://specs.openid.net/auth/2.0/identifier_select');

		const nowMs = Date.now();
		await mutateStore(adapter, (doc) => {
			doc.pendingOAuthStates[stateHash] = {
				stateHash,
				userId: params.userId,
				provider: meta.id,
				redirectUri: returnToUrl.toString(),
				codeVerifier: null,
				nonce,
				createdAtMs: nowMs,
				expiresAtMs: nowMs + OAUTH_STATE_TTL_MS,
			};
			appendAudit(doc, {action: 'oauth_started', userId: params.userId, provider: meta.id});
		});

		return {
			ok: true,
			auth_url: steamUrl.toString(),
			expires_in: Math.floor(OAUTH_STATE_TTL_MS / 1000),
			provider: meta.id,
		};
	}

	const creds = getProviderEnvCredentials(meta.id, env);
	if (creds.missing.length > 0 || !creds.clientId) {
		return {
			ok: false,
			status: 503,
			code: 'PROVIDER_NOT_CONFIGURED',
			message: `${meta.name} OAuth credentials are not configured on this server yet.`,
			missing_env: creds.missing,
		};
	}
	const endpoints = getOAuthEndpoints(meta.id);
	if (!endpoints) {
		return {ok: false, status: 503, code: 'PROVIDER_NOT_CONFIGURED', message: `${meta.name} is not available.`};
	}

	const pkce = meta.supportsPkce ? generatePkcePair() : null;
	const authUrl = new URL(endpoints.authorizeUrl);
	authUrl.searchParams.set('response_type', 'code');
	authUrl.searchParams.set('client_id', creds.clientId);
	authUrl.searchParams.set('redirect_uri', redirectUri);
	authUrl.searchParams.set('state', rawState);
	if (meta.scopes.length > 0) {
		authUrl.searchParams.set('scope', meta.scopes.join(' '));
	}
	if (meta.scopes.includes('openid')) {
		authUrl.searchParams.set('nonce', nonce);
	}
	if (pkce) {
		authUrl.searchParams.set('code_challenge', pkce.challenge);
		authUrl.searchParams.set('code_challenge_method', 'S256');
	}
	if (endpoints.extraAuthorizeParams) {
		for (const [k, v] of Object.entries(endpoints.extraAuthorizeParams)) {
			authUrl.searchParams.set(k, v);
		}
	}

	const nowMs = Date.now();
	await mutateStore(adapter, (doc) => {
		doc.pendingOAuthStates[stateHash] = {
			stateHash,
			userId: params.userId,
			provider: meta.id,
			redirectUri,
			codeVerifier: pkce?.verifier ?? null,
			nonce,
			createdAtMs: nowMs,
			expiresAtMs: nowMs + OAUTH_STATE_TTL_MS,
		};
		appendAudit(doc, {action: 'oauth_started', userId: params.userId, provider: meta.id});
	});

	return {
		ok: true,
		auth_url: authUrl.toString(),
		expires_in: Math.floor(OAUTH_STATE_TTL_MS / 1000),
		provider: meta.id,
	};
}

function parseSteamXmlPersona(xml: string): {displayName: string | null; avatarUrl: string | null} {
	const nameMatch = /<steamID><!\[CDATA\[([\s\S]*?)\]\]><\/steamID>/.exec(xml) ?? /<steamID>([^<]+)<\/steamID>/.exec(xml);
	const avatarMatch =
		/<avatarMedium><!\[CDATA\[([\s\S]*?)\]\]><\/avatarMedium>/.exec(xml) ??
		/<avatarMedium>([^<]+)<\/avatarMedium>/.exec(xml);
	const displayName = nameMatch?.[1]?.trim() || null;
	const avatarUrl = avatarMatch?.[1]?.trim() || null;
	return {
		displayName: displayName ? displayName.slice(0, 80) : null,
		avatarUrl: avatarUrl && /^https:\/\//.test(avatarUrl) ? avatarUrl : null,
	};
}

async function fetchSteamProfile(
	steamId64: string,
	env: NodeJS.ProcessEnv,
	fetchFn: typeof fetch,
): Promise<{displayName: string; avatarUrl: string | null}> {
	const apiKey = env.STEAM_WEB_API_KEY?.trim();
	if (apiKey) {
		try {
			const res = await fetchFn(
				`https://api.steampowered.com/ISteamUser/GetPlayerSummaries/v2/?key=${encodeURIComponent(apiKey)}&steamids=${encodeURIComponent(steamId64)}`,
				{method: 'GET', headers: {'User-Agent': 'SYNC-Integrations/1.0'}},
			);
			if (res.ok) {
				const json = (await res.json()) as {
					response?: {players?: Array<{personaname?: string; avatarmedium?: string}>};
				};
				const player = json.response?.players?.[0];
				if (player?.personaname) {
					return {
						displayName: player.personaname.slice(0, 80),
						avatarUrl: player.avatarmedium && /^https:\/\//.test(player.avatarmedium) ? player.avatarmedium : null,
					};
				}
			}
		} catch {
			// Fall back to public XML profile
		}
	}
	try {
		const res = await fetchFn(`https://steamcommunity.com/profiles/${encodeURIComponent(steamId64)}/?xml=1`, {
			method: 'GET',
			headers: {'User-Agent': 'SYNC-Integrations/1.0'},
		});
		if (res.ok) {
			const xml = await res.text();
			const parsed = parseSteamXmlPersona(xml);
			if (parsed.displayName) {
				return {displayName: parsed.displayName, avatarUrl: parsed.avatarUrl};
			}
		}
	} catch {
		// Fall back to SteamID64
	}
	return {displayName: `Steam ${steamId64}`, avatarUrl: null};
}

interface VerifiedExternalIdentity {
	externalId: string;
	displayName: string;
	username: string | null;
	profileUrl: string | null;
	avatarUrl: string | null;
	tokens: OAuthTokenPayload | null;
	verificationMethod: 'openid2' | 'oauth2';
}

async function exchangeOAuthCode(params: {
	provider: IntegrationProviderId;
	code: string;
	redirectUri: string;
	codeVerifier: string | null;
	env: NodeJS.ProcessEnv;
	fetchFn: typeof fetch;
}): Promise<{tokens: OAuthTokenPayload; raw: Record<string, unknown>}> {
	const endpoints = getOAuthEndpoints(params.provider);
	const creds = getProviderEnvCredentials(params.provider, params.env);
	if (!endpoints || !creds.clientId || !creds.clientSecret) {
		throw new Error('PROVIDER_NOT_CONFIGURED');
	}
	const form = new URLSearchParams();
	form.set('grant_type', 'authorization_code');
	form.set('code', params.code);
	form.set('redirect_uri', params.redirectUri);
	if (params.codeVerifier) {
		form.set('code_verifier', params.codeVerifier);
	}
	const headers: Record<string, string> = {
		'Content-Type': 'application/x-www-form-urlencoded',
		Accept: 'application/json',
		'User-Agent': 'web:app.synchat.cv:1.0 (by SYNC)',
	};
	if (endpoints.tokenAuthStyle === 'basic') {
		headers.Authorization = `Basic ${Buffer.from(`${creds.clientId}:${creds.clientSecret}`).toString('base64')}`;
	} else {
		form.set('client_id', creds.clientId);
		form.set('client_secret', creds.clientSecret);
	}

	const res = await params.fetchFn(endpoints.tokenUrl, {
		method: 'POST',
		headers,
		body: form.toString(),
	});
	if (!res.ok) {
		throw new Error(`TOKEN_EXCHANGE_FAILED_${res.status}`);
	}
	const raw = (await res.json()) as Record<string, unknown>;
	const accessToken = typeof raw.access_token === 'string' ? raw.access_token : '';
	if (!accessToken) {
		throw new Error('TOKEN_MISSING_ACCESS_TOKEN');
	}
	const expiresInSec = typeof raw.expires_in === 'number' && Number.isFinite(raw.expires_in) ? raw.expires_in : null;
	return {
		raw,
		tokens: {
			accessToken,
			refreshToken: typeof raw.refresh_token === 'string' ? raw.refresh_token : null,
			tokenType: typeof raw.token_type === 'string' ? raw.token_type : 'Bearer',
			scope: typeof raw.scope === 'string' ? raw.scope : undefined,
			expiresAtIso: expiresInSec ? new Date(Date.now() + expiresInSec * 1000).toISOString() : null,
		},
	};
}

async function fetchOAuthIdentity(params: {
	provider: IntegrationProviderId;
	tokens: OAuthTokenPayload;
	rawTokenResponse: Record<string, unknown>;
	env: NodeJS.ProcessEnv;
	fetchFn: typeof fetch;
}): Promise<VerifiedExternalIdentity> {
	const {provider, tokens, rawTokenResponse, env, fetchFn} = params;
	const bearer = {
		Authorization: `Bearer ${tokens.accessToken}`,
		Accept: 'application/json',
		'User-Agent': 'web:app.synchat.cv:1.0 (by SYNC)',
	};
	const creds = getProviderEnvCredentials(provider, env);

	switch (provider) {
		case 'spotify': {
			const res = await fetchFn('https://api.spotify.com/v1/me', {headers: bearer});
			if (!res.ok) throw new Error('IDENTITY_FETCH_FAILED');
			const j = (await res.json()) as {
				id?: string;
				display_name?: string;
				external_urls?: {spotify?: string};
				images?: Array<{url?: string}>;
			};
			if (!j.id) throw new Error('IDENTITY_MISSING_ID');
			return {
				externalId: j.id,
				displayName: j.display_name || j.id,
				username: j.id,
				profileUrl: j.external_urls?.spotify ?? null,
				avatarUrl: j.images?.[0]?.url ?? null,
				tokens,
				verificationMethod: 'oauth2',
			};
		}
		case 'twitch': {
			const res = await fetchFn('https://api.twitch.tv/helix/users', {
				headers: {...bearer, 'Client-Id': creds.clientId ?? ''},
			});
			if (!res.ok) throw new Error('IDENTITY_FETCH_FAILED');
			const j = (await res.json()) as {
				data?: Array<{id?: string; login?: string; display_name?: string; profile_image_url?: string}>;
			};
			const u = j.data?.[0];
			if (!u?.id || !u.login) throw new Error('IDENTITY_MISSING_ID');
			return {
				externalId: u.id,
				displayName: u.display_name || u.login,
				username: u.login,
				profileUrl: `https://www.twitch.tv/${encodeURIComponent(u.login)}`,
				avatarUrl: u.profile_image_url ?? null,
				tokens,
				verificationMethod: 'oauth2',
			};
		}
		case 'youtube': {
			const res = await fetchFn('https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true', {
				headers: bearer,
			});
			if (!res.ok) throw new Error('IDENTITY_FETCH_FAILED');
			const j = (await res.json()) as {
				items?: Array<{
					id?: string;
					snippet?: {
						title?: string;
						customUrl?: string;
						thumbnails?: {default?: {url?: string}};
					};
				}>;
			};
			const ch = j.items?.[0];
			if (!ch?.id) throw new Error('NO_YOUTUBE_CHANNEL');
			const customUrl = ch.snippet?.customUrl?.trim() || null;
			return {
				externalId: ch.id,
				displayName: ch.snippet?.title || customUrl || ch.id,
				username: customUrl,
				profileUrl: customUrl
					? `https://www.youtube.com/${customUrl.startsWith('@') ? customUrl : `@${customUrl}`}`
					: `https://www.youtube.com/channel/${encodeURIComponent(ch.id)}`,
				avatarUrl: ch.snippet?.thumbnails?.default?.url ?? null,
				tokens,
				verificationMethod: 'oauth2',
			};
		}
		case 'github': {
			const res = await fetchFn('https://api.github.com/user', {headers: bearer});
			if (!res.ok) throw new Error('IDENTITY_FETCH_FAILED');
			const j = (await res.json()) as {
				id?: number;
				login?: string;
				name?: string | null;
				html_url?: string;
				avatar_url?: string;
			};
			if (!j.id || !j.login) throw new Error('IDENTITY_MISSING_ID');
			return {
				externalId: String(j.id),
				displayName: j.name || j.login,
				username: j.login,
				profileUrl: j.html_url ?? `https://github.com/${encodeURIComponent(j.login)}`,
				avatarUrl: j.avatar_url ?? null,
				tokens,
				verificationMethod: 'oauth2',
			};
		}
		case 'reddit': {
			const res = await fetchFn('https://oauth.reddit.com/api/v1/me', {headers: bearer});
			if (!res.ok) throw new Error('IDENTITY_FETCH_FAILED');
			const j = (await res.json()) as {id?: string; name?: string; icon_img?: string};
			if (!j.id || !j.name) throw new Error('IDENTITY_MISSING_ID');
			const avatar = j.icon_img ? j.icon_img.split('?')[0] : null;
			return {
				externalId: j.id,
				displayName: `u/${j.name}`,
				username: j.name,
				profileUrl: `https://www.reddit.com/user/${encodeURIComponent(j.name)}`,
				avatarUrl: avatar && /^https:\/\//.test(avatar) ? avatar : null,
				tokens,
				verificationMethod: 'oauth2',
			};
		}
		case 'roblox': {
			const res = await fetchFn('https://apis.roblox.com/oauth/v1/userinfo', {headers: bearer});
			if (!res.ok) throw new Error('IDENTITY_FETCH_FAILED');
			const j = (await res.json()) as {
				sub?: string;
				preferred_username?: string;
				nickname?: string;
				picture?: string;
				profile?: string;
			};
			if (!j.sub) throw new Error('IDENTITY_MISSING_ID');
			return {
				externalId: j.sub,
				displayName: j.nickname || j.preferred_username || `Roblox ${j.sub}`,
				username: j.preferred_username ?? null,
				profileUrl: j.profile ?? `https://www.roblox.com/users/${encodeURIComponent(j.sub)}/profile`,
				avatarUrl: j.picture ?? null,
				tokens,
				verificationMethod: 'oauth2',
			};
		}
		case 'battlenet': {
			const res = await fetchFn('https://oauth.battle.net/userinfo', {headers: bearer});
			if (!res.ok) throw new Error('IDENTITY_FETCH_FAILED');
			const j = (await res.json()) as {sub?: string; id?: number; battletag?: string};
			const externalId = j.sub || (j.id != null ? String(j.id) : '');
			if (!externalId) throw new Error('IDENTITY_MISSING_ID');
			return {
				externalId,
				displayName: j.battletag || externalId,
				username: j.battletag ?? null,
				profileUrl: null,
				avatarUrl: null,
				tokens,
				verificationMethod: 'oauth2',
			};
		}
		case 'epicgames': {
			const accountId = typeof rawTokenResponse.account_id === 'string' ? rawTokenResponse.account_id : '';
			if (!accountId) throw new Error('IDENTITY_MISSING_ID');
			const res = await fetchFn(
				`https://api.epicgames.dev/epic/id/v2/accounts?accountId=${encodeURIComponent(accountId)}`,
				{headers: bearer},
			);
			if (!res.ok) throw new Error('IDENTITY_FETCH_FAILED');
			const arr = (await res.json()) as Array<{accountId?: string; displayName?: string}>;
			const acct = arr[0];
			if (!acct?.accountId) throw new Error('IDENTITY_MISSING_ID');
			return {
				externalId: acct.accountId,
				displayName: acct.displayName || acct.accountId,
				username: acct.displayName ?? null,
				profileUrl: null,
				avatarUrl: null,
				tokens,
				verificationMethod: 'oauth2',
			};
		}
		case 'xbox': {
			const xblRes = await fetchFn('https://user.auth.xboxlive.com/user/authenticate', {
				method: 'POST',
				headers: {'Content-Type': 'application/json', Accept: 'application/json'},
				body: JSON.stringify({
					Properties: {
						AuthMethod: 'RPS',
						SiteName: 'user.auth.xboxlive.com',
						RpsTicket: `d=${tokens.accessToken}`,
					},
					RelyingParty: 'http://auth.xboxlive.com',
					TokenType: 'JWT',
				}),
			});
			if (!xblRes.ok) throw new Error('XBL_AUTH_FAILED');
			const xblJson = (await xblRes.json()) as {
				Token?: string;
				DisplayClaims?: {xui?: Array<{uhs?: string}>};
			};
			if (!xblJson.Token) throw new Error('XBL_TOKEN_MISSING');
			const xstsRes = await fetchFn('https://xsts.auth.xboxlive.com/xsts/authorize', {
				method: 'POST',
				headers: {'Content-Type': 'application/json', Accept: 'application/json'},
				body: JSON.stringify({
					Properties: {
						SandboxId: 'RETAIL',
						UserTokens: [xblJson.Token],
					},
					RelyingParty: 'http://xboxlive.com',
					TokenType: 'JWT',
				}),
			});
			if (!xstsRes.ok) throw new Error('XSTS_AUTH_FAILED');
			const xstsJson = (await xstsRes.json()) as {
				DisplayClaims?: {xui?: Array<{xid?: string; gtg?: string}>};
			};
			const claim = xstsJson.DisplayClaims?.xui?.[0];
			if (!claim?.xid || !claim.gtg) throw new Error('XBOX_IDENTITY_MISSING');
			return {
				externalId: claim.xid,
				displayName: claim.gtg,
				username: claim.gtg,
				profileUrl: `https://www.xbox.com/play/user/${encodeURIComponent(claim.gtg)}`,
				avatarUrl: null,
				tokens,
				verificationMethod: 'oauth2',
			};
		}
		case 'riotgames': {
			const res = await fetchFn('https://auth.riotgames.com/userinfo', {headers: bearer});
			if (!res.ok) throw new Error('IDENTITY_FETCH_FAILED');
			const j = (await res.json()) as {sub?: string; preferred_username?: string};
			if (!j.sub) throw new Error('IDENTITY_MISSING_ID');
			let displayName = j.preferred_username || `Riot ${j.sub.slice(0, 8)}`;
			let username: string | null = j.preferred_username ?? null;
			try {
				const acctRes = await fetchFn('https://americas.api.riotgames.com/riot/account/v1/accounts/me', {
					headers: bearer,
				});
				if (acctRes.ok) {
					const acct = (await acctRes.json()) as {gameName?: string; tagLine?: string};
					if (acct.gameName && acct.tagLine) {
						displayName = `${acct.gameName}#${acct.tagLine}`;
						username = displayName;
					}
				}
			} catch {
				// Optional Riot ID enrichment
			}
			return {
				externalId: j.sub,
				displayName,
				username,
				profileUrl: null,
				avatarUrl: null,
				tokens,
				verificationMethod: 'oauth2',
			};
		}
		default:
			throw new Error('UNSUPPORTED_PROVIDER');
	}
}

export async function handleIntegrationCallback(params: {
	providerId: string;
	searchParams: URLSearchParams;
	env?: NodeJS.ProcessEnv;
	adapter?: IntegrationsStoreAdapter;
	fetchFn?: typeof fetch;
}): Promise<
	| {ok: true; connection: PublicIntegrationView}
	| {ok: false; code: string; message: string; provider: IntegrationProviderId | null}
> {
	const env = params.env ?? process.env;
	const adapter = params.adapter ?? firebaseAdapter;
	const fetchFn = params.fetchFn ?? fetch;
	const meta = getProviderMeta(params.providerId);
	if (!meta) {
		return {ok: false, code: 'UNKNOWN_PROVIDER', message: 'Unknown integration provider.', provider: null};
	}

	const oauthErr = params.searchParams.get('error');
	if (oauthErr) {
		return {
			ok: false,
			code: 'AUTHORIZATION_DENIED',
			message: `${meta.name} authorization was cancelled or denied.`,
			provider: meta.id,
		};
	}

	const rawState =
		meta.authKind === 'openid2'
			? params.searchParams.get('sync_state') ?? ''
			: params.searchParams.get('state') ?? '';
	if (!rawState) {
		return {
			ok: false,
			code: 'MISSING_STATE',
			message: 'Missing OAuth state parameter. Please try connecting again.',
			provider: meta.id,
		};
	}
	const stateHash = sha256Hex(rawState);

	// Atomically consume the single-use pending state so replays fail immediately
	const consumed = await mutateStore(adapter, (doc) => {
		const st = doc.pendingOAuthStates[stateHash];
		if (!st) return null;
		delete doc.pendingOAuthStates[stateHash];
		if (st.provider !== meta.id || st.expiresAtMs <= Date.now()) {
			return null;
		}
		return st;
	});

	if (!consumed) {
		return {
			ok: false,
			code: 'INVALID_STATE',
			message: 'Connection session expired or was already used. Please start again.',
			provider: meta.id,
		};
	}

	let identity: VerifiedExternalIdentity;
	try {
		if (meta.id === 'steam') {
			const claimedId = params.searchParams.get('openid.claimed_id') ?? '';
			const returnTo = params.searchParams.get('openid.return_to') ?? '';
			const mode = params.searchParams.get('openid.mode') ?? '';
			if (mode !== 'id_res') {
				throw new Error('STEAM_OPENID_CANCELLED');
			}
			if (!returnTo || returnTo !== consumed.redirectUri) {
				throw new Error('STEAM_RETURN_TO_MISMATCH');
			}
			const idMatch = STEAM_CLAIMED_ID_RE.exec(claimedId);
			if (!idMatch?.[1] || !STEAM_ID64_RE.test(idMatch[1])) {
				throw new Error('STEAM_INVALID_CLAIMED_ID');
			}
			const steamId64 = idMatch[1];

			// Authoritative server-side verification against Steam OpenID check_authentication
			const verifyParams = new URLSearchParams();
			params.searchParams.forEach((value, key) => {
				if (key.startsWith('openid.')) {
					verifyParams.set(key, value);
				}
			});
			verifyParams.set('openid.mode', 'check_authentication');
			const checkRes = await fetchFn('https://steamcommunity.com/openid/login', {
				method: 'POST',
				headers: {'Content-Type': 'application/x-www-form-urlencoded'},
				body: verifyParams.toString(),
			});
			if (!checkRes.ok) {
				throw new Error('STEAM_CHECK_FAILED');
			}
			const checkBody = await checkRes.text();
			if (!/(^|\r?\n)is_valid\s*:\s*true(\r?\n|$)/.test(checkBody)) {
				throw new Error('STEAM_SIGNATURE_INVALID');
			}
			const profile = await fetchSteamProfile(steamId64, env, fetchFn);
			identity = {
				externalId: steamId64,
				displayName: profile.displayName,
				username: steamId64,
				profileUrl: `https://steamcommunity.com/profiles/${steamId64}`,
				avatarUrl: profile.avatarUrl,
				tokens: null,
				verificationMethod: 'openid2',
			};
		} else {
			const code = params.searchParams.get('code') ?? '';
			if (!code) {
				throw new Error('MISSING_AUTH_CODE');
			}
			const exchanged = await exchangeOAuthCode({
				provider: meta.id,
				code,
				redirectUri: consumed.redirectUri,
				codeVerifier: consumed.codeVerifier,
				env,
				fetchFn,
			});
			identity = await fetchOAuthIdentity({
				provider: meta.id,
				tokens: exchanged.tokens,
				rawTokenResponse: exchanged.raw,
				env,
				fetchFn,
			});
		}
	} catch (error) {
		const reason = error instanceof Error ? error.message : 'verification_failed';
		Logger.warn({provider: meta.id, reason}, '[SYNC Integrations] Callback verification failed');
		await mutateStore(adapter, (doc) => {
			appendAudit(doc, {
				action: 'connection_failed',
				userId: consumed.userId,
				provider: meta.id,
				reason,
			});
		});
		const message =
			reason === 'NO_YOUTUBE_CHANNEL'
				? 'No YouTube channel was found on that Google account.'
				: `${meta.name} verification failed. Please try again.`;
		return {ok: false, code: reason, message, provider: meta.id};
	}

	const acctKey = providerAccountKey(meta.id, identity.externalId);
	const saveResult = await mutateStore(adapter, (doc) => {
		const existingOwner = doc.ownerByProviderAccount[acctKey];
		if (existingOwner && existingOwner !== consumed.userId) {
			appendAudit(doc, {
				action: 'connection_failed',
				userId: consumed.userId,
				provider: meta.id,
				reason: 'account_already_linked',
			});
			return {ok: false as const, code: 'ACCOUNT_ALREADY_LINKED'};
		}

		const userMap = (doc.connectionsByUser[consumed.userId] ??= {});
		const existingRecord = Object.values(userMap).find(
			(rec) => rec.provider === meta.id && rec.externalId.toLowerCase() === identity.externalId.toLowerCase(),
		);
		if (!existingRecord && Object.keys(userMap).length >= MAX_CONNECTIONS_PER_USER) {
			return {ok: false as const, code: 'CONNECTION_LIMIT_REACHED'};
		}

		const nowIso = new Date().toISOString();
		const connectionId = existingRecord?.connectionId ?? crypto.randomUUID();
		const encryptedTokens = identity.tokens ? encryptIntegrationTokens(identity.tokens, env) : null;
		const record: IntegrationRecord = {
			connectionId,
			userId: consumed.userId,
			provider: meta.id,
			externalId: identity.externalId,
			displayName: identity.displayName.slice(0, 120),
			username: identity.username ? identity.username.slice(0, 120) : null,
			profileUrl: identity.profileUrl,
			avatarUrl: identity.avatarUrl,
			verified: true,
			verificationMethod: identity.verificationMethod,
			visibility: existingRecord?.visibility ?? 'everyone',
			status: 'connected',
			connectedAt: existingRecord?.connectedAt ?? nowIso,
			updatedAt: nowIso,
			lastVerifiedAt: nowIso,
			tokenExpiresAt: identity.tokens?.expiresAtIso ?? null,
			encryptedTokens,
		};
		userMap[connectionId] = record;
		doc.ownerByProviderAccount[acctKey] = consumed.userId;
		appendAudit(doc, {
			action: 'connected',
			userId: consumed.userId,
			provider: meta.id,
		});
		return {ok: true as const, connection: toPublicView(record)};
	});

	if (!saveResult.ok) {
		return {
			ok: false,
			code: saveResult.code,
			message:
				saveResult.code === 'ACCOUNT_ALREADY_LINKED'
					? `That ${meta.name} account is already linked to another SYNC account.`
					: 'You have reached the maximum number of linked connections.',
			provider: meta.id,
		};
	}

	return {ok: true, connection: saveResult.connection};
}

export async function createDomainVerificationChallenge(params: {
	userId: string;
	domain: string;
	adapter?: IntegrationsStoreAdapter;
	bypassRateLimit?: boolean;
}): Promise<
	| {
			ok: true;
			challenge_id: string;
			domain: string;
			token: string;
			dns_host: string;
			dns_value: string;
			well_known_url: string;
			expires_at: string;
	  }
	| {ok: false; status: number; code: string; message: string}
> {
	const adapter = params.adapter ?? firebaseAdapter;
	const normalized = normalizeDomainName(params.domain);
	if (!normalized) {
		return {
			ok: false,
			status: 400,
			code: 'INVALID_DOMAIN',
			message: 'Enter a valid public domain name (for example, example.com).',
		};
	}
	if (!params.bypassRateLimit && !checkRateLimit(`domain:${params.userId}`, MAX_DOMAIN_CHECKS_PER_WINDOW)) {
		return {
			ok: false,
			status: 429,
			code: 'RATE_LIMITED',
			message: 'Too many domain verification attempts. Please wait a minute and try again.',
		};
	}

	const nowMs = Date.now();
	const expiresAtMs = nowMs + DOMAIN_CHALLENGE_TTL_MS;
	const challengeId = crypto.randomUUID();
	const token = crypto.randomBytes(24).toString('hex');

	const res = await mutateStore(adapter, (doc) => {
		const owner = doc.ownerByVerifiedDomain[normalized];
		if (owner && owner !== params.userId) {
			return {ok: false as const, code: 'DOMAIN_ALREADY_CLAIMED'};
		}
		doc.pendingDomainChallenges[challengeId] = {
			challengeId,
			userId: params.userId,
			domain: normalized,
			token,
			createdAtMs: nowMs,
			expiresAtMs,
		};
		appendAudit(doc, {
			action: 'domain_challenge_created',
			userId: params.userId,
			provider: 'domain',
		});
		return {ok: true as const};
	});

	if (!res.ok) {
		return {
			ok: false,
			status: 409,
			code: 'DOMAIN_ALREADY_CLAIMED',
			message: 'This domain is already verified by another SYNC account.',
		};
	}

	return {
		ok: true,
		challenge_id: challengeId,
		domain: normalized,
		token,
		dns_host: `${SYNC_DOMAIN_TXT_PREFIX}${normalized}`,
		dns_value: `${SYNC_DOMAIN_TXT_VALUE_PREFIX}${token}`,
		well_known_url: `https://${normalized}${SYNC_DOMAIN_WELL_KNOWN_PATH}`,
		expires_at: new Date(expiresAtMs).toISOString(),
	};
}

export async function verifyDomainChallenge(params: {
	userId: string;
	challengeId: string;
	visibility?: IntegrationVisibility;
	adapter?: IntegrationsStoreAdapter;
	deps?: DomainVerificationDeps;
	bypassRateLimit?: boolean;
}): Promise<
	| {ok: true; connection: PublicIntegrationView; method: 'dns_txt' | 'well_known'; detail: string}
	| {ok: false; status: number; code: string; message: string; reason?: string}
> {
	const adapter = params.adapter ?? firebaseAdapter;
	if (!params.bypassRateLimit && !checkRateLimit(`domain-verify:${params.userId}`, MAX_DOMAIN_CHECKS_PER_WINDOW)) {
		return {
			ok: false,
			status: 429,
			code: 'RATE_LIMITED',
			message: 'Too many verification checks. Please wait a minute and retry.',
		};
	}

	const {doc: readDoc} = await adapter.read();
	const challenge = readDoc.pendingDomainChallenges[params.challengeId];
	if (!challenge || challenge.userId !== params.userId) {
		return {
			ok: false,
			status: 404,
			code: 'CHALLENGE_NOT_FOUND',
			message: 'Domain verification challenge not found or expired. Start a new challenge.',
		};
	}
	if (challenge.expiresAtMs <= Date.now()) {
		await mutateStore(adapter, (doc) => {
			delete doc.pendingDomainChallenges[params.challengeId];
		});
		return {
			ok: false,
			status: 410,
			code: 'CHALLENGE_EXPIRED',
			message: 'Domain verification challenge expired. Generate a new token and retry.',
		};
	}
	const owner = readDoc.ownerByVerifiedDomain[challenge.domain];
	if (owner && owner !== params.userId) {
		return {
			ok: false,
			status: 409,
			code: 'DOMAIN_ALREADY_CLAIMED',
			message: 'This domain is already verified by another SYNC account.',
		};
	}

	const check = await verifySyncDomainOwnership({
		domain: challenge.domain,
		token: challenge.token,
		deps: params.deps,
	});
	if (!check.verified || !check.method) {
		await mutateStore(adapter, (doc) => {
			appendAudit(doc, {
				action: 'domain_verify_failed',
				userId: params.userId,
				provider: 'domain',
				reason: check.reason,
			});
		});
		return {
			ok: false,
			status: 400,
			code: 'DOMAIN_VERIFICATION_FAILED',
			reason: check.reason,
			message: check.detail,
		};
	}

	const saved = await mutateStore(adapter, (doc) => {
		const latestOwner = doc.ownerByVerifiedDomain[challenge.domain];
		if (latestOwner && latestOwner !== params.userId) {
			return {ok: false as const, code: 'DOMAIN_ALREADY_CLAIMED'};
		}
		const userMap = (doc.connectionsByUser[params.userId] ??= {});
		const existing = Object.values(userMap).find(
			(r) => r.provider === 'domain' && r.externalId === challenge.domain,
		);
		if (!existing && Object.keys(userMap).length >= MAX_CONNECTIONS_PER_USER) {
			return {ok: false as const, code: 'CONNECTION_LIMIT_REACHED'};
		}
		const nowIso = new Date().toISOString();
		const connectionId = existing?.connectionId ?? crypto.randomUUID();
		const record: IntegrationRecord = {
			connectionId,
			userId: params.userId,
			provider: 'domain',
			externalId: challenge.domain,
			displayName: challenge.domain,
			username: challenge.domain,
			profileUrl: `https://${challenge.domain}`,
			avatarUrl: null,
			verified: true,
			verificationMethod: check.method,
			visibility: params.visibility ?? existing?.visibility ?? 'everyone',
			status: 'connected',
			connectedAt: existing?.connectedAt ?? nowIso,
			updatedAt: nowIso,
			lastVerifiedAt: nowIso,
			tokenExpiresAt: null,
			encryptedTokens: null,
		};
		userMap[connectionId] = record;
		doc.ownerByVerifiedDomain[challenge.domain] = params.userId;
		doc.ownerByProviderAccount[providerAccountKey('domain', challenge.domain)] = params.userId;
		delete doc.pendingDomainChallenges[params.challengeId];
		appendAudit(doc, {
			action: 'domain_verified',
			userId: params.userId,
			provider: 'domain',
		});
		return {ok: true as const, connection: toPublicView(record)};
	});

	if (!saved.ok) {
		return {
			ok: false,
			status: saved.code === 'DOMAIN_ALREADY_CLAIMED' ? 409 : 400,
			code: saved.code,
			message:
				saved.code === 'DOMAIN_ALREADY_CLAIMED'
					? 'This domain is already verified by another SYNC account.'
					: 'Maximum connection limit reached.',
		};
	}

	return {ok: true, connection: saved.connection, method: check.method, detail: check.detail};
}

export async function updateUserIntegrationVisibility(params: {
	userId: string;
	connectionId: string;
	visibility: IntegrationVisibility;
	adapter?: IntegrationsStoreAdapter;
}): Promise<{ok: true; connection: PublicIntegrationView} | {ok: false; status: number; code: string; message: string}> {
	const adapter = params.adapter ?? firebaseAdapter;
	if (!['everyone', 'friends', 'mutual_guilds'].includes(params.visibility)) {
		return {ok: false, status: 400, code: 'INVALID_VISIBILITY', message: 'Invalid visibility level.'};
	}
	return mutateStore(adapter, (doc) => {
		const userMap = doc.connectionsByUser[params.userId];
		const rec = userMap?.[params.connectionId];
		if (!rec) {
			return {ok: false as const, status: 404, code: 'CONNECTION_NOT_FOUND', message: 'Connection not found.'};
		}
		rec.visibility = params.visibility;
		rec.updatedAt = new Date().toISOString();
		appendAudit(doc, {action: 'visibility_updated', userId: params.userId, provider: rec.provider});
		return {ok: true as const, connection: toPublicView(rec)};
	});
}

export async function deleteUserIntegration(params: {
	userId: string;
	connectionId: string;
	adapter?: IntegrationsStoreAdapter;
}): Promise<{ok: true} | {ok: false; status: number; code: string; message: string}> {
	const adapter = params.adapter ?? firebaseAdapter;
	return mutateStore(adapter, (doc) => {
		const userMap = doc.connectionsByUser[params.userId];
		const rec = userMap?.[params.connectionId];
		if (!rec) {
			return {ok: false as const, status: 404, code: 'CONNECTION_NOT_FOUND', message: 'Connection not found.'};
		}
		delete userMap[params.connectionId];
		const acctKey = providerAccountKey(rec.provider, rec.externalId);
		if (doc.ownerByProviderAccount[acctKey] === params.userId) {
			delete doc.ownerByProviderAccount[acctKey];
		}
		if (rec.provider === 'domain' && doc.ownerByVerifiedDomain[rec.externalId] === params.userId) {
			delete doc.ownerByVerifiedDomain[rec.externalId];
		}
		appendAudit(doc, {action: 'disconnected', userId: params.userId, provider: rec.provider});
		return {ok: true as const};
	});
}

export async function claimVerifiedDomainForUser(
	userId: string,
	rawDomain: string,
	adapter: IntegrationsStoreAdapter = firebaseAdapter,
): Promise<boolean> {
	const domain = normalizeDomainName(rawDomain);
	if (!domain) return false;
	return mutateStore(adapter, (doc) => {
		const owner = doc.ownerByVerifiedDomain[domain];
		if (owner && owner !== userId) return false;
		doc.ownerByVerifiedDomain[domain] = userId;
		return true;
	});
}

export async function isVerifiedDomainClaimedByOther(
	userId: string,
	rawDomain: string,
	adapter: IntegrationsStoreAdapter = firebaseAdapter,
): Promise<boolean> {
	const domain = normalizeDomainName(rawDomain);
	if (!domain) return false;
	const {doc} = await adapter.read();
	const owner = doc.ownerByVerifiedDomain[domain];
	return Boolean(owner && owner !== userId);
}

export async function releaseVerifiedDomainForUser(
	userId: string,
	rawDomain: string,
	adapter: IntegrationsStoreAdapter = firebaseAdapter,
): Promise<void> {
	const domain = normalizeDomainName(rawDomain);
	if (!domain) return;
	await mutateStore(adapter, (doc) => {
		if (doc.ownerByVerifiedDomain[domain] === userId) {
			delete doc.ownerByVerifiedDomain[domain];
		}
	});
}

/** Refreshes an expired OAuth 2.0 access token when a refresh token is stored securely. */
export async function refreshIntegrationTokenIfNeeded(params: {
	userId: string;
	connectionId: string;
	env?: NodeJS.ProcessEnv;
	adapter?: IntegrationsStoreAdapter;
	fetchFn?: typeof fetch;
}): Promise<boolean> {
	const env = params.env ?? process.env;
	const adapter = params.adapter ?? firebaseAdapter;
	const fetchFn = params.fetchFn ?? fetch;
	const {doc} = await adapter.read();
	const rec = doc.connectionsByUser[params.userId]?.[params.connectionId];
	if (!rec || !rec.encryptedTokens) return false;
	const endpoints = getOAuthEndpoints(rec.provider);
	const creds = getProviderEnvCredentials(rec.provider, env);
	if (!endpoints || !creds.clientId || !creds.clientSecret) return false;
	const tokens = decryptIntegrationTokens(rec.encryptedTokens, env);
	if (!tokens?.refreshToken) return false;

	const form = new URLSearchParams();
	form.set('grant_type', 'refresh_token');
	form.set('refresh_token', tokens.refreshToken);
	const headers: Record<string, string> = {
		'Content-Type': 'application/x-www-form-urlencoded',
		Accept: 'application/json',
	};
	if (endpoints.tokenAuthStyle === 'basic') {
		headers.Authorization = `Basic ${Buffer.from(`${creds.clientId}:${creds.clientSecret}`).toString('base64')}`;
	} else {
		form.set('client_id', creds.clientId);
		form.set('client_secret', creds.clientSecret);
	}
	try {
		const res = await fetchFn(endpoints.tokenUrl, {method: 'POST', headers, body: form.toString()});
		if (!res.ok) {
			await mutateStore(adapter, (d) => {
				const target = d.connectionsByUser[params.userId]?.[params.connectionId];
				if (target) target.status = 'expired';
			});
			return false;
		}
		const raw = (await res.json()) as Record<string, unknown>;
		const nextAccess = typeof raw.access_token === 'string' ? raw.access_token : '';
		if (!nextAccess) return false;
		const expiresIn = typeof raw.expires_in === 'number' && Number.isFinite(raw.expires_in) ? raw.expires_in : null;
		const nextTokens: OAuthTokenPayload = {
			accessToken: nextAccess,
			refreshToken: typeof raw.refresh_token === 'string' ? raw.refresh_token : tokens.refreshToken,
			tokenType: typeof raw.token_type === 'string' ? raw.token_type : tokens.tokenType,
			scope: typeof raw.scope === 'string' ? raw.scope : tokens.scope,
			expiresAtIso: expiresIn ? new Date(Date.now() + expiresIn * 1000).toISOString() : null,
		};
		await mutateStore(adapter, (d) => {
			const target = d.connectionsByUser[params.userId]?.[params.connectionId];
			if (!target) return;
			target.encryptedTokens = encryptIntegrationTokens(nextTokens, env);
			target.tokenExpiresAt = nextTokens.expiresAtIso ?? null;
			target.status = 'connected';
			target.updatedAt = new Date().toISOString();
			appendAudit(d, {action: 'token_refreshed', userId: params.userId, provider: target.provider});
		});
		return true;
	} catch {
		return false;
	}
}

export function resetIntegrationsTestState(): void {
	inMemoryFallback.doc = emptyDoc();
	inMemoryFallback.etag = 'mem-0';
	rateBuckets.clear();
}
