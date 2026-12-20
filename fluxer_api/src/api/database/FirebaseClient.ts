// SPDX-License-Identifier: AGPL-3.0-or-later

import crypto from 'node:crypto';
import {Logger} from '@app/api/Logger';

export class FirebaseCasConflictError extends Error {
	constructor(message = 'Firebase CAS precondition failed.') {
		super(message);
		this.name = 'FirebaseCasConflictError';
	}
}

export class FirebaseError extends Error {
	readonly status: number;
	readonly code: string;

	constructor(message: string, status: number, code = 'firebase_error') {
		super(message);
		this.name = 'FirebaseError';
		this.status = status;
		this.code = code;
	}
}

export interface FirebaseServiceAccount {
	projectId?: string;
	clientEmail: string;
	privateKey: string;
	tokenUri: string;
}

export type FirebaseBackendConfig =
	| {
			mode: 'rtdb';
			databaseUrl: string;
			databaseSecret: string | null;
			serviceAccount: FirebaseServiceAccount | null;
			prefix: string;
	  }
	| {
			mode: 'firestore';
			projectId: string;
			firestoreBaseUrl: string;
			serviceAccount: FirebaseServiceAccount | null;
			prefix: string;
	  };

export interface FirebaseRemoteReadResult {
	statusCode: 200 | 304 | 404;
	rawJson: string | null;
	etag: string | null;
}

function normalizePrivateKey(raw: string): string {
	const trimmed = raw.trim().replace(/^"(.*)"$/s, '$1');
	return trimmed.replace(/\\n/g, '\n');
}

function parseServiceAccountFromJson(raw: string): FirebaseServiceAccount | null {
	const trimmed = raw.trim();
	if (!trimmed) return null;
	let parsedText = trimmed;
	if (!trimmed.startsWith('{')) {
		try {
			const decoded = Buffer.from(trimmed, 'base64').toString('utf8');
			if (decoded.trim().startsWith('{')) {
				parsedText = decoded;
			}
		} catch {
			return null;
		}
	}
	try {
		const data = JSON.parse(parsedText) as Record<string, unknown>;
		const clientEmail = typeof data.client_email === 'string' ? data.client_email.trim() : '';
		const privateKey = typeof data.private_key === 'string' ? normalizePrivateKey(data.private_key) : '';
		if (!clientEmail || !privateKey) return null;
		const projectId = typeof data.project_id === 'string' ? data.project_id.trim() : undefined;
		const tokenUri =
			typeof data.token_uri === 'string' && data.token_uri.trim()
				? data.token_uri.trim()
				: 'https://oauth2.googleapis.com/token';
		return {projectId, clientEmail, privateKey, tokenUri};
	} catch (err) {
		Logger.warn({err}, '[SYNC Firebase] Failed to parse FIREBASE_SERVICE_ACCOUNT_JSON');
		return null;
	}
}

export function resolveFirebaseServiceAccount(): FirebaseServiceAccount | null {
	const jsonCandidates = [
		process.env.FIREBASE_SERVICE_ACCOUNT_JSON,
		process.env.FLUXER_FIREBASE_SERVICE_ACCOUNT_JSON,
		process.env.GOOGLE_SERVICE_ACCOUNT_JSON,
		process.env.FIREBASE_SERVICE_ACCOUNT,
	];
	for (const candidate of jsonCandidates) {
		if (candidate?.trim()) {
			const parsed = parseServiceAccountFromJson(candidate);
			if (parsed) return parsed;
		}
	}

	const clientEmail = (
		process.env.FIREBASE_CLIENT_EMAIL ||
		process.env.FLUXER_FIREBASE_CLIENT_EMAIL ||
		''
	).trim();
	const rawKey = (
		process.env.FIREBASE_PRIVATE_KEY ||
		process.env.FLUXER_FIREBASE_PRIVATE_KEY ||
		''
	).trim();
	if (clientEmail && rawKey) {
		const projectId = (
			process.env.FIREBASE_PROJECT_ID ||
			process.env.FLUXER_FIREBASE_PROJECT_ID ||
			process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID ||
			process.env.GOOGLE_CLOUD_PROJECT ||
			''
		).trim();
		const tokenUri = (process.env.FIREBASE_TOKEN_URI || 'https://oauth2.googleapis.com/token').trim();
		return {
			projectId: projectId || undefined,
			clientEmail,
			privateKey: normalizePrivateKey(rawKey),
			tokenUri,
		};
	}
	return null;
}

