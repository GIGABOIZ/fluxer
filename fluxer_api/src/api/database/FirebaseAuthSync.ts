// SPDX-License-Identifier: AGPL-3.0-or-later

import {
	getFirebaseOAuthAccessToken,
	resolveFirebaseProjectId,
} from '@app/api/database/FirebaseClient';
import {waitUntilVercel} from '@app/api/infrastructure/VercelBlobClient';
import {Logger} from '@app/api/Logger';

const IDENTITY_TOOLKIT_BASE = 'https://identitytoolkit.googleapis.com/v1';
const SYNTHETIC_EMAIL_DOMAIN = 'users.sync.app';
const LOGIN_SYNC_TTL_MS = 15 * 60_000;
const REQUEST_TIMEOUT_MS = 6_000;

export interface FirebaseAuthUserSyncParams {
	userId: string;
	username: string;
	email?: string | null;
	emailVerified?: boolean;
	password?: string | null;
	previousUsername?: string | null;
	previousEmail?: string | null;
	disabled?: boolean;
	fromLogin?: boolean;
}

interface IdentityToolkitUser {
	localId: string;
	email?: string;
	emailVerified?: boolean;
	displayName?: string;
	customAttributes?: string;
	disabled?: boolean;
}

interface CustomClaimsPayload {
	sync_user_id?: string;
	sync_username?: string;
	synthetic_email?: boolean;
}

const userSyncQueues = new Map<string, Promise<void>>();
const recentLoginSyncs = new Map<string, number>();

export function buildFirebaseUsernameUid(username: string, fallbackUserId: string): string {
	const cleaned = username.trim().replace(/[^A-Za-z0-9._-]/g, '_');
	if (cleaned.length >= 1 && cleaned.length <= 128) {
		return cleaned;
	}
	return `user_${fallbackUserId}`.slice(0, 128);
}

export function buildFirebaseAuthEmail(
	username: string,
	userId: string,
	realEmail?: string | null,
	includeUserIdSuffix = false,
): {email: string; isSynthetic: boolean} {
	const trimmed = typeof realEmail === 'string' ? realEmail.trim() : '';
	if (trimmed) {
		return {email: trimmed, isSynthetic: false};
	}
	const slug = username
		.trim()
		.toLowerCase()
		.replace(/[^a-z0-9._+-]/g, '_')
		.replace(/^[._+-]+|[._+-]+$/g, '');
	const localPart = slug || `user_${userId}`;
	const qualifiedLocal = includeUserIdSuffix ? `${localPart}+${userId}` : localPart;
	return {
		email: `${qualifiedLocal}@${SYNTHETIC_EMAIL_DOMAIN}`,
		isSynthetic: true,
	};
}

function parseCustomClaims(raw: string | undefined): CustomClaimsPayload {
	if (!raw) return {};
	try {
		const parsed = JSON.parse(raw) as CustomClaimsPayload;
		return parsed && typeof parsed === 'object' ? parsed : {};
	} catch {
		return {};
	}
}

function buildCustomClaimsJson(userId: string, username: string, isSyntheticEmail: boolean): string {
	return JSON.stringify({
		sync_user_id: userId,
		sync_username: username,
		synthetic_email: isSyntheticEmail,
	});
}

function isOwnedBySyncUser(record: IdentityToolkitUser, syncUserId: string): boolean {
	const claims = parseCustomClaims(record.customAttributes);
	return !claims.sync_user_id || claims.sync_user_id === syncUserId;
}

function shouldRunFirebaseAuthSync(): boolean {
	if (process.env.VITEST || process.env.NODE_ENV === 'test') {
		return false;
	}
	if (process.env.SYNC_DISABLE_FIREBASE_AUTH_SYNC === '1') {
		return false;
	}
	return Boolean(resolveFirebaseProjectId());
}

async function callIdentityToolkit<T>(
	projectId: string,
	accessToken: string,
	endpoint: string,
	body: Record<string, unknown>,
): Promise<{ok: boolean; status: number; data: T | null; errorMessage: string | null}> {
	const res = await fetch(`${IDENTITY_TOOLKIT_BASE}/projects/${encodeURIComponent(projectId)}/${endpoint}`, {
		method: 'POST',
		headers: {
			authorization: `Bearer ${accessToken}`,
			'content-type': 'application/json',
		},
		body: JSON.stringify(body),
		signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
	});
	const text = await res.text();
	let parsed: (T & {error?: {message?: string}}) | null = null;
	if (text) {
		try {
			parsed = JSON.parse(text) as T & {error?: {message?: string}};
		} catch {
			parsed = null;
		}
	}
	return {
		ok: res.ok,
		status: res.status,
		data: parsed,
		errorMessage: parsed?.error?.message ?? (!res.ok ? text : null),
	};
}

