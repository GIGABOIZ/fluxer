// SPDX-License-Identifier: AGPL-3.0-or-later

import {SYNC_BADGE_CATALOG} from '@app/SyncBadgeCatalog';
import {
	addPermanentAccountLike,
	getAccountLikesSummary,
	resetAccountLikesTestState,
	setAdminLikeBonus,
} from '@app/api/auth/SyncAccountLikesService';
import {
	consumeVerifiedRecoveryTransaction,
	dismissBindingReminder,
	getReminderState,
	linkRecoveryProvider,
	resetRecoveryBindingTestState,
	startForgotProviderRecovery,
	unlinkRecoveryProvider,
	verifyFirebaseIdToken,
	verifyForgotProviderRecovery,
} from '@app/api/auth/SyncRecoveryBindingService';
import {FLUXER_EPOCH} from '@fluxer/constants/src/Core';
import {createLocalJWKSet, exportJWK, generateKeyPair, SignJWT} from 'jose';
import {beforeAll, beforeEach, describe, expect, it} from 'vitest';

function makeSnowflakeAt(dateIso: string, seq = 1n): string {
	const deltaMs = BigInt(Math.max(0, Date.parse(dateIso) - FLUXER_EPOCH));
	return ((deltaMs << 22n) | seq).toString();
}

describe('SYNC Premium Metallic Badge Catalog', () => {
	it('preserves all 40 badges with unique IDs, slugs, valid layered SVGs, and no colliding gradient IDs', () => {
		expect(SYNC_BADGE_CATALOG).toHaveLength(40);
		const ids = new Set<string>();
		const slugs = new Set<string>();
		const defIds = new Set<string>();

		for (const badge of SYNC_BADGE_CATALOG) {
			expect(ids.has(badge.id)).toBe(false);
			expect(slugs.has(badge.slug)).toBe(false);
			ids.add(badge.id);
			slugs.add(badge.slug);

			expect(badge.svg).toContain('<svg xmlns="http://www.w3.org/2000/svg"');
			expect(badge.svg).toContain('linearGradient');
			expect(badge.svg).toContain('</svg>');

			const matches = [...badge.svg.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]);
			expect(matches.length).toBeGreaterThanOrEqual(2);
			for (const defId of matches) {
				expect(defIds.has(defId), `duplicate SVG def id "${defId}" in ${badge.slug}`).toBe(false);
				defIds.add(defId);
			}
		}
	});
});