export function resolveFirebaseBackendConfig(): FirebaseBackendConfig | null {
	const rawDbUrl = (
		process.env.FIREBASE_DATABASE_URL ||
		process.env.FLUXER_FIREBASE_DATABASE_URL ||
		process.env.SYNC_FIREBASE_DATABASE_URL ||
		process.env.NEXT_PUBLIC_FIREBASE_DATABASE_URL ||
		''
	)
		.trim()
		.replace(/\/+$/, '');
	const serviceAccount = resolveFirebaseServiceAccount();
	const prefix = (process.env.SYNC_FIREBASE_PREFIX || '_sync').trim().replace(/^\/+|\/+$/g, '') || '_sync';

	if (rawDbUrl) {
		const databaseSecret = (
			process.env.FIREBASE_DATABASE_SECRET ||
			process.env.FLUXER_FIREBASE_DATABASE_SECRET ||
			process.env.FIREBASE_AUTH_SECRET ||
			''
		).trim();
		return {
			mode: 'rtdb',
			databaseUrl: rawDbUrl,
			databaseSecret: databaseSecret || null,
			serviceAccount,
			prefix,
		};
	}

	const projectId = (
		process.env.FIREBASE_PROJECT_ID ||
		process.env.FLUXER_FIREBASE_PROJECT_ID ||
		process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID ||
		process.env.GOOGLE_CLOUD_PROJECT ||
		serviceAccount?.projectId ||
		''
	).trim();

	if (projectId && (serviceAccount || process.env.FIREBASE_FIRESTORE_API_URL?.trim())) {
		const firestoreBaseUrl = (
			process.env.FIREBASE_FIRESTORE_API_URL || 'https://firestore.googleapis.com/v1'
		)
			.trim()
			.replace(/\/+$/, '');
		return {
			mode: 'firestore',
			projectId,
			firestoreBaseUrl,
			serviceAccount,
			prefix,
		};
	}

	return null;
}

export function resolveFirebaseProjectId(config?: FirebaseBackendConfig | null): string | null {
	const cfg = config ?? resolveFirebaseBackendConfig();
	const serviceAccount = cfg?.serviceAccount ?? resolveFirebaseServiceAccount();
	const explicit = (
		process.env.FIREBASE_PROJECT_ID ||
		process.env.FLUXER_FIREBASE_PROJECT_ID ||
		process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID ||
		process.env.GOOGLE_CLOUD_PROJECT ||
		serviceAccount?.projectId ||
		(cfg?.mode === 'firestore' ? cfg.projectId : '') ||
		''
	).trim();
	if (explicit) return explicit;
	if (cfg?.mode === 'rtdb') {
		try {
			const hostname = new URL(cfg.databaseUrl).hostname;
			const rtdbDefaultMatch = hostname.match(/^([a-z0-9-]+)-default-rtdb\.(?:firebaseio\.com|firebasedatabase\.app)$/i);
			if (rtdbDefaultMatch?.[1]) return rtdbDefaultMatch[1];
			const legacyMatch = hostname.match(/^([a-z0-9-]+)\.firebaseio\.com$/i);
			if (legacyMatch?.[1]) return legacyMatch[1];
		} catch {
			return null;
		}
	}
	return null;
}

export function isFirebaseConfigured(): boolean {
	return resolveFirebaseBackendConfig() !== null;
}

interface TokenCacheEntry {
	cacheKey: string;
	accessToken: string;
	expiresAtMs: number;
}

let cachedToken: TokenCacheEntry | null = null;
let inFlightToken: Promise<string> | null = null;

const FIREBASE_OAUTH_SCOPES = [
	'https://www.googleapis.com/auth/userinfo.email',
	'https://www.googleapis.com/auth/firebase.database',
	'https://www.googleapis.com/auth/datastore',
	'https://www.googleapis.com/auth/identitytoolkit',
];

