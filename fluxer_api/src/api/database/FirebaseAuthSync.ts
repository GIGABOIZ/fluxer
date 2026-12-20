// SPDX-License-Identifier: AGPL-3.0-or-later

import {
	getFirebaseOAuthAccessToken,
	resolveFirebaseProjectId,
} from '@app/api/database/FirebaseClient';
import {waitUntilVercel} from '@app/api/infrastructure/VercelBlobClient';
import {Logger} from '@app/api/Logger';

const IDENTITY_TOOLKIT_BASE = 'https://identitytoolkit.googleapis.com/v1';
const LEGACY_SYNTHETIC_EMAIL_DOMAIN = '@users.sync.app';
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

export function normalizeRealFirebaseEmail(realEmail?: string | null): string | null {
	const trimmed = typeof realEmail === 'string' ? realEmail.trim() : '';
	if (!trimmed || !trimmed.includes('@')) {
		return null;
	}
	if (trimmed.toLowerCase().endsWith(LEGACY_SYNTHETIC_EMAIL_DOMAIN)) {
		return null;
	}
	return trimmed;
}

function isLegacySyntheticEmail(email?: string | null): boolean {
	return typeof email === 'string' && email.trim().toLowerCase().endsWith(LEGACY_SYNTHETIC_EMAIL_DOMAIN);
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

function buildCustomClaimsJson(userId: string, username: string): string {
	return JSON.stringify({
		sync_user_id: userId,
		sync_username: username,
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

	const realEmail = normalizeRealFirebaseEmail(params.email);
	const validPassword =
		realEmail && typeof params.password === 'string' && params.password.length >= 6
			? params.password
			: undefined;
	const customAttributes = buildCustomClaimsJson(userId, username);
	const emailVerified = Boolean(realEmail && params.emailVerified);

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

	// Check if an account already exists by real email (e.g., pre-existing Gmail/Outlook account in Firebase Auth).
	let matchedExisting = uidMap.get(targetUid) ?? null;
	if (realEmail && (!matchedExisting || matchedExisting.email?.toLowerCase() !== realEmail.toLowerCase())) {
		const byEmail = await lookupAccounts(projectId, accessToken, {email: [realEmail]});
		const emailRecord = byEmail[0] ?? null;
		if (emailRecord && isOwnedBySyncUser(emailRecord, userId)) {
			matchedExisting = emailRecord;
			targetUid = emailRecord.localId;
		}
	}

	// Replace legacy synthetic @users.sync.app records with a clean record that has no fake email.
	if (matchedExisting && !realEmail && isLegacySyntheticEmail(matchedExisting.email) && isOwnedBySyncUser(matchedExisting, userId)) {
		await deleteAccountByUid(projectId, accessToken, matchedExisting.localId);
		matchedExisting = null;
	}

	if (matchedExisting) {
		const updatePayload: Record<string, unknown> = {
			localId: matchedExisting.localId,
			displayName: username,
			customAttributes,
			...(typeof params.disabled === 'boolean' ? {disableUser: params.disabled} : {}),
			...(validPassword ? {password: validPassword} : {}),
		};
		if (realEmail && matchedExisting.email?.toLowerCase() !== realEmail.toLowerCase()) {
			updatePayload.email = realEmail;
			updatePayload.emailVerified = emailVerified;
		} else if (realEmail && emailVerified && !matchedExisting.emailVerified) {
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

	const createRes = await callIdentityToolkit(projectId, accessToken, 'accounts', {
		localId: targetUid,
		displayName: username,
		...(realEmail ? {email: realEmail, emailVerified} : {}),
		...(typeof params.disabled === 'boolean' ? {disabled: params.disabled} : {}),
		...(validPassword ? {password: validPassword} : {}),
	});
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
		customAttributes,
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

const TEMP_TEST_USERNAME_PATTERN =
	/^(?:fbverify2?_|giftest_|webrtctest_|webrtcv_|rtca_|rtcb_|e2e[a-z0-9]*_|syncv2_|diag_|uibase)/i;

let syntheticCleanupCompleted = false;
let syntheticCleanupPromise: Promise<void> | null = null;

async function listAllFirebaseAuthUsers(
	projectId: string,
	accessToken: string,
): Promise<Array<IdentityToolkitUser>> {
	const users: Array<IdentityToolkitUser> = [];
	let nextPageToken: string | undefined;
	for (let page = 0; page < 10; page++) {
		const params = new URLSearchParams({maxResults: '500'});
		if (nextPageToken) params.set('nextPageToken', nextPageToken);
		const res = await fetch(
			`${IDENTITY_TOOLKIT_BASE}/projects/${encodeURIComponent(projectId)}/accounts:batchGet?${params.toString()}`,
			{
				method: 'GET',
				headers: {authorization: `Bearer ${accessToken}`},
				signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
			},
		);
		if (!res.ok) {
			Logger.warn({status: res.status}, '[SYNC Firebase Auth] Failed to list accounts for cleanup');
			break;
		}
		const payload = (await res.json()) as {
			users?: Array<IdentityToolkitUser>;
			nextPageToken?: string;
		};
		if (Array.isArray(payload.users)) {
			users.push(...payload.users);
		}
		if (!payload.nextPageToken) break;
		nextPageToken = payload.nextPageToken;
	}
	return users;
}

export async function cleanupLegacySyntheticFirebaseAuthUsersNow(): Promise<{
	deletedTestAccounts: number;
	strippedSyntheticEmails: number;
}> {
	const projectId = resolveFirebaseProjectId();
	const accessToken = await getFirebaseOAuthAccessToken();
	if (!projectId || !accessToken) {
		return {deletedTestAccounts: 0, strippedSyntheticEmails: 0};
	}

	let deletedTestAccounts = 0;
	let strippedSyntheticEmails = 0;
	const users = await listAllFirebaseAuthUsers(projectId, accessToken);
	for (const rec of users) {
		if (!isLegacySyntheticEmail(rec.email)) {
			continue;
		}
		const username = (rec.displayName || rec.localId || '').trim();
		if (TEMP_TEST_USERNAME_PATTERN.test(rec.localId) || TEMP_TEST_USERNAME_PATTERN.test(username)) {
			await deleteAccountByUid(projectId, accessToken, rec.localId);
			deletedTestAccounts += 1;
			continue;
		}
		const claims = parseCustomClaims(rec.customAttributes);
		await deleteAccountByUid(projectId, accessToken, rec.localId);
		const recreate = await callIdentityToolkit(projectId, accessToken, 'accounts', {
			localId: rec.localId,
			displayName: username,
			...(rec.disabled ? {disabled: true} : {}),
		});
		if (!recreate.ok) {
			Logger.warn(
				{localId: rec.localId, status: recreate.status, errorMessage: recreate.errorMessage},
				'[SYNC Firebase Auth] Failed to recreate account without fake email',
			);
			continue;
		}
		await callIdentityToolkit(projectId, accessToken, 'accounts:update', {
			localId: rec.localId,
			customAttributes: buildCustomClaimsJson(
				claims.sync_user_id ?? rec.localId,
				claims.sync_username ?? username,
			),
		});
		strippedSyntheticEmails += 1;
	}
	Logger.info(
		{deletedTestAccounts, strippedSyntheticEmails},
		'[SYNC Firebase Auth] Cleaned legacy @users.sync.app accounts',
	);
	return {deletedTestAccounts, strippedSyntheticEmails};
}

export function scheduleLegacySyntheticCleanupOnce(): Promise<void> {
	if (!shouldRunFirebaseAuthSync() || syntheticCleanupCompleted) {
		return Promise.resolve();
	}
	syntheticCleanupPromise ??= cleanupLegacySyntheticFirebaseAuthUsersNow()
		.then(() => {
			syntheticCleanupCompleted = true;
		})
		.catch((err) => {
			Logger.warn({err}, '[SYNC Firebase Auth] Legacy synthetic cleanup failed');
		})
		.finally(() => {
			syntheticCleanupPromise = null;
		});
	return syntheticCleanupPromise;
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