describe('Permanent Account-to-Account Like System', () => {
	const userA = '100000000000000001';
	const userB = '100000000000000002';
	const userC = '100000000000000003';
	const userD = '100000000000000004';
	const deletedUser = '100000000000000099';
	const existingUsers = new Set([userA, userB, userC, userD]);
	const verifyTargetExists = async (id: string) => existingUsers.has(id);

	beforeEach(() => {
		resetAccountLikesTestState();
	});

	it('allows liking another account once, rejects duplicates, and allows liking unlimited different accounts', async () => {
		const first = await addPermanentAccountLike({likerUserId: userA, targetUserId: userB, verifyTargetExists});
		expect(first.ok).toBe(true);
		if (first.ok) {
			expect(first.status).toBe(201);
			expect(first.data).toEqual({user_id: userB, count: 1, liked_by_me: true});
		}

		const dup = await addPermanentAccountLike({likerUserId: userA, targetUserId: userB, verifyTargetExists});
		expect(dup.ok).toBe(false);
		if (!dup.ok) {
			expect(dup.status).toBe(409);
			expect(dup.code).toBe('ALREADY_LIKED');
			expect(dup.data?.count).toBe(1);
		}

		const toC = await addPermanentAccountLike({likerUserId: userA, targetUserId: userC, verifyTargetExists});
		const toD = await addPermanentAccountLike({likerUserId: userA, targetUserId: userD, verifyTargetExists});
		expect(toC.ok).toBe(true);
		expect(toD.ok).toBe(true);

		const summaryB = await getAccountLikesSummary(userB, userA);
		expect(summaryB).toEqual({user_id: userB, count: 1, liked_by_me: true});
		expect(Object.keys(summaryB).sort()).toEqual(['count', 'liked_by_me', 'user_id']);
	});

	it('prevents self-liking and liking missing/deleted accounts', async () => {
		const selfRes = await addPermanentAccountLike({likerUserId: userA, targetUserId: userA, verifyTargetExists});
		expect(selfRes.ok).toBe(false);
		if (!selfRes.ok) {
			expect(selfRes.status).toBe(400);
			expect(selfRes.code).toBe('CANNOT_LIKE_SELF');
		}

		const missingRes = await addPermanentAccountLike({likerUserId: userA, targetUserId: deletedUser, verifyTargetExists});
		expect(missingRes.ok).toBe(false);
		if (!missingRes.ok) {
			expect(missingRes.status).toBe(404);
			expect(missingRes.code).toBe('UNKNOWN_USER');
		}
	});

	it('atomically handles simultaneous duplicate like requests without inflating count', async () => {
		const results = await Promise.all(
			Array.from({length: 10}, () =>
				addPermanentAccountLike({
					likerUserId: userA,
					targetUserId: userB,
					verifyTargetExists,
					bypassRateLimit: true,
				}),
			),
		);
		const successes = results.filter((r) => r.ok);
		const conflicts = results.filter((r) => !r.ok && r.status === 409);
		expect(successes).toHaveLength(1);
		expect(conflicts).toHaveLength(9);

		const summary = await getAccountLikesSummary(userB, userA);
		expect(summary.count).toBe(1);
		expect(summary.liked_by_me).toBe(true);
	});

	it('applies single-integer admin like bonus without inflating real unique edges and respects later updates', async () => {
		await addPermanentAccountLike({likerUserId: userA, targetUserId: userB, verifyTargetExists});
		const seeded = await setAdminLikeBonus(userB, 17000, {onlyIfUnset: true});
		expect(seeded).toEqual({user_id: userB, real_count: 1, admin_bonus: 17000, count: 17001});

		// Reset to 0 explicitly, then verify onlyIfUnset does NOT overwrite 0 back to 17000
		const cleared = await setAdminLikeBonus(userB, 0, {onlyIfUnset: false});
		expect(cleared).toEqual({user_id: userB, real_count: 1, admin_bonus: 0, count: 1});
		const afterUnset = await setAdminLikeBonus(userB, 17000, {onlyIfUnset: true});
		expect(afterUnset).toEqual({user_id: userB, real_count: 1, admin_bonus: 0, count: 1});
	});
});