async function getOAuthAccessToken(sa: FirebaseServiceAccount): Promise<string> {
	const cacheKey = `${sa.clientEmail}@${sa.tokenUri}|${FIREBASE_OAUTH_SCOPES.join(',')}`;
	if (cachedToken && cachedToken.cacheKey === cacheKey && Date.now() < cachedToken.expiresAtMs - 60_000) {
		return cachedToken.accessToken;
	}
	if (inFlightToken) {
		return inFlightToken;
	}

	inFlightToken = (async () => {
		const nowSec = Math.floor(Date.now() / 1000);
		const headerB64 = Buffer.from(JSON.stringify({alg: 'RS256', typ: 'JWT'}), 'utf8').toString('base64url');
		const claimB64 = Buffer.from(
			JSON.stringify({
				iss: sa.clientEmail,
				sub: sa.clientEmail,
				aud: sa.tokenUri,
				iat: nowSec,
				exp: nowSec + 3600,
				scope: FIREBASE_OAUTH_SCOPES.join(' '),
			}),
			'utf8',
		).toString('base64url');
		const unsigned = `${headerB64}.${claimB64}`;
		const sigB64 = crypto.createSign('RSA-SHA256').update(unsigned).sign(sa.privateKey).toString('base64url');
		const assertion = `${unsigned}.${sigB64}`;

		const body = new URLSearchParams({
			grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
			assertion,
		});
		const res = await fetch(sa.tokenUri, {
			method: 'POST',
			headers: {'content-type': 'application/x-www-form-urlencoded'},
			body: body.toString(),
		});
		const text = await res.text();
		if (!res.ok) {
			throw new FirebaseError(
				`Firebase OAuth2 token exchange failed (${res.status}): ${text}`,
				res.status,
				'oauth_failed',
			);
		}
		const parsed = JSON.parse(text) as {access_token?: string; expires_in?: number};
		if (!parsed.access_token) {
			throw new FirebaseError('Firebase OAuth2 response missing access_token', 500, 'oauth_invalid');
		}
		const ttlMs = Math.max(60, Number(parsed.expires_in) || 3600) * 1000;
		cachedToken = {
			cacheKey,
			accessToken: parsed.access_token,
			expiresAtMs: Date.now() + ttlMs,
		};
		return parsed.access_token;
	})().finally(() => {
		inFlightToken = null;
	});

	return inFlightToken;
}

export async function getFirebaseOAuthAccessToken(): Promise<string | null> {
	const sa = resolveFirebaseServiceAccount();
	if (!sa) return null;
	return getOAuthAccessToken(sa);
}

async function buildRtdbUrl(
	cfg: Extract<FirebaseBackendConfig, {mode: 'rtdb'}>,
	rtdbPath: string,
	queryParams?: Record<string, string>,
): Promise<string> {
	const url = new URL(`${cfg.databaseUrl}/${rtdbPath.replace(/^\/+/, '')}`);
	if (queryParams) {
		for (const [k, v] of Object.entries(queryParams)) {
			url.searchParams.set(k, v);
		}
	}
	if (cfg.serviceAccount) {
		const token = await getOAuthAccessToken(cfg.serviceAccount);
		url.searchParams.set('access_token', token);
	} else if (cfg.databaseSecret) {
		url.searchParams.set('auth', cfg.databaseSecret);
	}
	return url.toString();
}

function encodeTableSegment(name: string): string {
	return encodeURIComponent(name.replace(/[^A-Za-z0-9_-]/g, '_'));
}

async function rtdbReadJsonNode(
	cfg: Extract<FirebaseBackendConfig, {mode: 'rtdb'}>,
	rtdbPath: string,
	ifNoneMatch?: string | null,
): Promise<FirebaseRemoteReadResult> {
	const url = await buildRtdbUrl(cfg, rtdbPath);
	const headers: Record<string, string> = {'X-Firebase-ETag': 'true'};
	if (ifNoneMatch) {
		headers['If-None-Match'] = ifNoneMatch;
	}
	const res = await fetch(url, {method: 'GET', headers, signal: AbortSignal.timeout(4_500)});
	const etag = res.headers.get('etag');
	if (res.status === 304) {
		return {statusCode: 304, rawJson: null, etag: etag || ifNoneMatch || null};
	}
	const text = await res.text();
	if (res.status === 404) {
		return {statusCode: 404, rawJson: null, etag: etag || null};
	}
	if (!res.ok) {
		throw new FirebaseError(`Firebase RTDB GET ${rtdbPath} failed (${res.status}): ${text}`, res.status);
	}
	const trimmed = text.trim();
	if (!trimmed || trimmed === 'null') {
		return {statusCode: 404, rawJson: null, etag: etag || null};
	}
	const parsed = JSON.parse(trimmed) as {_json?: unknown} | string | null;
	if (parsed && typeof parsed === 'object' && typeof parsed._json === 'string') {
		return {statusCode: 200, rawJson: parsed._json, etag: etag || null};
	}
	return {statusCode: 200, rawJson: trimmed, etag: etag || null};
}

