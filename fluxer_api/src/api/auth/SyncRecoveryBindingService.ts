// SPDX-License-Identifier: AGPL-3.0-or-later

import crypto from 'node:crypto';
import {
	FirebaseCasConflictError,
	getFirebaseTable,
	isFirebaseConfigured,
	putFirebaseTable,
	resolveFirebaseProjectId,
} from '@app/api/database/FirebaseClient';
import {Logger} from '@app/api/Logger';
import {sha256Hex} from '@app/api/utils/SecretHash';
import {snowflakeToDate} from '@fluxer/snowflake/src/Snowflake';
import {createRemoteJWKSet, type JWTVerifyGetKey, jwtVerify} from 'jose';

export type RecoveryProviderSlug = 'google' | 'microsoft' | 'github';
export type FirebaseProviderId = 'google.com' | 'microsoft.com' | 'github.com';

const PROVIDER_ID_BY_SLUG: Record<RecoveryProviderSlug, FirebaseProviderId> = {
	google: 'google.com',
	microsoft: 'microsoft.com',
	github: 'github.com',
};

const SLUG_BY_PROVIDER_ID: Record<FirebaseProviderId, RecoveryProviderSlug> = {
	'google.com': 'google',
	'microsoft.com': 'microsoft',
	'github.com': 'github',
};

const FIREBASE_SECURETOKEN_JWKS_URL = new URL(
	'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com',
);

const TABLE_NAME = 'sync_recovery_bindings';
const MAX_CAS_RETRIES = 8;
const MAX_AUDIT_ENTRIES = 500;
const TX_TTL_MS = 10 * 60_000;
const RESET_TOKEN_TTL_MS = 5 * 60_000;
const RATE_WINDOW_MS = 30 * 60_000;
const MAX_START_PER_IP = 12;
const MAX_START_PER_HANDLE = 5;
const MAX_VERIFY_PER_IP = 15;

let cachedRemoteJwks: ReturnType<typeof createRemoteJWKSet> | null = null;
function getDefaultFirebaseJwks(): JWTVerifyGetKey {
	if (!cachedRemoteJwks) {
		cachedRemoteJwks = createRemoteJWKSet(FIREBASE_SECURETOKEN_JWKS_URL);
	}
	return cachedRemoteJwks;
}

export interface RecoveryProviderBinding {
	userId: string;
	provider: RecoveryProviderSlug;
	providerId: FirebaseProviderId;
	/** Immutable provider-scoped UID (Firebase `sub` / provider identity key) — primary binding identity. */
	providerSubject: string;
	/** Supporting metadata only — NEVER used for identity matching or account lookup. */
	providerEmail: string | null;
	emailVerified: boolean;
	linkedAt: string;
	updatedAt: string;
}

interface PendingRecoveryTransaction {
	txHash: string;
	userId: string | null;
	createdAtMs: number;
	expiresAtMs: number;
	verifiedAtMs: number | null;
	resetTokenHash: string | null;
	resetExpiresAtMs: number | null;
	consumed: boolean;
	attempts: number;
}

export type RecoveryAuditAction =
	| 'provider_linked'
	| 'provider_replaced'
	| 'provider_unlinked'
	| 'recovery_started'
	| 'recovery_verify_failed'
	| 'recovery_verified'
	| 'recovery_succeeded'
	| 'recovery_failed'
	| 'reminder_dismissed';

export interface RecoveryAuditEntry {
	at: string;
	action: RecoveryAuditAction;
	userId: string | null;
	provider: RecoveryProviderSlug | null;
	reason?: string;
}

interface RecoveryBindingsDoc {
	version: 1;
	rolloutCutoffIso: string;
	bindingsByUser: Record<string, RecoveryProviderBinding>;
	userByProviderKey: Record<string, string>;
	reminderDismissedByUser: Record<string, string>;
	consumedTokenHashes: Record<string, number>;
	pendingTransactions: Record<string, PendingRecoveryTransaction>;
	auditLog: Array<RecoveryAuditEntry>;
}

export interface RecoveryBindingsStoreAdapter {
	read(): Promise<{doc: RecoveryBindingsDoc; etag: string | null}>;
	write(doc: RecoveryBindingsDoc, etag: string | null): Promise<{etag: string | null}>;
}

