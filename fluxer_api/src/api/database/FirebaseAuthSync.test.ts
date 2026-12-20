// SPDX-License-Identifier: AGPL-3.0-or-later

import crypto from 'node:crypto';
import {afterEach, describe, expect, it, vi} from 'vitest';
import {
	buildFirebaseUsernameUid,
	cleanupLegacySyntheticFirebaseAuthUsersNow,
	deleteUserFromFirebaseAuthNow,
	normalizeRealFirebaseEmail,
	syncUserToFirebaseAuthNow,
} from '@app/api/database/FirebaseAuthSync';
import {resolveFirebaseProjectId} from '@app/api/database/FirebaseClient';

interface RecordedCall {
	url: string;
	body: Record<string, unknown>;
}

function setupMockedIdentityToolkit(
	initialAccounts: Array<{
		localId: string;
		email?: string;
		emailVerified?: boolean;
		displayName?: string;
		customAttributes?: string;
		disabled?: boolean;
	}> = [],
): {
	accounts: typeof initialAccounts;
	calls: Array<RecordedCall>;
	oauthScopes: Array<string>;
} {
	const {privateKey} = crypto.generateKeyPairSync('rsa', {modulusLength: 2048});
	const privateKeyPem = privateKey.export({format: 'pem', type: 'pkcs8'}).toString();
	process.env.FIREBASE_PROJECT_ID = 'sync-unit-test';
	process.env.FIREBASE_DATABASE_URL = 'https://sync-unit-test-default-rtdb.firebaseio.com';
	process.env.FIREBASE_SERVICE_ACCOUNT_JSON = JSON.stringify({
		project_id: 'sync-unit-test',
		client_email: `firebase-adminsdk-${crypto.randomUUID()}@sync-unit-test.iam.gserviceaccount.com`,
		private_key: privateKeyPem,
		token_uri: 'https://oauth2.googleapis.com/token',
	});

	const accounts = initialAccounts.map((acc) => ({...acc}));
	const calls: Array<RecordedCall> = [];
	const oauthScopes: Array<string> = [];

	vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
		const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;

		if (url === 'https://oauth2.googleapis.com/token') {
			const params = new URLSearchParams(typeof init?.body === 'string' ? init.body : '');
			const assertion = params.get('assertion') ?? '';
			const payloadB64 = assertion.split('.')[1] ?? '';
			if (payloadB64) {
				const claims = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8')) as {scope?: string};
				if (claims.scope) oauthScopes.push(claims.scope);
			}
			return new Response(JSON.stringify({access_token: 'mock-access-token', expires_in: 3600}), {
				status: 200,
				headers: {'content-type': 'application/json'},
			});
		}

		const body =
			typeof init?.body === 'string' && init.body
				? (JSON.parse(init.body) as Record<string, unknown>)
				: {};
		calls.push({url, body});

		if (url.includes('/accounts:batchGet')) {
			return new Response(JSON.stringify({users: [...accounts]}), {
				status: 200,
				headers: {'content-type': 'application/json'},
			});
		}

		if (url.endsWith('/accounts:lookup')) {
			const localIds = Array.isArray(body.localId) ? (body.localId as Array<string>) : [];
			const emails = Array.isArray(body.email)
				? (body.email as Array<string>).map((e) => e.toLowerCase())
				: [];
			const matched = accounts.filter(
				(u) =>
					localIds.includes(u.localId) ||
					(u.email ? emails.includes(u.email.toLowerCase()) : false),
			);
			return new Response(JSON.stringify({users: matched}), {
				status: 200,
				headers: {'content-type': 'application/json'},
			});
		}

		if (url.endsWith('/accounts:delete')) {
			const targetId = String(body.localId ?? '');
			const idx = accounts.findIndex((u) => u.localId === targetId);
			if (idx >= 0) accounts.splice(idx, 1);
			return new Response(JSON.stringify({}), {
				status: 200,
				headers: {'content-type': 'application/json'},
			});
		}

		if (url.endsWith('/accounts:update')) {
			const targetId = String(body.localId ?? '');
			const existing = accounts.find((u) => u.localId === targetId);
			if (!existing) {
				return new Response(JSON.stringify({error: {message: 'USER_NOT_FOUND'}}), {status: 400});
			}
			if (typeof body.email === 'string') existing.email = body.email;
			if (typeof body.emailVerified === 'boolean') existing.emailVerified = body.emailVerified;
			if (typeof body.displayName === 'string') existing.displayName = body.displayName;
			if (typeof body.customAttributes === 'string') existing.customAttributes = body.customAttributes;
			if (typeof body.disableUser === 'boolean') existing.disabled = body.disableUser;
			return new Response(JSON.stringify({localId: existing.localId}), {
				status: 200,
				headers: {'content-type': 'application/json'},
			});
		}

		if (url.endsWith('/accounts')) {
			const email = typeof body.email === 'string' ? body.email : undefined;
			if (email && accounts.some((u) => u.email?.toLowerCase() === email.toLowerCase())) {
				return new Response(JSON.stringify({error: {message: 'EMAIL_EXISTS'}}), {status: 400});
			}
			const localId = String(body.localId ?? '');
			if (accounts.some((u) => u.localId === localId)) {
				return new Response(JSON.stringify({error: {message: 'DUPLICATE_LOCAL_ID'}}), {status: 400});
			}
			accounts.push({
				localId,
				email,
				emailVerified: Boolean(body.emailVerified),
				displayName: typeof body.displayName === 'string' ? body.displayName : undefined,
				disabled: Boolean(body.disabled),
			});
			return new Response(JSON.stringify({localId}), {
				status: 200,
				headers: {'content-type': 'application/json'},
			});
		}

		return new Response('Unhandled URL', {status: 404});
	});

	return {accounts, calls, oauthScopes};
}