async function rtdbPutJsonNode(
	cfg: Extract<FirebaseBackendConfig, {mode: 'rtdb'}>,
	rtdbPath: string,
	rawJson: string,
	currentEtag: string | null,
): Promise<{etag: string | null}> {
	const url = await buildRtdbUrl(cfg, rtdbPath);
	const headers: Record<string, string> = {
		'content-type': 'application/json',
		'X-Firebase-ETag': 'true',
	};
	if (currentEtag) {
		headers['If-Match'] = currentEtag;
	}
	const res = await fetch(url, {
		method: 'PUT',
		headers,
		body: JSON.stringify({_json: rawJson}),
		signal: AbortSignal.timeout(4_500),
	});
	if (res.status === 412) {
		throw new FirebaseCasConflictError(`Firebase RTDB CAS mismatch on ${rtdbPath}`);
	}
	const text = await res.text();
	if (!res.ok) {
		throw new FirebaseError(`Firebase RTDB PUT ${rtdbPath} failed (${res.status}): ${text}`, res.status);
	}
	return {etag: res.headers.get('etag') || null};
}

async function firestoreHeaders(
	cfg: Extract<FirebaseBackendConfig, {mode: 'firestore'}>,
): Promise<Record<string, string>> {
	const headers: Record<string, string> = {'content-type': 'application/json'};
	if (cfg.serviceAccount) {
		const token = await getOAuthAccessToken(cfg.serviceAccount);
		headers['authorization'] = `Bearer ${token}`;
	}
	return headers;
}

function firestoreDocBase(cfg: Extract<FirebaseBackendConfig, {mode: 'firestore'}>): string {
	return `${cfg.firestoreBaseUrl}/projects/${encodeURIComponent(cfg.projectId)}/databases/(default)/documents`;
}

async function firestoreListCollectionIds(
	cfg: Extract<FirebaseBackendConfig, {mode: 'firestore'}>,
	collectionId: string,
): Promise<Array<string>> {
	const headers = await firestoreHeaders(cfg);
	const ids: Array<string> = [];
	let pageToken: string | undefined;
	for (let page = 0; page < 10; page++) {
		const url = new URL(`${firestoreDocBase(cfg)}/${encodeURIComponent(collectionId)}`);
		url.searchParams.set('pageSize', '300');
		url.searchParams.set('mask.fieldPaths', 'name');
		if (pageToken) {
			url.searchParams.set('pageToken', pageToken);
		}
		const res = await fetch(url.toString(), {method: 'GET', headers});
		if (res.status === 404) return ids;
		const text = await res.text();
		if (!res.ok) {
			throw new FirebaseError(
				`Firebase Firestore list ${collectionId} failed (${res.status}): ${text}`,
				res.status,
			);
		}
		const data = JSON.parse(text) as {documents?: Array<{name?: string}>; nextPageToken?: string};
		for (const doc of data.documents ?? []) {
			if (doc.name) {
				const lastSlash = doc.name.lastIndexOf('/');
				const rawId = lastSlash >= 0 ? doc.name.slice(lastSlash + 1) : doc.name;
				if (rawId) ids.push(decodeURIComponent(rawId));
			}
		}
		if (!data.nextPageToken) break;
		pageToken = data.nextPageToken;
	}
	return ids;
}

async function firestoreReadDoc(
	cfg: Extract<FirebaseBackendConfig, {mode: 'firestore'}>,
	collectionId: string,
	docId: string,
	ifNoneMatch?: string | null,
): Promise<FirebaseRemoteReadResult> {
	const headers = await firestoreHeaders(cfg);
	const url = `${firestoreDocBase(cfg)}/${encodeURIComponent(collectionId)}/${encodeURIComponent(docId)}`;
	const res = await fetch(url, {method: 'GET', headers, signal: AbortSignal.timeout(4_500)});
	if (res.status === 404) {
		return {statusCode: 404, rawJson: null, etag: null};
	}
	const text = await res.text();
	if (!res.ok) {
		throw new FirebaseError(
			`Firebase Firestore GET ${collectionId}/${docId} failed (${res.status}): ${text}`,
			res.status,
		);
	}
	const doc = JSON.parse(text) as {
		fields?: {json?: {stringValue?: string}};
		updateTime?: string;
	};
	const updateTime = doc.updateTime || null;
	if (ifNoneMatch && updateTime && updateTime === ifNoneMatch) {
		return {statusCode: 304, rawJson: null, etag: updateTime};
	}
	const rawJson = doc.fields?.json?.stringValue ?? null;
	if (rawJson === null) {
		return {statusCode: 404, rawJson: null, etag: updateTime};
	}
	return {statusCode: 200, rawJson, etag: updateTime};
}