export interface VerifiedFirebaseRecoveryIdentity {
	provider: RecoveryProviderSlug;
	providerId: FirebaseProviderId;
	providerSubject: string;
	providerEmail: string | null;
	emailVerified: boolean;
	tokenHash: string;
	expiresAtMs: number;
}

export interface FirebaseRecoveryRuntimeConfig {
	configured: boolean;
	projectId: string | null;
	authDomain: string | null;
	apiKey: string | null;
	providers: ReadonlyArray<RecoveryProviderSlug>;
	missingConfig: Array<string>;
}

export function resolveFirebaseRecoveryConfig(): FirebaseRecoveryRuntimeConfig {
	const projectId = (
		process.env.SYNC_FIREBASE_PROJECT_ID ||
		process.env.FIREBASE_PROJECT_ID ||
		process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID ||
		resolveFirebaseProjectId() ||
		''
	).trim();
	const apiKey = (
		process.env.SYNC_FIREBASE_WEB_API_KEY ||
		process.env.FIREBASE_WEB_API_KEY ||
		process.env.NEXT_PUBLIC_FIREBASE_API_KEY ||
		''
	).trim();
	const authDomain = (
		process.env.SYNC_FIREBASE_AUTH_DOMAIN ||
		process.env.FIREBASE_AUTH_DOMAIN ||
		process.env.NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN ||
		(projectId ? `${projectId}.firebaseapp.com` : '')
	).trim();

	const missingConfig: Array<string> = [];
	if (!projectId) missingConfig.push('FIREBASE_PROJECT_ID');
	if (!apiKey) missingConfig.push('SYNC_FIREBASE_WEB_API_KEY');
	if (!authDomain) missingConfig.push('SYNC_FIREBASE_AUTH_DOMAIN');

	return {
		configured: Boolean(projectId && apiKey && authDomain),
		projectId: projectId || null,
		authDomain: authDomain || null,
		apiKey: apiKey || null,
		providers: ['google', 'microsoft', 'github'],
		missingConfig,
	};
}

function getConfiguredCutoffIso(): string {
	const envCutoff = (process.env.SYNC_BINDING_REMINDER_CUTOFF || '').trim();
	if (envCutoff && !Number.isNaN(Date.parse(envCutoff))) {
		return new Date(envCutoff).toISOString();
	}
	return new Date().toISOString();
}

function emptyDoc(cutoffIso = getConfiguredCutoffIso()): RecoveryBindingsDoc {
	return {
		version: 1,
		rolloutCutoffIso: cutoffIso,
		bindingsByUser: {},
		userByProviderKey: {},
		reminderDismissedByUser: {},
		consumedTokenHashes: {},
		pendingTransactions: {},
		auditLog: [],
	};
}

function parseDoc(rawJson: string | null): RecoveryBindingsDoc {
	if (!rawJson) return emptyDoc();
	try {
		const parsed = JSON.parse(rawJson) as Partial<RecoveryBindingsDoc>;
		if (parsed && typeof parsed === 'object') {
			return {
				version: 1,
				rolloutCutoffIso:
					typeof parsed.rolloutCutoffIso === 'string' && !Number.isNaN(Date.parse(parsed.rolloutCutoffIso))
						? parsed.rolloutCutoffIso
						: getConfiguredCutoffIso(),
				bindingsByUser:
					parsed.bindingsByUser && typeof parsed.bindingsByUser === 'object' ? parsed.bindingsByUser : {},
				userByProviderKey:
					parsed.userByProviderKey && typeof parsed.userByProviderKey === 'object' ? parsed.userByProviderKey : {},
				reminderDismissedByUser:
					parsed.reminderDismissedByUser && typeof parsed.reminderDismissedByUser === 'object'
						? parsed.reminderDismissedByUser
						: {},
				consumedTokenHashes:
					parsed.consumedTokenHashes && typeof parsed.consumedTokenHashes === 'object'
						? parsed.consumedTokenHashes
						: {},
				pendingTransactions:
					parsed.pendingTransactions && typeof parsed.pendingTransactions === 'object'
						? parsed.pendingTransactions
						: {},
				auditLog: Array.isArray(parsed.auditLog) ? parsed.auditLog.slice(-MAX_AUDIT_ENTRIES) : [],
			};
		}
	} catch (error) {
		Logger.warn({error}, '[SYNC Recovery] Failed to parse sync_recovery_bindings; starting fresh');
	}
	return emptyDoc();
}

const inMemoryFallback = {
	doc: emptyDoc(),
	etag: 'mem-0',
};