describe('FirebaseAuthSync', () => {
	const envKeys = [
		'FIREBASE_PROJECT_ID',
		'FIREBASE_DATABASE_URL',
		'FIREBASE_SERVICE_ACCOUNT_JSON',
		'FLUXER_FIREBASE_PROJECT_ID',
		'NEXT_PUBLIC_FIREBASE_PROJECT_ID',
	] as const;
	const savedEnv = Object.fromEntries(envKeys.map((k) => [k, process.env[k]]));

	afterEach(() => {
		vi.restoreAllMocks();
		for (const k of envKeys) {
			if (savedEnv[k] === undefined) delete process.env[k];
			else process.env[k] = savedEnv[k];
		}
	});

	it('builds username-based Firebase UIDs and rejects fake @users.sync.app emails', () => {
		expect(buildFirebaseUsernameUid('veronika007', '1581631043262959616')).toBe('veronika007');
		expect(buildFirebaseUsernameUid('cool user!', '99')).toBe('cool_user_');
		expect(buildFirebaseUsernameUid('   ', '99')).toBe('user_99');
		expect(buildFirebaseUsernameUid('x'.repeat(129), '99')).toBe('user_99');

		expect(normalizeRealFirebaseEmail('  real@gmail.com  ')).toBe('real@gmail.com');
		expect(normalizeRealFirebaseEmail('alice@outlook.com')).toBe('alice@outlook.com');
		expect(normalizeRealFirebaseEmail('veronika007@users.sync.app')).toBeNull();
		expect(normalizeRealFirebaseEmail('')).toBeNull();
		expect(normalizeRealFirebaseEmail(null)).toBeNull();
	});

	it('resolves projectId from RTDB hostname when FIREBASE_PROJECT_ID is absent', () => {
		delete process.env.FIREBASE_PROJECT_ID;
		delete process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
		process.env.FIREBASE_DATABASE_URL = 'https://sync-84a53-default-rtdb.firebaseio.com';
		expect(resolveFirebaseProjectId()).toBe('sync-84a53');
	});

	it('creates a username-only Firebase Auth user without fabricating an email', async () => {
		const {accounts, calls, oauthScopes} = setupMockedIdentityToolkit();

		const ok = await syncUserToFirebaseAuthNow({
			userId: '1581631043262959616',
			username: 'veronika007',
			password: 'Password123!',
		});

		expect(ok).toBe(true);
		expect(oauthScopes[0]).toContain('https://www.googleapis.com/auth/identitytoolkit');
		expect(accounts).toHaveLength(1);
		expect(accounts[0]).toMatchObject({
			localId: 'veronika007',
			displayName: 'veronika007',
		});
		expect(accounts[0]?.email).toBeUndefined();
		expect(JSON.parse(accounts[0]!.customAttributes!)).toEqual({
			sync_user_id: '1581631043262959616',
			sync_username: 'veronika007',
		});
		const createCall = calls.find((c) => c.url.endsWith('/accounts'));
		expect(createCall?.body.email).toBeUndefined();
		expect(createCall?.body.password).toBeUndefined();
	});

	it('replaces legacy @users.sync.app records with a clean email-free record', async () => {
		const {accounts} = setupMockedIdentityToolkit([
			{
				localId: 'GIGABOIZ',
				email: 'gigaboiz@users.sync.app',
				displayName: 'GIGABOIZ',
				customAttributes: JSON.stringify({
					sync_user_id: '1579520252892934144',
					sync_username: 'GIGABOIZ',
					synthetic_email: true,
				}),
			},
		]);

		const ok = await syncUserToFirebaseAuthNow({
			userId: '1579520252892934144',
			username: 'GIGABOIZ',
		});

		expect(ok).toBe(true);
		expect(accounts).toHaveLength(1);
		expect(accounts[0]?.localId).toBe('GIGABOIZ');
		expect(accounts[0]?.email).toBeUndefined();
		expect(JSON.parse(accounts[0]!.customAttributes!)).toEqual({
			sync_user_id: '1579520252892934144',
			sync_username: 'GIGABOIZ',
		});
	});

	it('stores real email and password when provided and preserves pre-existing Gmail UIDs', async () => {
		const {accounts, calls} = setupMockedIdentityToolkit([
			{
				localId: '2S7TKI8UoOT7m4QwzhdJA5izyjI2',
				email: 'rastogiisharth7@gmail.com',
				emailVerified: true,
			},
		]);

		const ok = await syncUserToFirebaseAuthNow({
			userId: '999',
			username: 'isharth',
			email: 'rastogiisharth7@gmail.com',
			emailVerified: true,
			password: 'StrongPassword123!',
		});

		expect(ok).toBe(true);
		expect(accounts).toHaveLength(1);
		expect(accounts[0]).toMatchObject({
			localId: '2S7TKI8UoOT7m4QwzhdJA5izyjI2',
			email: 'rastogiisharth7@gmail.com',
			displayName: 'isharth',
		});
		const updCall = calls.find((c) => c.url.endsWith('/accounts:update'));
		expect(updCall?.body.password).toBe('StrongPassword123!');
	});

	it('omits passwords shorter than 6 characters even for real-email accounts', async () => {
		const {calls} = setupMockedIdentityToolkit();

		const ok = await syncUserToFirebaseAuthNow({
			userId: '10',
			username: 'shortpw',
			email: 'shortpw@outlook.com',
			password: '123',
		});

		expect(ok).toBe(true);
		const createCall = calls.find((c) => c.url.endsWith('/accounts'));
		expect(createCall?.body.email).toBe('shortpw@outlook.com');
		expect(createCall?.body.password).toBeUndefined();
	});

	it('renames username UIDs cleanly and deletes the previous owned UID', async () => {
		const {accounts} = setupMockedIdentityToolkit([
			{
				localId: 'oldname',
				displayName: 'oldname',
				customAttributes: JSON.stringify({
					sync_user_id: '42',
					sync_username: 'oldname',
				}),
			},
		]);

		const ok = await syncUserToFirebaseAuthNow({
			userId: '42',
			username: 'newname',
			previousUsername: 'oldname',
		});

		expect(ok).toBe(true);
		expect(accounts.find((a) => a.localId === 'oldname')).toBeUndefined();
		expect(accounts.find((a) => a.localId === 'newname')).toMatchObject({
			localId: 'newname',
			displayName: 'newname',
		});
		expect(accounts.find((a) => a.localId === 'newname')?.email).toBeUndefined();
	});

	it('uses fallback UID when another user already owns the username UID', async () => {
		const {accounts} = setupMockedIdentityToolkit([
			{
				localId: 'Alice',
				displayName: 'Alice',
				customAttributes: JSON.stringify({
					sync_user_id: '100',
					sync_username: 'Alice',
				}),
			},
		]);

		const ok = await syncUserToFirebaseAuthNow({
			userId: '200',
			username: 'Alice',
		});

		expect(ok).toBe(true);
		expect(accounts).toHaveLength(2);
		expect(accounts[1]).toMatchObject({
			localId: 'Alice_200',
			displayName: 'Alice',
		});
		expect(accounts[1]?.email).toBeUndefined();
	});

	it('deletes only owned accounts in deleteUserFromFirebaseAuthNow', async () => {
		const {accounts} = setupMockedIdentityToolkit([
			{
				localId: 'GIGABOIZ',
				customAttributes: JSON.stringify({sync_user_id: '500'}),
			},
			{
				localId: 'GIGABOIZ_999',
				customAttributes: JSON.stringify({sync_user_id: '999'}),
			},
		]);

		const ok = await deleteUserFromFirebaseAuthNow({userId: '500', username: 'GIGABOIZ'});
		expect(ok).toBe(true);
		expect(accounts.map((a) => a.localId)).toEqual(['GIGABOIZ_999']);
	});

	it('cleans legacy @users.sync.app test and real accounts without touching Gmail accounts', async () => {
		const {accounts} = setupMockedIdentityToolkit([
			{
				localId: '2S7TKI8UoOT7m4QwzhdJA5izyjI2',
				email: 'rastogiisharth7@gmail.com',
				emailVerified: true,
			},
			{
				localId: 'fbverify2_mxvkj2in_rn',
				email: 'fbverify2_mxvkj2in_rn@users.sync.app',
				displayName: 'fbverify2_mxvkj2in_rn',
			},
			{
				localId: 'GIGABOIZ',
				email: 'gigaboiz@users.sync.app',
				displayName: 'GIGABOIZ',
				customAttributes: JSON.stringify({
					sync_user_id: '1579520252892934144',
					sync_username: 'GIGABOIZ',
					synthetic_email: true,
				}),
			},
		]);

		const result = await cleanupLegacySyntheticFirebaseAuthUsersNow();
		expect(result).toEqual({deletedTestAccounts: 1, strippedSyntheticEmails: 1});
		expect(accounts.find((a) => a.localId === 'fbverify2_mxvkj2in_rn')).toBeUndefined();
		expect(accounts.find((a) => a.localId === '2S7TKI8UoOT7m4QwzhdJA5izyjI2')).toMatchObject({
			email: 'rastogiisharth7@gmail.com',
		});
		expect(accounts.find((a) => a.localId === 'GIGABOIZ')).toMatchObject({
			localId: 'GIGABOIZ',
			displayName: 'GIGABOIZ',
		});
		expect(accounts.find((a) => a.localId === 'GIGABOIZ')?.email).toBeUndefined();
	});
});