async function firestorePutDoc(
	cfg: Extract<FirebaseBackendConfig, {mode: 'firestore'}>,
	collectionId: string,
	docId: string,
	rawJson: string,
	currentUpdateTime: string | null,
	skipPrecondition = false,
): Promise<{etag: string | null}> {
	const headers = await firestoreHeaders(cfg);
	const url = new URL(`${firestoreDocBase(cfg)}/${encodeURIComponent(collectionId)}/${encodeURIComponent(docId)}`);
	url.searchParams.set('updateMask.fieldPaths', 'json');
	if (!skipPrecondition) {
		if (currentUpdateTime) {
			url.searchParams.set('currentDocument.updateTime', currentUpdateTime);
		} else {
			url.searchParams.set('currentDocument.exists', 'false');
		}
	}
	const res = await fetch(url.toString(), {
		method: 'PATCH',
		headers,
		body: JSON.stringify({
			fields: {
				json: {stringValue: rawJson},
			},
		}),
	});
	const text = await res.text();
	if (res.status === 409 || res.status === 412 || (res.status === 400 && /FAILED_PRECONDITION|ALREADY_EXISTS|ABORTED/i.test(text))) {
		throw new FirebaseCasConflictError(`Firebase Firestore CAS conflict on ${collectionId}/${docId}`);
	}
	if (!res.ok) {
		throw new FirebaseError(
			`Firebase Firestore PATCH ${collectionId}/${docId} failed (${res.status}): ${text}`,
			res.status,
		);
	}
	const doc = JSON.parse(text) as {updateTime?: string};
	return {etag: doc.updateTime || null};
}

export async function listFirebaseTables(config?: FirebaseBackendConfig | null): Promise<Array<string>> {
	const cfg = config ?? resolveFirebaseBackendConfig();
	if (!cfg) return [];
	if (cfg.mode === 'rtdb') {
		const url = await buildRtdbUrl(cfg, `${cfg.prefix}_db/v1/tables.json`, {shallow: 'true'});
		const res = await fetch(url, {method: 'GET'});
		if (res.status === 404) return [];
		const text = await res.text();
		if (!res.ok) {
			throw new FirebaseError(`Firebase RTDB list tables failed (${res.status}): ${text}`, res.status);
		}
		const trimmed = text.trim();
		if (!trimmed || trimmed === 'null') return [];
		const map = JSON.parse(trimmed) as Record<string, unknown>;
		return Object.keys(map).filter((k) => Boolean(map[k]));
	}
	return firestoreListCollectionIds(cfg, `${cfg.prefix}_db_tables`);
}

export async function getFirebaseTable(
	tableName: string,
	ifNoneMatch?: string | null,
	config?: FirebaseBackendConfig | null,
): Promise<FirebaseRemoteReadResult> {
	const cfg = config ?? resolveFirebaseBackendConfig();
	if (!cfg) {
		return {statusCode: 404, rawJson: null, etag: null};
	}
	if (cfg.mode === 'rtdb') {
		return rtdbReadJsonNode(cfg, `${cfg.prefix}_db/v1/tables/${encodeTableSegment(tableName)}.json`, ifNoneMatch);
	}
	return firestoreReadDoc(cfg, `${cfg.prefix}_db_tables`, tableName, ifNoneMatch);
}

export async function putFirebaseTable(
	tableName: string,
	rawJson: string,
	currentEtag: string | null,
	config?: FirebaseBackendConfig | null,
): Promise<{etag: string | null}> {
	const cfg = config ?? resolveFirebaseBackendConfig();
	if (!cfg) {
		throw new FirebaseError('Firebase is not configured', 503, 'firebase_not_configured');
	}
	if (cfg.mode === 'rtdb') {
		return rtdbPutJsonNode(cfg, `${cfg.prefix}_db/v1/tables/${encodeTableSegment(tableName)}.json`, rawJson, currentEtag);
	}
	return firestorePutDoc(cfg, `${cfg.prefix}_db_tables`, tableName, rawJson, currentEtag);
}