const firebaseAdapter: RecoveryBindingsStoreAdapter = {
	async read() {
		if (!isFirebaseConfigured()) {
			return {doc: structuredClone(inMemoryFallback.doc), etag: inMemoryFallback.etag};
		}
		const res = await getFirebaseTable(TABLE_NAME);
		if (res.statusCode === 404 || !res.rawJson) {
			return {doc: emptyDoc(), etag: res.etag};
		}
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

function checkRateLimit(key: string, maxAttempts: number, windowMs = RATE_WINDOW_MS, now = Date.now()): boolean {
	const cur = rateBuckets.get(key);
	if (!cur || now >= cur.resetAt) {
		rateBuckets.set(key, {count: 1, resetAt: now + windowMs});
		if (rateBuckets.size > 5000) {
			for (const [k, v] of rateBuckets) {
				if (now >= v.resetAt) rateBuckets.delete(k);
			}
		}
		return true;
	}
	if (cur.count >= maxAttempts) return false;
	cur.count += 1;
	return true;
}

export function resetRecoveryBindingTestState(cutoffIso?: string): void {
	inMemoryFallback.doc = emptyDoc(cutoffIso);
	inMemoryFallback.etag = 'mem-0';
	rateBuckets.clear();
}

function pruneDoc(doc: RecoveryBindingsDoc, nowMs: number): void {
	for (const [tokenHash, expMs] of Object.entries(doc.consumedTokenHashes)) {
		if (typeof expMs !== 'number' || expMs <= nowMs) {
			delete doc.consumedTokenHashes[tokenHash];
		}
	}
	for (const [txKey, tx] of Object.entries(doc.pendingTransactions)) {
		if (!tx || tx.consumed || tx.expiresAtMs <= nowMs) {
			delete doc.pendingTransactions[txKey];
		}
	}
	if (doc.auditLog.length > MAX_AUDIT_ENTRIES) {
		doc.auditLog = doc.auditLog.slice(-MAX_AUDIT_ENTRIES);
	}
}

function pushAudit(
	doc: RecoveryBindingsDoc,
	action: RecoveryAuditAction,
	userId: string | null,
	provider: RecoveryProviderSlug | null,
	reason?: string,
): void {
	doc.auditLog.push({
		at: new Date().toISOString(),
		action,
		userId,
		provider,
		...(reason ? {reason} : {}),
	});
	if (doc.auditLog.length > MAX_AUDIT_ENTRIES) {
		doc.auditLog = doc.auditLog.slice(-MAX_AUDIT_ENTRIES);
	}
}

function providerKey(providerId: FirebaseProviderId, subject: string): string {
	return `${providerId}:${subject}`;
}

export function maskEmail(email: string | null): string | null {
	if (!email) return null;
	const at = email.indexOf('@');
	if (at <= 0) return '***';
	const local = email.slice(0, at);
	const domain = email.slice(at + 1);
	const visible = local.length <= 2 ? local.slice(0, 1) : local.slice(0, 2);
	return `${visible}***@${domain}`;
}

function isSupportedProviderId(value: unknown): value is FirebaseProviderId {
	return value === 'google.com' || value === 'microsoft.com' || value === 'github.com';
}

export async function verifyFirebaseIdToken(
	idToken: string,
	options?: {
		projectId?: string;
		jwks?: JWTVerifyGetKey;
		nowSec?: number;
	},
): Promise<{ok: true; identity: VerifiedFirebaseRecoveryIdentity} | {ok: false; code: string; message: string}> {
	if (typeof idToken !== 'string' || idToken.trim().length < 20) {
		return {ok: false, code: 'INVALID_ID_TOKEN', message: 'Invalid provider verification token.'};
	}
	const projectId = (options?.projectId ?? resolveFirebaseRecoveryConfig().projectId ?? '').trim();
	if (!projectId) {
		return {
			ok: false,
			code: 'FIREBASE_NOT_CONFIGURED',
			message: 'Account recovery provider verification is not configured on this server yet.',
		};
	}
	const nowSec = options?.nowSec ?? Math.floor(Date.now() / 1000);
	try {
		const {payload} = await jwtVerify(idToken.trim(), options?.jwks ?? getDefaultFirebaseJwks(), {
			algorithms: ['RS256'],
			issuer: `https://securetoken.google.com/${projectId}`,
			audience: projectId,
			currentDate: new Date(nowSec * 1000),
			clockTolerance: 10,
		});

		const sub = typeof payload.sub === 'string' ? payload.sub.trim() : '';
		if (!sub || sub.length > 128) {
			return {ok: false, code: 'MISSING_SUBJECT', message: 'Provider token is missing a valid subject identifier.'};
		}
		if (typeof payload.iat === 'number' && payload.iat > nowSec + 60) {
			return {ok: false, code: 'TOKEN_FROM_FUTURE', message: 'Provider verification token timestamp is invalid.'};
		}
		const authTime = typeof payload.auth_time === 'number' ? payload.auth_time : null;
		if (authTime !== null && authTime > nowSec + 60) {
			return {ok: false, code: 'INVALID_AUTH_TIME', message: 'Provider authentication timestamp is invalid.'};
		}
		if (typeof payload.exp !== 'number' || payload.exp <= nowSec) {
			return {ok: false, code: 'TOKEN_EXPIRED', message: 'Provider verification token has expired.'};
		}

		const fbClaim =
			payload.firebase && typeof payload.firebase === 'object'
				? (payload.firebase as {sign_in_provider?: unknown; identities?: Record<string, unknown>})
				: null;
		const signInProvider = fbClaim?.sign_in_provider;
		if (!isSupportedProviderId(signInProvider)) {
			return {
				ok: false,
				code: 'UNSUPPORTED_PROVIDER',
				message: 'Only Google, Microsoft, and GitHub accounts are supported for account recovery.',
			};
		}

		// Prefer the provider's own immutable identity ID inside firebase.identities when present,
		// scoped strictly under the provider ID (falling back to immutable Firebase UID `sub`).
		const rawIdentities = fbClaim?.identities?.[signInProvider];
		const providerOwnedId =
			Array.isArray(rawIdentities) && typeof rawIdentities[0] === 'string' && rawIdentities[0].trim().length > 0
				? rawIdentities[0].trim()
				: sub;
		const immutableSubject = `${sub}|${providerOwnedId}`;
		const emailClaim = typeof payload.email === 'string' ? payload.email.trim().toLowerCase() : null;
		const emailVerified = payload.email_verified === true;

		return {
			ok: true,
			identity: {
				provider: SLUG_BY_PROVIDER_ID[signInProvider],
				providerId: signInProvider,
				providerSubject: immutableSubject,
				providerEmail: emailClaim && emailVerified ? emailClaim : null,
				emailVerified,
				tokenHash: sha256Hex(idToken.trim()),
				expiresAtMs: payload.exp * 1000,
			},
		};
	} catch (error) {
		Logger.warn({reason: error instanceof Error ? error.name : 'unknown'}, '[SYNC Recovery] Firebase ID token rejected');
		return {
			ok: false,
			code: 'TOKEN_VERIFICATION_FAILED',
			message: 'Provider verification failed or expired. Please try again.',
		};
	}
}

async function mutateDoc<T>(
	adapter: RecoveryBindingsStoreAdapter,
	mutator: (doc: RecoveryBindingsDoc, nowMs: number) => {commit: boolean; result: T},
): Promise<T> {
	return withLocalMutex(async () => {
		for (let attempt = 0; attempt < MAX_CAS_RETRIES; attempt += 1) {
			const nowMs = Date.now();
			const {doc, etag} = await adapter.read();
			pruneDoc(doc, nowMs);
			const outcome = mutator(doc, nowMs);
			if (!outcome.commit) {
				return outcome.result;
			}
			try {
				await adapter.write(doc, etag);
				return outcome.result;
			} catch (error) {
				if (error instanceof FirebaseCasConflictError && attempt < MAX_CAS_RETRIES - 1) {
					continue;
				}
				throw error;
			}
		}
		throw new FirebaseCasConflictError('Exceeded CAS retries updating sync_recovery_bindings');
	});
}

export function isReminderEligible(params: {
	userId: string;
	doc: RecoveryBindingsDoc;
	overrideCutoffIso?: string;
}): {eligible: boolean; dismissed: boolean; hasLinkedProvider: boolean; rolloutCutoffIso: string} {
	const cutoffIso = params.overrideCutoffIso ?? params.doc.rolloutCutoffIso;
	const cutoffMs = Date.parse(cutoffIso);
	const hasLinkedProvider = Boolean(params.doc.bindingsByUser[params.userId]);
	const dismissed = Boolean(params.doc.reminderDismissedByUser[params.userId]);
	let createdAtMs = Number.POSITIVE_INFINITY;
	try {
		createdAtMs = snowflakeToDate(BigInt(params.userId)).getTime();
	} catch {
		createdAtMs = Number.POSITIVE_INFINITY;
	}
	const isExistingAccount = Number.isFinite(cutoffMs) && createdAtMs < cutoffMs;
	return {
		eligible: isExistingAccount && !hasLinkedProvider && !dismissed,
		dismissed,
		hasLinkedProvider,
		rolloutCutoffIso: cutoffIso,
	};
}

export async function getRecoveryBindingStatus(
	userId: string,
	hasRecoveryKit: boolean,
	adapter: RecoveryBindingsStoreAdapter = firebaseAdapter,
): Promise<{
	configured: boolean;
	missing_config: Array<string>;
	providers: ReadonlyArray<RecoveryProviderSlug>;
	linked_provider: {
		provider: RecoveryProviderSlug;
		email_masked: string | null;
		email_verified: boolean;
		linked_at: string;
	} | null;
	has_recovery_kit: boolean;
	reminder_eligible: boolean;
	reminder_dismissed: boolean;
}> {
	const cfg = resolveFirebaseRecoveryConfig();
	const {doc} = await adapter.read();
	const binding = doc.bindingsByUser[userId] ?? null;
	const reminder = isReminderEligible({userId, doc});
	return {
		configured: cfg.configured,
		missing_config: cfg.missingConfig,
		providers: cfg.providers,
		linked_provider: binding
			? {
					provider: binding.provider,
					email_masked: maskEmail(binding.providerEmail),
					email_verified: binding.emailVerified,
					linked_at: binding.linkedAt,
				}
			: null,
		has_recovery_kit: hasRecoveryKit,
		reminder_eligible: reminder.eligible,
		reminder_dismissed: reminder.dismissed,
	};
}

export async function getReminderState(
	userId: string,
	adapter: RecoveryBindingsStoreAdapter = firebaseAdapter,
) {
	const {doc} = await adapter.read();
	return isReminderEligible({userId, doc});
}

export async function dismissBindingReminder(
	userId: string,
	adapter: RecoveryBindingsStoreAdapter = firebaseAdapter,
): Promise<{dismissed: true}> {
	return mutateDoc(adapter, (doc, nowMs) => {
		if (doc.reminderDismissedByUser[userId]) {
			return {commit: false, result: {dismissed: true as const}};
		}
		doc.reminderDismissedByUser[userId] = new Date(nowMs).toISOString();
		pushAudit(doc, 'reminder_dismissed', userId, null);
		return {commit: true, result: {dismissed: true as const}};
	});
}

export async function linkRecoveryProvider(params: {
	userId: string;
	idToken: string;
	confirmReplace: boolean;
	verifyTokenFn?: typeof verifyFirebaseIdToken;
	adapter?: RecoveryBindingsStoreAdapter;
}): Promise<
	| {
			ok: true;
			replaced: boolean;
			binding: {provider: RecoveryProviderSlug; email_masked: string | null; linked_at: string};
	  }
	| {ok: false; status: 400 | 401 | 409 | 503; code: string; message: string}
> {
	const {userId, idToken, confirmReplace, verifyTokenFn = verifyFirebaseIdToken, adapter = firebaseAdapter} = params;
	const verified = await verifyTokenFn(idToken);
	if (!verified.ok) {
		const status = verified.code === 'FIREBASE_NOT_CONFIGURED' ? 503 : 401;
		return {ok: false, status, code: verified.code, message: verified.message};
	}
	const {identity} = verified;
	const key = providerKey(identity.providerId, identity.providerSubject);

	return mutateDoc(adapter, (doc, nowMs) => {
		if (doc.consumedTokenHashes[identity.tokenHash]) {
			return {
				commit: false,
				result: {
					ok: false as const,
					status: 401 as const,
					code: 'TOKEN_REPLAYED',
					message: 'This verification response has already been used. Please authenticate again.',
				},
			};
		}
		const ownerOfProvider = doc.userByProviderKey[key];
		if (ownerOfProvider && ownerOfProvider !== userId) {
			return {
				commit: false,
				result: {
					ok: false as const,
					status: 409 as const,
					code: 'PROVIDER_ALREADY_BOUND',
					message: 'That external account is already linked to a different SYNC account.',
				},
			};
		}
		const existing = doc.bindingsByUser[userId] ?? null;
		const isReplacing = Boolean(existing && (existing.providerId !== identity.providerId || existing.providerSubject !== identity.providerSubject));
		if (isReplacing && !confirmReplace) {
			return {
				commit: false,
				result: {
					ok: false as const,
					status: 409 as const,
					code: 'CONFIRM_REPLACE_REQUIRED',
					message: 'You already have a recovery provider linked. Confirm explicitly to replace it.',
				},
			};
		}

		// Clean previous unique index key when replacing
		if (existing) {
			const prevKey = providerKey(existing.providerId, existing.providerSubject);
			if (doc.userByProviderKey[prevKey] === userId) {
				delete doc.userByProviderKey[prevKey];
			}
		}

		const nowIso = new Date(nowMs).toISOString();
		doc.consumedTokenHashes[identity.tokenHash] = identity.expiresAtMs;
		doc.bindingsByUser[userId] = {
			userId,
			provider: identity.provider,
			providerId: identity.providerId,
			providerSubject: identity.providerSubject,
			providerEmail: identity.providerEmail,
			emailVerified: identity.emailVerified,
			linkedAt: existing && !isReplacing ? existing.linkedAt : nowIso,
			updatedAt: nowIso,
		};
		doc.userByProviderKey[key] = userId;
		// Linking satisfies the security reminder permanently
		delete doc.reminderDismissedByUser[userId];
		pushAudit(doc, isReplacing ? 'provider_replaced' : 'provider_linked', userId, identity.provider);

		return {
			commit: true,
			result: {
				ok: true as const,
				replaced: isReplacing,
				binding: {
					provider: identity.provider,
					email_masked: maskEmail(identity.providerEmail),
					linked_at: nowIso,
				},
			},
		};
	});
}

export async function unlinkRecoveryProvider(params: {
	userId: string;
	hasRecoveryKit: boolean;
	confirmUnlink: boolean;
	acknowledgeOnlyMethod: boolean;
	adapter?: RecoveryBindingsStoreAdapter;
}): Promise<
	| {ok: true; unlinked_provider: RecoveryProviderSlug}
	| {ok: false; status: 400 | 404 | 409; code: string; message: string}
> {
	const {userId, hasRecoveryKit, confirmUnlink, acknowledgeOnlyMethod, adapter = firebaseAdapter} = params;
	if (!confirmUnlink) {
		return {
			ok: false,
			status: 400,
			code: 'CONFIRM_UNLINK_REQUIRED',
			message: 'Please confirm that you want to unlink your recovery provider.',
		};
	}
	return mutateDoc(adapter, (doc) => {
		const existing = doc.bindingsByUser[userId];
		if (!existing) {
			return {
				commit: false,
				result: {ok: false as const, status: 404 as const, code: 'NO_LINKED_PROVIDER', message: 'No recovery provider is currently linked.'},
			};
		}
		if (!hasRecoveryKit && !acknowledgeOnlyMethod) {
			return {
				commit: false,
				result: {
					ok: false as const,
					status: 409 as const,
					code: 'ONLY_RECOVERY_METHOD',
					message: 'This is your only recovery method. Create a recovery kit first or acknowledge removing your only recovery method.',
				},
			};
		}
		const prevKey = providerKey(existing.providerId, existing.providerSubject);
		if (doc.userByProviderKey[prevKey] === userId) {
			delete doc.userByProviderKey[prevKey];
		}
		delete doc.bindingsByUser[userId];
		pushAudit(doc, 'provider_unlinked', userId, existing.provider);
		return {
			commit: true,
			result: {ok: true as const, unlinked_provider: existing.provider},
		};
	});
}

export async function startForgotProviderRecovery(params: {
	login: string;
	clientIp: string;
	resolveUserIdByLogin: (login: string) => Promise<string | null>;
	adapter?: RecoveryBindingsStoreAdapter;
}): Promise<
	| {
			ok: true;
			transaction_id: string;
			expires_in: number;
			providers: ReadonlyArray<RecoveryProviderSlug>;
			message: string;
	  }
	| {ok: false; status: 429; code: string; message: string}
> {
	const {login, clientIp, resolveUserIdByLogin, adapter = firebaseAdapter} = params;
	const normalizedHandle = login.trim().toLowerCase();
	if (
		!checkRateLimit(`rec_start:ip:${clientIp}`, MAX_START_PER_IP) ||
		!checkRateLimit(`rec_start:id:${normalizedHandle}:${clientIp}`, MAX_START_PER_HANDLE)
	) {
		return {
			ok: false,
			status: 429,
			code: 'RATE_LIMITED',
			message: 'Too many recovery attempts. Please wait and try again later.',
		};
	}

	const userId = normalizedHandle ? await resolveUserIdByLogin(login.trim()) : null;
	const rawTxId = crypto.randomBytes(24).toString('base64url');
	const txHash = sha256Hex(rawTxId);

	await mutateDoc(adapter, (doc, nowMs) => {
		// Always create a transaction record even for unknown accounts to prevent enumeration
		doc.pendingTransactions[txHash] = {
			txHash,
			userId: userId && doc.bindingsByUser[userId] ? userId : null,
			createdAtMs: nowMs,
			expiresAtMs: nowMs + TX_TTL_MS,
			verifiedAtMs: null,
			resetTokenHash: null,
			resetExpiresAtMs: null,
			consumed: false,
			attempts: 0,
		};
		pushAudit(doc, 'recovery_started', userId, null);
		return {commit: true, result: undefined};
	});

	return {
		ok: true,
		transaction_id: rawTxId,
		expires_in: Math.floor(TX_TTL_MS / 1000),
		providers: ['google', 'microsoft', 'github'],
		message: 'Authenticate with the Google, Microsoft, or GitHub account previously linked to this SYNC account.',
	};
}

const GENERIC_VERIFY_FAILURE =
	'Verification failed. Authenticate with the exact provider previously linked to this SYNC account.';

export async function verifyForgotProviderRecovery(params: {
	transactionId: string;
	idToken: string;
	clientIp: string;
	verifyTokenFn?: typeof verifyFirebaseIdToken;
	adapter?: RecoveryBindingsStoreAdapter;
}): Promise<
	| {ok: true; reset_token: string; expires_in: number; provider: RecoveryProviderSlug}
	| {ok: false; status: 401 | 429 | 503; code: string; message: string}
> {
	const {
		transactionId,
		idToken,
		clientIp,
		verifyTokenFn = verifyFirebaseIdToken,
		adapter = firebaseAdapter,
	} = params;

	if (!checkRateLimit(`rec_verify:ip:${clientIp}`, MAX_VERIFY_PER_IP)) {
		return {
			ok: false,
			status: 429,
			code: 'RATE_LIMITED',
			message: 'Too many verification attempts. Please wait and try again later.',
		};
	}

	if (!transactionId || transactionId.length < 16) {
		return {ok: false, status: 401, code: 'RECOVERY_VERIFY_FAILED', message: GENERIC_VERIFY_FAILURE};
	}

	const verified = await verifyTokenFn(idToken);
	if (!verified.ok) {
		if (verified.code === 'FIREBASE_NOT_CONFIGURED') {
			return {ok: false, status: 503, code: verified.code, message: verified.message};
		}
		return {ok: false, status: 401, code: 'RECOVERY_VERIFY_FAILED', message: GENERIC_VERIFY_FAILURE};
	}

	const {identity} = verified;
	const txHash = sha256Hex(transactionId);
	const pKey = providerKey(identity.providerId, identity.providerSubject);
	const rawResetToken = crypto.randomBytes(32).toString('base64url');
	const resetTokenHash = sha256Hex(rawResetToken);

	return mutateDoc(adapter, (doc, nowMs) => {
		const tx = doc.pendingTransactions[txHash];
		if (!tx || tx.consumed || tx.expiresAtMs <= nowMs) {
			pushAudit(doc, 'recovery_verify_failed', tx?.userId ?? null, identity.provider, 'invalid_or_expired_tx');
			return {
				commit: true,
				result: {ok: false as const, status: 401 as const, code: 'RECOVERY_VERIFY_FAILED', message: GENERIC_VERIFY_FAILURE},
			};
		}
		if (doc.consumedTokenHashes[identity.tokenHash]) {
			pushAudit(doc, 'recovery_verify_failed', tx.userId, identity.provider, 'replayed_token');
			return {
				commit: true,
				result: {ok: false as const, status: 401 as const, code: 'RECOVERY_VERIFY_FAILED', message: GENERIC_VERIFY_FAILURE},
			};
		}
		tx.attempts += 1;
		// Strict immutable subject match ONLY — NEVER email matching!
		const boundUserId = doc.userByProviderKey[pKey] ?? null;
		const binding = tx.userId ? doc.bindingsByUser[tx.userId] : null;
		const matchesExact =
			Boolean(tx.userId) &&
			boundUserId === tx.userId &&
			Boolean(binding) &&
			binding?.providerId === identity.providerId &&
			binding?.providerSubject === identity.providerSubject;

		// Consume token hash regardless so failed tokens can't be replayed either
		doc.consumedTokenHashes[identity.tokenHash] = identity.expiresAtMs;

		if (!matchesExact || !tx.userId) {
			if (tx.attempts >= 5) tx.consumed = true;
			pushAudit(doc, 'recovery_verify_failed', tx.userId, identity.provider, 'subject_mismatch_or_unlinked');
			return {
				commit: true,
				result: {ok: false as const, status: 401 as const, code: 'RECOVERY_VERIFY_FAILED', message: GENERIC_VERIFY_FAILURE},
			};
		}

		tx.verifiedAtMs = nowMs;
		tx.resetTokenHash = resetTokenHash;
		tx.resetExpiresAtMs = nowMs + RESET_TOKEN_TTL_MS;
		pushAudit(doc, 'recovery_verified', tx.userId, identity.provider);

		return {
			commit: true,
			result: {
				ok: true as const,
				reset_token: rawResetToken,
				expires_in: Math.floor(RESET_TOKEN_TTL_MS / 1000),
				provider: identity.provider,
			},
		};
	});
}

export async function consumeVerifiedRecoveryTransaction(params: {
	transactionId: string;
	resetToken: string;
	adapter?: RecoveryBindingsStoreAdapter;
}): Promise<{ok: true; userId: string} | {ok: false; status: 401; code: string; message: string}> {
	const {transactionId, resetToken, adapter = firebaseAdapter} = params;
	if (!transactionId || !resetToken) {
		return {ok: false, status: 401, code: 'INVALID_RESET_TOKEN', message: 'Recovery session expired. Please start again.'};
	}
	const txHash = sha256Hex(transactionId);
	const resetHash = sha256Hex(resetToken);

	return mutateDoc(adapter, (doc, nowMs) => {
		const tx = doc.pendingTransactions[txHash];
		if (
			!tx ||
			tx.consumed ||
			!tx.userId ||
			!tx.resetTokenHash ||
			!tx.resetExpiresAtMs ||
			tx.resetExpiresAtMs <= nowMs
		) {
			return {
				commit: true,
				result: {
					ok: false as const,
					status: 401 as const,
					code: 'INVALID_RESET_TOKEN',
					message: 'Recovery session expired. Please start again.',
				},
			};
		}
		const a = Buffer.from(tx.resetTokenHash, 'hex');
		const b = Buffer.from(resetHash, 'hex');
		if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
			tx.attempts += 1;
			if (tx.attempts >= 5) tx.consumed = true;
			pushAudit(doc, 'recovery_failed', tx.userId, null, 'bad_reset_token');
			return {
				commit: true,
				result: {
					ok: false as const,
					status: 401 as const,
					code: 'INVALID_RESET_TOKEN',
					message: 'Recovery session expired. Please start again.',
				},
			};
		}
		tx.consumed = true;
		const userId = tx.userId;
		delete doc.pendingTransactions[txHash];
		return {commit: true, result: {ok: true as const, userId}};
	});
}

export async function recordRecoveryOutcome(params: {
	userId: string;
	succeeded: boolean;
	reason?: string;
	adapter?: RecoveryBindingsStoreAdapter;
}): Promise<void> {
	await mutateDoc(params.adapter ?? firebaseAdapter, (doc) => {
		pushAudit(
			doc,
			params.succeeded ? 'recovery_succeeded' : 'recovery_failed',
			params.userId,
			doc.bindingsByUser[params.userId]?.provider ?? null,
			params.reason,
		);
		return {commit: true, result: undefined};
	});
}

export function getRecoveryProviderLabel(provider: RecoveryProviderSlug): string {
	switch (provider) {
		case 'google':
			return 'Google';
		case 'microsoft':
			return 'Microsoft';
		case 'github':
			return 'GitHub';
	}
}

export {PROVIDER_ID_BY_SLUG, SLUG_BY_PROVIDER_ID};
