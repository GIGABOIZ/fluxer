// SPDX-License-Identifier: AGPL-3.0-or-later

import crypto from 'node:crypto';
import {hasPermission} from '@app/api/admin/SyncPlatformService';
import {
	computeHmacSignature,
	extractAdMobSignedQueryMessage,
	type RewardedAdCallbackPayload,
	type RewardedAdProviderAdapter,
	type SyncPlatformId,
	verifyAdMobSsvSignature,
	verifyHmacSignature,
} from '@app/api/rewards/AdProviders';
import {
	adjustUserUraniumByAdmin,
	applyEquippedDecorations,
	equipOrUnequipDecoration,
	getAdAvailability,
	getEquippedDecorationsMap,
	getShopCatalogForUser,
	getWalletSnapshot,
	listSuspiciousRewardEvents,
	processVerifiedAdCallback,
	purchaseDecoration,
	resetRewardsTestState,
	startAdRewardSession,
	updateDecorationOverride,
	updateRewardsAdminConfig,
} from '@app/api/rewards/SyncRewardsService';
import {beforeEach, describe, expect, it} from 'vitest';

const TEST_SECRET = 'test-signing-secret-for-unit-tests-only-123456';

function createTestProvider(supported: ReadonlyArray<SyncPlatformId> = ['web', 'android_apk']): RewardedAdProviderAdapter {
	return {
		id: 'test_signed_s2s',
		displayName: 'Test Signed S2S Provider',
		supportedPlatforms: supported,
		isConfigured: () => true,
		getClientLaunchConfig: (platform) => ({platform, placement_id: 'unit-test'}),
		verifyCallback: (payload) => verifyHmacSignature(TEST_SECRET, payload),
	};
}

function signCallback(fields: {
	sessionId: string;
	userId: string;
	providerTransactionId: string;
	timestamp?: string;
	secret?: string;
}): RewardedAdCallbackPayload {
	const timestamp = fields.timestamp ?? String(Date.now());
	const secret = fields.secret ?? TEST_SECRET;
	const signature = computeHmacSignature(secret, {
		sessionId: fields.sessionId,
		userId: fields.userId,
		providerTransactionId: fields.providerTransactionId,
		timestamp,
	});
	return {
		sessionId: fields.sessionId,
		userId: fields.userId,
		providerTransactionId: fields.providerTransactionId,
		timestamp,
		signature,
	};
}