async function lookupAccounts(
	projectId: string,
	accessToken: string,
	query: {localId?: Array<string>; email?: Array<string>},
): Promise<Array<IdentityToolkitUser>> {
	const res = await callIdentityToolkit<{users?: Array<IdentityToolkitUser>}>(
		projectId,
		accessToken,
		'accounts:lookup',
		query,
	);
	if (!res.ok || !Array.isArray(res.data?.users)) {
		return [];
	}
	return res.data.users;
}

async function deleteAccountByUid(projectId: string, accessToken: string, localId: string): Promise<void> {
	await callIdentityToolkit(projectId, accessToken, 'accounts:delete', {localId});
}

export async function syncUserToFirebaseAuthNow(params: FirebaseAuthUserSyncParams): Promise<boolean> {
	const projectId = resolveFirebaseProjectId();
	const accessToken = await getFirebaseOAuthAccessToken();
	if (!projectId || !accessToken) {
		return false;
	}

	const userId = params.userId.trim();
	const username = params.username.trim();
	if (!userId || !username) {
		return false;
	}

	const preferredUid = buildFirebaseUsernameUid(username, userId);
	const fallbackUid = `${preferredUid}_${userId}`.slice(0, 128);
	const previousUid = params.previousUsername?.trim()
		? buildFirebaseUsernameUid(params.previousUsername.trim(), userId)
		: null;

	const {email: primaryEmail, isSynthetic} = buildFirebaseAuthEmail(username, userId, params.email, false);
	const validPassword =
		typeof params.password === 'string' && params.password.length >= 6 ? params.password : undefined;
	const customAttributes = buildCustomClaimsJson(userId, username, isSynthetic);
	const emailVerified = Boolean(params.email?.trim() && params.emailVerified);

	const uidCandidates = [...new Set([preferredUid, fallbackUid, ...(previousUid ? [previousUid] : [])])];
	const existingByUid = await lookupAccounts(projectId, accessToken, {localId: uidCandidates});
	const uidMap = new Map(existingByUid.map((u) => [u.localId, u]));

	// If username changed and the old username UID belonged to this user, remove the old UID so the new username becomes the UID cleanly.
	if (previousUid && previousUid !== preferredUid) {
		const prevRecord = uidMap.get(previousUid);
		if (prevRecord && isOwnedBySyncUser(prevRecord, userId)) {
			await deleteAccountByUid(projectId, accessToken, previousUid);
			uidMap.delete(previousUid);
		}
	}

	let targetUid = preferredUid;
	const preferredRecord = uidMap.get(preferredUid);
	if (preferredRecord && !isOwnedBySyncUser(preferredRecord, userId)) {
		targetUid = fallbackUid;
	}

	// Check if an account already exists by target email (e.g., pre-existing Gmail account in Firebase Auth).
	let matchedExisting = uidMap.get(targetUid) ?? null;
	if (!matchedExisting || matchedExisting.email?.toLowerCase() !== primaryEmail.toLowerCase()) {
		const byEmail = await lookupAccounts(projectId, accessToken, {email: [primaryEmail]});
		const emailRecord = byEmail[0] ?? null;
		if (emailRecord) {
			if (!isSynthetic && isOwnedBySyncUser(emailRecord, userId)) {
				// Preserve pre-existing Firebase Auth record for a real email (e.g. legacy Gmail user) and attach username displayName.
				matchedExisting = emailRecord;
				targetUid = emailRecord.localId;
			} else if (isSynthetic && isOwnedBySyncUser(emailRecord, userId) && emailRecord.localId !== targetUid) {
				matchedExisting = emailRecord;
				targetUid = emailRecord.localId;
			}
		}
	}

	if (matchedExisting) {
		const updatePayload: Record<string, unknown> = {
			localId: matchedExisting.localId,
			displayName: username,
			customAttributes,
			...(typeof params.disabled === 'boolean' ? {disableUser: params.disabled} : {}),
			...(validPassword ? {password: validPassword} : {}),
		};
		if (matchedExisting.email?.toLowerCase() !== primaryEmail.toLowerCase()) {
			updatePayload.email = primaryEmail;
			updatePayload.emailVerified = emailVerified;
		} else if (emailVerified && !matchedExisting.emailVerified) {
			updatePayload.emailVerified = true;
		}
		const upd = await callIdentityToolkit(projectId, accessToken, 'accounts:update', updatePayload);
		if (!upd.ok) {
			Logger.warn(
				{userId, targetUid: matchedExisting.localId, status: upd.status, errorMessage: upd.errorMessage},
				'[SYNC Firebase Auth] Failed to update user',
			);
			return false;
		}
		return true;
	}

	const createAccountWithEmail = async (email: string, verified: boolean, claimsJson: string) =>
		await callIdentityToolkit(projectId, accessToken, 'accounts', {
			localId: targetUid,
			email,
			emailVerified: verified,
			displayName: username,
			...(typeof params.disabled === 'boolean' ? {disabled: params.disabled} : {}),
			...(validPassword ? {password: validPassword} : {}),
		}).then(async (res) => ({res, claimsJson}));

	let {res: createRes, claimsJson: createdClaimsJson} = await createAccountWithEmail(
		primaryEmail,
		emailVerified,
		customAttributes,
	);
	if (!createRes.ok && createRes.errorMessage?.includes('EMAIL_EXISTS') && isSynthetic) {
		const disambiguated = buildFirebaseAuthEmail(username, userId, null, true);
		const disambiguatedClaims = buildCustomClaimsJson(userId, username, true);
		({res: createRes, claimsJson: createdClaimsJson} = await createAccountWithEmail(
			disambiguated.email,
			false,
			disambiguatedClaims,
		));
	}
	if (!createRes.ok) {
		Logger.warn(
			{userId, targetUid, status: createRes.status, errorMessage: createRes.errorMessage},
			'[SYNC Firebase Auth] Failed to create user',
		);
		return false;
	}
	// Identity Toolkit /accounts ignores customAttributes on create; persist claims via accounts:update.
	const claimsRes = await callIdentityToolkit(projectId, accessToken, 'accounts:update', {
		localId: targetUid,
		customAttributes: createdClaimsJson,
	});
	if (!claimsRes.ok) {
		Logger.warn(
			{userId, targetUid, status: claimsRes.status, errorMessage: claimsRes.errorMessage},
			'[SYNC Firebase Auth] Failed to set customAttributes after create',
		);
	}
	return true;
}