export async function getFirebaseRealtime(
	ifNoneMatch?: string | null,
	config?: FirebaseBackendConfig | null,
): Promise<FirebaseRemoteReadResult> {
	const cfg = config ?? resolveFirebaseBackendConfig();
	if (!cfg) {
		return {statusCode: 404, rawJson: null, etag: null};
	}
	if (cfg.mode === 'rtdb') {
		return rtdbReadJsonNode(cfg, `${cfg.prefix}_rt/v1/state.json`, ifNoneMatch);
	}
	return firestoreReadDoc(cfg, `${cfg.prefix}_rt`, 'state', ifNoneMatch);
}

export async function putFirebaseRealtime(
	rawJson: string,
	currentEtag: string | null,
	config?: FirebaseBackendConfig | null,
): Promise<{etag: string | null}> {
	const cfg = config ?? resolveFirebaseBackendConfig();
	if (!cfg) {
		throw new FirebaseError('Firebase is not configured', 503, 'firebase_not_configured');
	}
	if (cfg.mode === 'rtdb') {
		return rtdbPutJsonNode(cfg, `${cfg.prefix}_rt/v1/state.json`, rawJson, currentEtag);
	}
	return firestorePutDoc(cfg, `${cfg.prefix}_rt`, 'state', rawJson, currentEtag);
}

interface StoredFirebaseMediaPayload {
	data: string;
	contentType: string;
	size: number;
}

export async function putFirebaseMedia(
	mediaId: string,
	bytes: Uint8Array,
	contentType: string,
	config?: FirebaseBackendConfig | null,
): Promise<void> {
	const cfg = config ?? resolveFirebaseBackendConfig();
	if (!cfg) {
		throw new FirebaseError('Firebase is not configured', 503, 'firebase_not_configured');
	}
	const payload: StoredFirebaseMediaPayload = {
		data: Buffer.from(bytes).toString('base64'),
		contentType: contentType || 'application/octet-stream',
		size: bytes.byteLength,
	};
	const encodedId = encodeTableSegment(mediaId);
	if (cfg.mode === 'rtdb') {
		await rtdbPutJsonNode(cfg, `${cfg.prefix}_media/v1/items/${encodedId}.json`, JSON.stringify(payload), null);
		return;
	}
	await firestorePutDoc(cfg, `${cfg.prefix}_media`, encodedId, JSON.stringify(payload), null, true);
}

export async function getFirebaseMedia(
	mediaId: string,
	config?: FirebaseBackendConfig | null,
): Promise<{buffer: Buffer; contentType: string} | null> {
	const cfg = config ?? resolveFirebaseBackendConfig();
	if (!cfg) return null;
	const encodedId = encodeTableSegment(mediaId);
	const res =
		cfg.mode === 'rtdb'
			? await rtdbReadJsonNode(cfg, `${cfg.prefix}_media/v1/items/${encodedId}.json`)
			: await firestoreReadDoc(cfg, `${cfg.prefix}_media`, encodedId);
	if (res.statusCode !== 200 || !res.rawJson) return null;
	const parsed = JSON.parse(res.rawJson) as Partial<StoredFirebaseMediaPayload>;
	if (typeof parsed.data !== 'string') return null;
	return {
		buffer: Buffer.from(parsed.data, 'base64'),
		contentType: typeof parsed.contentType === 'string' && parsed.contentType ? parsed.contentType : 'application/octet-stream',
	};
}

export async function deleteFirebaseMedia(
	mediaId: string,
	config?: FirebaseBackendConfig | null,
): Promise<void> {
	const cfg = config ?? resolveFirebaseBackendConfig();
	if (!cfg) return;
	const encodedId = encodeTableSegment(mediaId);
	if (cfg.mode === 'rtdb') {
		const url = await buildRtdbUrl(cfg, `${cfg.prefix}_media/v1/items/${encodedId}.json`);
		const res = await fetch(url, {method: 'DELETE'});
		if (!res.ok && res.status !== 404) {
			const text = await res.text().catch(() => '');
			throw new FirebaseError(`Firebase RTDB DELETE media ${encodedId} failed (${res.status}): ${text}`, res.status);
		}
		return;
	}
	const headers = await firestoreHeaders(cfg);
	const url = `${firestoreDocBase(cfg)}/${encodeURIComponent(`${cfg.prefix}_media`)}/${encodeURIComponent(encodedId)}`;
	const res = await fetch(url, {method: 'DELETE', headers});
	if (!res.ok && res.status !== 404) {
		const text = await res.text().catch(() => '');
		throw new FirebaseError(`Firebase Firestore DELETE media ${encodedId} failed (${res.status}): ${text}`, res.status);
	}
}