describe('SYNC Rewards, Uranium Wallet & Decoration Shop', () => {
	beforeEach(() => {
		resetRewardsTestState();
	});

	it('enforces rewards:manage RBAC strictly for owner and admin', () => {
		expect(hasPermission('owner', 'rewards:manage')).toBe(true);
		expect(hasPermission('admin', 'rewards:manage')).toBe(true);
		expect(hasPermission('moderator', 'rewards:manage')).toBe(false);
		expect(hasPermission('reviewer', 'rewards:manage')).toBe(false);
	});

	it('returns unavailable message and blocks session start when ads are disabled or no provider is configured', async () => {
		const availDefault = await getAdAvailability('u1', 'web', undefined, []);
		expect(availDefault.available).toBe(false);
		expect(availDefault.reason).toBe('ADS_DISABLED');
		expect(availDefault.message).toBe('No advertisements are available right now. Please try again later.');

		await updateRewardsAdminConfig({actorUserId: 'admin', adsEnabled: true});
		const availNoProvider = await getAdAvailability('u1', 'linux_tar_gz', undefined, [createTestProvider(['web'])]);
		expect(availNoProvider.available).toBe(false);
		expect(availNoProvider.reason).toBe('NO_PROVIDER');
		expect(availNoProvider.message).toBe('No advertisements are available right now. Please try again later.');

		const startFail = await startAdRewardSession({userId: 'u1', platformRaw: 'linux_tar_gz'}, undefined, [
			createTestProvider(['web']),
		]);
		expect(startFail.ok).toBe(false);
		if (!startFail.ok) expect(startFail.code).toBe('NO_PROVIDER');
	});

	it('completes full verified ad reward -> atomic shop purchase -> equip -> public profile flow', async () => {
		const providers = [createTestProvider(['web', 'android_apk'])];
		await updateRewardsAdminConfig({
			actorUserId: 'owner',
			adsEnabled: true,
			uraniumPerAd: 50,
			dailyAdLimit: 2,
		});

		const sessionRes = await startAdRewardSession({userId: 'u1', platformRaw: 'web'}, undefined, providers);
		expect(sessionRes.ok).toBe(true);
		if (!sessionRes.ok) return;

		const cb = signCallback({
			sessionId: sessionRes.session.sessionId,
			userId: 'u1',
			providerTransactionId: 'tx-001',
		});
		const creditRes = await processVerifiedAdCallback(
			{providerId: 'test_signed_s2s', payload: cb, ipHash: 'ip1'},
			undefined,
			providers,
		);
		expect(creditRes.ok).toBe(true);
		if (!creditRes.ok) return;
		expect(creditRes.duplicate).toBe(false);
		expect(creditRes.wallet.balance).toBe(50);

		// Wallet syncs identically on Android APK
		const androidWallet = await getWalletSnapshot('u1', 'android_apk', undefined, providers);
		expect(androidWallet.balance).toBe(50);
		expect(androidWallet.lifetime_earned).toBe(50);
		expect(androidWallet.daily_remaining).toBe(1);

		// Duplicate callback does NOT double-credit
		const dupRes = await processVerifiedAdCallback(
			{providerId: 'test_signed_s2s', payload: cb, ipHash: 'ip1'},
			undefined,
			providers,
		);
		expect(dupRes.ok).toBe(true);
		if (dupRes.ok) {
			expect(dupRes.duplicate).toBe(true);
			expect(dupRes.wallet.balance).toBe(50);
		}

		// Purchase Basic Frame (50 Uranium)
		const buyRes = await purchaseDecoration({userId: 'u1', decorationId: 'frame_neon_ring', platformRaw: 'android_apk'});
		expect(buyRes.ok).toBe(true);
		if (!buyRes.ok) return;
		expect(buyRes.balance).toBe(0);

		// Duplicate purchase rejected
		const buyAgain = await purchaseDecoration({userId: 'u1', decorationId: 'frame_neon_ring'});
		expect(buyAgain.ok).toBe(false);
		if (!buyAgain.ok) expect(buyAgain.code).toBe('ALREADY_OWNED');

		// Insufficient Uranium blocked
		const buyExpensive = await purchaseDecoration({userId: 'u1', decorationId: 'anim_cyber_pulse'});
		expect(buyExpensive.ok).toBe(false);
		if (!buyExpensive.ok) expect(buyExpensive.code).toBe('INSUFFICIENT_URANIUM');

		// Equip owned frame succeeds; unowned frame fails
		const eqFail = await equipOrUnequipDecoration({userId: 'u1', decorationId: 'anim_cyber_pulse', slot: 'frame'});
		expect(eqFail.ok).toBe(false);
		const eqOk = await equipOrUnequipDecoration({userId: 'u1', decorationId: 'frame_neon_ring', slot: 'frame'});
		expect(eqOk.ok).toBe(true);

		const pubMap = await getEquippedDecorationsMap(['u1', 'u2']);
		expect(pubMap.u1?.frame?.id).toBe('frame_neon_ring');
		expect(pubMap.u2?.frame).toBeNull();

		const shop = await getShopCatalogForUser('u1');
		const frame = shop.items.find((i) => i.id === 'frame_neon_ring');
		expect(frame?.owned).toBe(true);
		expect(frame?.equipped).toBe(true);

		// Unequip works
		const uneq = await equipOrUnequipDecoration({userId: 'u1', decorationId: null, slot: 'frame'});
		expect(uneq.ok).toBe(true);
		const pubAfter = await getEquippedDecorationsMap(['u1']);
		expect(pubAfter.u1?.frame).toBeNull();
	});

	it('rejects invalid signatures, replayed transactions, and logs suspicious activity', async () => {
		const providers = [createTestProvider(['web'])];
		await updateRewardsAdminConfig({actorUserId: 'owner', adsEnabled: true, uraniumPerAd: 10, dailyAdLimit: 5});

		const s1 = await startAdRewardSession({userId: 'u1', platformRaw: 'web'}, undefined, providers);
		const s2 = await startAdRewardSession({userId: 'u1', platformRaw: 'web'}, undefined, providers);
		if (!s1.ok || !s2.ok) throw new Error('expected sessions');

		// Bad signature
		const bad = signCallback({
			sessionId: s1.session.sessionId,
			userId: 'u1',
			providerTransactionId: 'bad-tx',
			secret: 'wrong-secret',
		});
		const badRes = await processVerifiedAdCallback({providerId: 'test_signed_s2s', payload: bad, ipHash: 'ipX'}, undefined, providers);
		expect(badRes.ok).toBe(false);
		if (!badRes.ok) expect(badRes.status).toBe(403);

		// Valid s1 claim
		const good1 = signCallback({
			sessionId: s1.session.sessionId,
			userId: 'u1',
			providerTransactionId: 'shared-tx',
		});
		expect((await processVerifiedAdCallback({providerId: 'test_signed_s2s', payload: good1, ipHash: 'ip1'}, undefined, providers)).ok).toBe(true);

		// Replay same providerTransactionId against s2
		const replay = signCallback({
			sessionId: s2.session.sessionId,
			userId: 'u1',
			providerTransactionId: 'shared-tx',
		});
		const replayRes = await processVerifiedAdCallback({providerId: 'test_signed_s2s', payload: replay, ipHash: 'ip1'}, undefined, providers);
		expect(replayRes.ok).toBe(false);
		if (!replayRes.ok) expect(replayRes.code).toBe('DUPLICATE_CALLBACK');

		const suspicious = await listSuspiciousRewardEvents();
		expect(suspicious.length).toBeGreaterThanOrEqual(2);
		expect(suspicious.some((e) => e.reason === 'SIGNATURE_MISMATCH')).toBe(true);
		expect(suspicious.some((e) => e.reason === 'REPLAYED_PROVIDER_TRANSACTION')).toBe(true);
	});

	it('enforces daily earning limit across platforms and rejects expired callback timestamps', async () => {
		const providers = [createTestProvider(['web', 'android_apk'])];
		await updateRewardsAdminConfig({actorUserId: 'owner', adsEnabled: true, uraniumPerAd: 5, dailyAdLimit: 1});

		const sWeb = await startAdRewardSession({userId: 'u9', platformRaw: 'web'}, undefined, providers);
		if (!sWeb.ok) throw new Error('expected session');

		const stale = signCallback({
			sessionId: sWeb.session.sessionId,
			userId: 'u9',
			providerTransactionId: 'stale-tx',
			timestamp: String(Date.now() - 3600_000),
		});
		const staleRes = await processVerifiedAdCallback({providerId: 'test_signed_s2s', payload: stale, ipHash: null}, undefined, providers);
		expect(staleRes.ok).toBe(false);
		if (!staleRes.ok) expect(staleRes.code).toBe('CALLBACK_TIMESTAMP_EXPIRED');

		const okCb = signCallback({
			sessionId: sWeb.session.sessionId,
			userId: 'u9',
			providerTransactionId: 'web-ok',
		});
		expect((await processVerifiedAdCallback({providerId: 'test_signed_s2s', payload: okCb, ipHash: null}, undefined, providers)).ok).toBe(true);

		// Switching to Android APK must NOT bypass the daily limit
		const sApk = await startAdRewardSession({userId: 'u9', platformRaw: 'android_apk'}, undefined, providers);
		expect(sApk.ok).toBe(false);
		if (!sApk.ok) expect(sApk.code).toBe('DAILY_LIMIT_REACHED');
	});

	it('prevents double-spend under concurrent purchases and blocks negative admin revokes', async () => {
		await adjustUserUraniumByAdmin({
			targetUserId: 'u-race',
			amount: 50,
			type: 'admin_grant',
			reason: 'Initial test grant',
			actorUserId: 'owner',
			actorUsername: 'gigaboiz',
		});

		const [r1, r2] = await Promise.all([
			purchaseDecoration({userId: 'u-race', decorationId: 'frame_neon_ring'}),
			purchaseDecoration({userId: 'u-race', decorationId: 'frame_amber_orbit'}),
		]);
		const wins = [r1, r2].filter((r) => r.ok).length;
		expect(wins).toBe(1);
		const snap = await getWalletSnapshot('u-race', 'web');
		expect(snap.balance).toBe(0);

		const revokeFail = await adjustUserUraniumByAdmin({
			targetUserId: 'u-race',
			amount: 10,
			type: 'admin_revoke',
			reason: 'Should fail negative check',
			actorUserId: 'owner',
			actorUsername: 'gigaboiz',
		});
		expect(revokeFail.ok).toBe(false);
		if (!revokeFail.ok) expect(revokeFail.code).toBe('NEGATIVE_BALANCE_BLOCKED');

		// Admin price override & lock
		await updateDecorationOverride({decorationId: 'frame_frost_border', priceUranium: 80, locked: true, actorUserId: 'owner'});
		await adjustUserUraniumByAdmin({
			targetUserId: 'u-race',
			amount: 100,
			type: 'promo_reward',
			reason: 'Launch promo',
			actorUserId: 'owner',
			actorUsername: 'gigaboiz',
		});
		const lockedBuy = await purchaseDecoration({userId: 'u-race', decorationId: 'frame_frost_border'});
		expect(lockedBuy.ok).toBe(false);
		if (!lockedBuy.ok) expect(lockedBuy.code).toBe('LOCKED');
	});

	it('verifies real Google AdMob SSV ECDSA P-256 query signatures and rejects tampering', async () => {
		const {publicKey, privateKey} = crypto.generateKeyPairSync('ec', {namedCurve: 'prime256v1'});
		const pemPub = publicKey.export({type: 'spki', format: 'pem'}).toString();
		const ts = String(Date.now());
		const rawQuery = `?ad_network=5450213213286189855&ad_unit=4220703490&custom_data=sess-123&reward_amount=5&reward_item=Uranium&timestamp=${ts}&transaction_id=admob-tx-1&user_id=user-42`;
		const signedMsg = extractAdMobSignedQueryMessage(`${rawQuery}&signature=placeholder&key_id=1`);
		expect(signedMsg).toBe(rawQuery.slice(1));
		const sig = crypto.sign('sha256', Buffer.from(signedMsg!, 'utf8'), privateKey).toString('base64url');

		const validRes = await verifyAdMobSsvSignature(
			{
				sessionId: 'sess-123',
				userId: 'user-42',
				providerTransactionId: 'admob-tx-1',
				timestamp: ts,
				signature: sig,
				keyId: '1',
				signedMessage: signedMsg!,
			},
			async (keyId) => (keyId === '1' ? pemPub : null),
		);
		expect(validRes.valid).toBe(true);

		const tamperedRes = await verifyAdMobSsvSignature(
			{
				sessionId: 'sess-123',
				userId: 'user-999',
				providerTransactionId: 'admob-tx-1',
				timestamp: ts,
				signature: sig,
				keyId: '1',
				signedMessage: signedMsg!.replace('user-42', 'user-999'),
			},
			async (keyId) => (keyId === '1' ? pemPub : null),
		);
		expect(tamperedRes.valid).toBe(false);
		expect(tamperedRes.reason).toBe('ADMOB_SIGNATURE_MISMATCH');

		// AdMob Console "Verify URL" ping (valid Google signature, empty custom_data/user_id) returns 200 OK with 0 Uranium credited
		const admobVerifyAdapter: RewardedAdProviderAdapter = {
			id: 'google_admob_ssv',
			displayName: 'Google AdMob Rewarded (Android SSV)',
			supportedPlatforms: ['android_apk'],
			isConfigured: () => true,
			getClientLaunchConfig: () => ({}),
			verifyCallback: (payload) =>
				verifyAdMobSsvSignature(payload, async (keyId) => (keyId === '1' ? pemPub : null)),
		};
		const pingRes = await processVerifiedAdCallback(
			{
				providerId: 'google_admob_ssv',
				payload: {
					sessionId: '',
					userId: '',
					providerTransactionId: 'verify-ping-1',
					timestamp: ts,
					signature: sig,
					keyId: '1',
					signedMessage: signedMsg!,
				},
				ipHash: 'google-ip',
			},
			undefined,
			[admobVerifyAdapter],
		);
		expect(pingRes.ok).toBe(true);
		if (pingRes.ok) {
			expect(pingRes.verificationOnly).toBe(true);
			expect(pingRes.transaction).toBeNull();
			expect(pingRes.wallet).toBeNull();
		}
	});

	it('atomically saves full 4-slot loadout including profile background and rejects unowned items without mutating saved state', async () => {
		await adjustUserUraniumByAdmin({
			targetUserId: 'u-studio',
			amount: 500,
			type: 'admin_grant',
			reason: 'Studio test grant',
			actorUserId: 'owner',
			actorUsername: 'gigaboiz',
		});

		const buyFrame = await purchaseDecoration({userId: 'u-studio', decorationId: 'frame_neon_ring'});
		const buyBg = await purchaseDecoration({userId: 'u-studio', decorationId: 'bg_midnight_grid'});
		expect(buyFrame.ok && buyBg.ok).toBe(true);

		// Atomic apply succeeds for owned frame + background
		const applyOk = await applyEquippedDecorations({
			userId: 'u-studio',
			loadout: {frame: 'frame_neon_ring', background: 'bg_midnight_grid'},
		});
		expect(applyOk.ok).toBe(true);
		if (applyOk.ok) {
			expect(applyOk.equipped.frame).toBe('frame_neon_ring');
			expect(applyOk.equipped.background).toBe('bg_midnight_grid');
		}

		// Attempting to sneak in an unowned effect rejects atomically and preserves previous saved loadout
		const applyFail = await applyEquippedDecorations({
			userId: 'u-studio',
			loadout: {frame: null, effect: 'fx_aurora_drift'},
		});
		expect(applyFail.ok).toBe(false);
		if (!applyFail.ok) expect(applyFail.code).toBe('NOT_OWNED');

		const pubMap = await getEquippedDecorationsMap(['u-studio']);
		expect(pubMap['u-studio']?.frame?.id).toBe('frame_neon_ring');
		expect(pubMap['u-studio']?.background?.id).toBe('bg_midnight_grid');
		expect(pubMap['u-studio']?.effect).toBeNull();

		// Slot mismatch rejected
		const mismatch = await applyEquippedDecorations({
			userId: 'u-studio',
			loadout: {name: 'bg_midnight_grid'},
		});
		expect(mismatch.ok).toBe(false);
		if (!mismatch.ok) expect(mismatch.code).toBe('SLOT_MISMATCH');
	});
});