export async function deleteUserFromFirebaseAuthNow(params: {
	userId: string;
	username?: string | null;
}): Promise<boolean> {
	const projectId = resolveFirebaseProjectId();
	const accessToken = await getFirebaseOAuthAccessToken();
	if (!projectId || !accessToken) {
		return false;
	}
	const candidates = new Set<string>([`user_${params.userId}`]);
	if (params.username?.trim()) {
		const uid = buildFirebaseUsernameUid(params.username.trim(), params.userId);
		candidates.add(uid);
		candidates.add(`${uid}_${params.userId}`.slice(0, 128));
	}
	const found = await lookupAccounts(projectId, accessToken, {localId: [...candidates]});
	for (const rec of found) {
		if (isOwnedBySyncUser(rec, params.userId)) {
			await deleteAccountByUid(projectId, accessToken, rec.localId);
		}
	}
	return true;
}

function enqueueForUser(userId: string, work: () => Promise<void>): Promise<void> {
	const prev = userSyncQueues.get(userId) ?? Promise.resolve();
	const next = prev
		.catch(() => {})
		.then(work)
		.catch((err) => {
			Logger.warn({err, userId}, '[SYNC Firebase Auth] User auth sync error');
		})
		.finally(() => {
			if (userSyncQueues.get(userId) === next) {
				userSyncQueues.delete(userId);
			}
		});
	userSyncQueues.set(userId, next);
	return next;
}

export function scheduleFirebaseAuthUserSync(params: FirebaseAuthUserSyncParams): void {
	if (!shouldRunFirebaseAuthSync()) {
		return;
	}
	if (params.fromLogin) {
		const key = `${params.userId}:${params.username}:${params.email ?? ''}`;
		const lastAt = recentLoginSyncs.get(key) ?? 0;
		if (Date.now() - lastAt < LOGIN_SYNC_TTL_MS) {
			return;
		}
		recentLoginSyncs.set(key, Date.now());
	}
	const job = enqueueForUser(params.userId, async () => {
		await syncUserToFirebaseAuthNow(params);
	});
	waitUntilVercel(job);
}

export function scheduleFirebaseAuthUserDelete(params: {userId: string; username?: string | null}): void {
	if (!shouldRunFirebaseAuthSync()) {
		return;
	}
	const job = enqueueForUser(params.userId, async () => {
		await deleteUserFromFirebaseAuthNow(params);
	});
	waitUntilVercel(job);
}