describe('Firebase Linked-Provider Account Recovery & Existing-User Reminder', () => {
	const projectId = 'sync-test-project';
	const cutoffIso = '2026-12-26T00:00:00.000Z';
	const existingUser1 = makeSnowflakeAt('2026-10-01T00:00:00.000Z', 1n);
	const existingUser2 = makeSnowflakeAt('2026-11-15T00:00:00.000Z', 2n);
	const newUser = makeSnowflakeAt('2026-12-26T12:00:00.000Z', 3n);

	let privateKey: CryptoKey;
	let jwks: ReturnType<typeof createLocalJWKSet>;

	async function mintFirebaseToken(overrides: {
		sub: string;
		provider?: string;
		providerIdentityId?: string;
		email?: string;
		emailVerified?: boolean;
		iss?: string;
		aud?: string;
		expOffsetSec?: number;
		jti?: string;
	}): Promise<string> {
		const now = Math.floor(Date.now() / 1000);
		const provider = overrides.provider ?? 'google.com';
		const identities: Record<string, Array<string>> = {};
		if (overrides.providerIdentityId) {
			identities[provider] = [overrides.providerIdentityId];
		}
		return new SignJWT({
			email: overrides.email ?? 'user@example.com',
			email_verified: overrides.emailVerified ?? true,
			auth_time: now - 5,
			firebase: {
				sign_in_provider: provider,
				identities,
			},
		})
			.setProtectedHeader({alg: 'RS256', kid: 'test-kid-1'})
			.setIssuer(overrides.iss ?? `https://securetoken.google.com/${projectId}`)
			.setAudience(overrides.aud ?? projectId)
			.setSubject(overrides.sub)
			.setIssuedAt(now - 5)
			.setExpirationTime(now + (overrides.expOffsetSec ?? 3600))
			.setJti(overrides.jti ?? Math.random().toString(36).slice(2))
			.sign(privateKey);
	}

	const verifyFn = (token: string) => verifyFirebaseIdToken(token, {projectId, jwks});

	beforeAll(async () => {
		const kp = await generateKeyPair('RS256');
		privateKey = kp.privateKey;
		const publicJwk = await exportJWK(kp.publicKey);
		publicJwk.kid = 'test-kid-1';
		publicJwk.alg = 'RS256';
		publicJwk.use = 'sig';
		jwks = createLocalJWKSet({keys: [publicJwk]});
	});

	beforeEach(() => {
		resetRecoveryBindingTestState(cutoffIso);
	});

	it('cryptographically verifies Google, Microsoft, and GitHub ID tokens and rejects invalid/expired/wrong-aud/unsupported tokens', async () => {
		for (const p of ['google.com', 'microsoft.com', 'github.com'] as const) {
			const tok = await mintFirebaseToken({sub: `uid-${p}`, provider: p, providerIdentityId: `pid-${p}`});
			const res = await verifyFn(tok);
			expect(res.ok).toBe(true);
		}

		const badIss = await mintFirebaseToken({sub: 'u1', iss: 'https://evil.example.com'});
		expect((await verifyFn(badIss)).ok).toBe(false);

		const badAud = await mintFirebaseToken({sub: 'u1', aud: 'other-project'});
		expect((await verifyFn(badAud)).ok).toBe(false);

		const expired = await mintFirebaseToken({sub: 'u1', expOffsetSec: -120});
		expect((await verifyFn(expired)).ok).toBe(false);

		const passwordProvider = await mintFirebaseToken({sub: 'u1', provider: 'password'});
		const pwRes = await verifyFn(passwordProvider);
		expect(pwRes.ok).toBe(false);
		if (!pwRes.ok) expect(pwRes.code).toBe('UNSUPPORTED_PROVIDER');
	});

	it('enforces uniqueness across accounts, blocks silent replacement, blocks replayed tokens, and guards unlinking only method', async () => {
		const googleTok = await mintFirebaseToken({sub: 'g-sub-1', provider: 'google.com', providerIdentityId: '111'});
		const linked = await linkRecoveryProvider({
			userId: existingUser1,
			idToken: googleTok,
			confirmReplace: false,
			verifyTokenFn: verifyFn,
		});
		expect(linked.ok).toBe(true);

		// Replay rejected
		const replay = await linkRecoveryProvider({
			userId: existingUser1,
			idToken: googleTok,
			confirmReplace: false,
			verifyTokenFn: verifyFn,
		});
		expect(replay.ok).toBe(false);
		if (!replay.ok) expect(replay.code).toBe('TOKEN_REPLAYED');

		// Same provider identity bound to a second SYNC account rejected
		const freshSameIdentity = await mintFirebaseToken({sub: 'g-sub-1', provider: 'google.com', providerIdentityId: '111'});
		const crossAccount = await linkRecoveryProvider({
			userId: existingUser2,
			idToken: freshSameIdentity,
			confirmReplace: false,
			verifyTokenFn: verifyFn,
		});
		expect(crossAccount.ok).toBe(false);
		if (!crossAccount.ok) expect(crossAccount.status).toBe(409);

		// Silent replacement rejected without explicit confirmReplace
		const msTok = await mintFirebaseToken({sub: 'ms-sub-1', provider: 'microsoft.com', providerIdentityId: '222'});
		const silentReplace = await linkRecoveryProvider({
			userId: existingUser1,
			idToken: msTok,
			confirmReplace: false,
			verifyTokenFn: verifyFn,
		});
		expect(silentReplace.ok).toBe(false);
		if (!silentReplace.ok) expect(silentReplace.code).toBe('CONFIRM_REPLACE_REQUIRED');

		// Explicit replacement succeeds
		const confirmedReplace = await linkRecoveryProvider({
			userId: existingUser1,
			idToken: await mintFirebaseToken({sub: 'ms-sub-1', provider: 'microsoft.com', providerIdentityId: '222'}),
			confirmReplace: true,
			verifyTokenFn: verifyFn,
		});
		expect(confirmedReplace.ok).toBe(true);
		if (confirmedReplace.ok) expect(confirmedReplace.replaced).toBe(true);

		// Unlink blocked when it is the only recovery method
		const unlinkBlocked = await unlinkRecoveryProvider({
			userId: existingUser1,
			hasRecoveryKit: false,
			confirmUnlink: true,
			acknowledgeOnlyMethod: false,
		});
		expect(unlinkBlocked.ok).toBe(false);
		if (!unlinkBlocked.ok) expect(unlinkBlocked.code).toBe('ONLY_RECOVERY_METHOD');

		// Unlink allowed when acknowledged
		const unlinkOk = await unlinkRecoveryProvider({
			userId: existingUser1,
			hasRecoveryKit: false,
			confirmUnlink: true,
			acknowledgeOnlyMethod: true,
		});
		expect(unlinkOk.ok).toBe(true);
	});

	it('rejects email-only matches and cross-account identities, and consumes single-use reset tokens', async () => {
		const linkTok = await mintFirebaseToken({
			sub: 'real-sub',
			provider: 'google.com',
			providerIdentityId: 'gid-real',
			email: 'owner@example.com',
			emailVerified: true,
		});
		await linkRecoveryProvider({
			userId: existingUser1,
			idToken: linkTok,
			confirmReplace: false,
			verifyTokenFn: verifyFn,
		});

		const started = await startForgotProviderRecovery({
			login: 'owner',
			clientIp: '127.0.0.1',
			resolveUserIdByLogin: async (h) => (h === 'owner' ? existingUser1 : null),
		});
		expect(started.ok).toBe(true);
		if (!started.ok) return;

		// Same email, DIFFERENT immutable sub -> MUST BE REJECTED!
		const emailOnlyTok = await mintFirebaseToken({
			sub: 'attacker-sub',
			provider: 'google.com',
			providerIdentityId: 'gid-attacker',
			email: 'owner@example.com',
			emailVerified: true,
		});
		const emailMismatch = await verifyForgotProviderRecovery({
			transactionId: started.transaction_id,
			idToken: emailOnlyTok,
			clientIp: '127.0.0.1',
			verifyTokenFn: verifyFn,
		});
		expect(emailMismatch.ok).toBe(false);
		if (!emailMismatch.ok) expect(emailMismatch.status).toBe(401);

		// Valid exact linked identity succeeds
		const goodTok = await mintFirebaseToken({
			sub: 'real-sub',
			provider: 'google.com',
			providerIdentityId: 'gid-real',
			email: 'different-alias@example.com',
			emailVerified: true,
		});
		const verified = await verifyForgotProviderRecovery({
			transactionId: started.transaction_id,
			idToken: goodTok,
			clientIp: '127.0.0.1',
			verifyTokenFn: verifyFn,
		});
		expect(verified.ok).toBe(true);
		if (!verified.ok) return;

		// Consume reset token once -> succeeds; second time -> rejected
		const firstConsume = await consumeVerifiedRecoveryTransaction({
			transactionId: started.transaction_id,
			resetToken: verified.reset_token,
		});
		expect(firstConsume).toEqual({ok: true, userId: existingUser1});

		const secondConsume = await consumeVerifiedRecoveryTransaction({
			transactionId: started.transaction_id,
			resetToken: verified.reset_token,
		});
		expect(secondConsume.ok).toBe(false);
	});

	it('targets the one-time binding reminder strictly at pre-rollout unlinked non-dismissed accounts', async () => {
		expect((await getReminderState(existingUser1)).eligible).toBe(true);
		expect((await getReminderState(newUser)).eligible).toBe(false);

		// Dismiss existingUser1 -> no longer eligible
		await dismissBindingReminder(existingUser1);
		expect((await getReminderState(existingUser1)).eligible).toBe(false);

		// Link provider on existingUser2 -> no longer eligible
		expect((await getReminderState(existingUser2)).eligible).toBe(true);
		const tok = await mintFirebaseToken({sub: 'github-1', provider: 'github.com', providerIdentityId: 'ghid-1'});
		await linkRecoveryProvider({userId: existingUser2, idToken: tok, confirmReplace: false, verifyTokenFn: verifyFn});
		expect((await getReminderState(existingUser2)).eligible).toBe(false);
	});
});
