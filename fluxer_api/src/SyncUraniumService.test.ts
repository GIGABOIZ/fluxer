// SPDX-License-Identifier: AGPL-3.0-or-later

import crypto from 'node:crypto';
import {afterEach, describe, expect, it} from 'vitest';
import {
	SyncUraniumService,
	UraniumError,
	type SyncUraniumPersistence,
	type SyncUraniumState,
	verifyRewardedAdSignature,
} from './SyncUraniumService';

function createMemoryPersistence(): SyncUraniumPersistence {
	let data: SyncUraniumState | null = null;
	let ver = 0;
	return {
		async read() {
			if (!data) {
				return {
					state: {
						version: 1,
						config: {
							adsEnabled: true,
							adRewardAmount: 25,
							dailyEarnLimit: 100,
							hourlyAdLimit: 2,
							adCooldownSeconds: 5,
							updatedAt: null,
							updatedBy: null,
						},
						wallets: {},
						transactions: [],
						usedIdempotencyKeys: {},
						packs: {},
						decorations: {},
						inventory: {},
						adSessions: {},
						suspiciousFlags: [],
					},
					etag: String(ver),
				};
			}
			return {state: structuredClone(data), etag: String(ver)};
		},
		async write(state, etag) {
			if (etag !== String(ver)) {
				throw new Error('CAS mismatch');
			}
			ver += 1;
			data = structuredClone(state);
			return {etag: String(ver)};
		},
	};
}

describe('SyncUraniumService', () => {
	const originalSecret = process.env.SYNC_REWARDED_AD_WEBHOOK_SECRET;

	afterEach(() => {
		if (originalSecret === undefined) {
			delete process.env.SYNC_REWARDED_AD_WEBHOOK_SECRET;
		} else {
			process.env.SYNC_REWARDED_AD_WEBHOOK_SECRET = originalSecret;
		}
	});

	it('defaults wallet balance to 0 and privacy to disabled, enforcing privacy for visitors', async () => {
		const service = new SyncUraniumService(createMemoryPersistence());
		const summary = await service.getWalletSummary('1001');
		expect(summary.wallet.balance).toBe(0);
		expect(summary.wallet.show_balance_on_profile).toBe(false);

		const visitorView = await service.getProfileUraniumAndDecorations('1001', '2002');
		expect('balance' in visitorView).toBe(false);
		expect(visitorView.show_balance_on_profile).toBe(false);

		const ownerView = await service.getProfileUraniumAndDecorations('1001', '1001');
		expect(ownerView.balance).toBe(0);

		await service.setPrivacy('1001', true);
		const visitorAfterEnable = await service.getProfileUraniumAndDecorations('1001', '2002');
		expect(visitorAfterEnable.show_balance_on_profile).toBe(true);
		expect(visitorAfterEnable.balance).toBe(0);
	});

	it('rewards ads atomically, prevents duplicate replay, and enforces hourly limits', async () => {
		const service = new SyncUraniumService(createMemoryPersistence());
		const session1 = await service.startAdSession('1001');
		expect(session1.reward_amount).toBe(25);

		const reward1 = await service.completeVerifiedAdReward({
			sessionId: session1.session_id,
			providerTxId: 'tx_abc_1',
			source: 'webhook',
		});
		expect(reward1.duplicate).toBe(false);
		expect(reward1.balance).toBe(25);

		// Duplicate replay must NOT award again and must log suspicious activity
		const replay = await service.completeVerifiedAdReward({
			sessionId: session1.session_id,
			providerTxId: 'tx_abc_1',
			source: 'webhook',
		});
		expect(replay.duplicate).toBe(true);
		expect(replay.reward_amount).toBe(0);
		expect(replay.balance).toBe(25);

		const overview = await service.getAdminOverview();
		expect(overview.suspicious_flags.length).toBeGreaterThan(0);

		// Immediate cooldown retry must be rejected
		await expect(service.startAdSession('1001')).rejects.toThrow(UraniumError);
	});

	it('prevents cancelling or expired sessions from being rewarded', async () => {
		const service = new SyncUraniumService(createMemoryPersistence());
		const session = await service.startAdSession('1001');
		await service.cancelAdSession('1001', session.session_id);
		await expect(
			service.completeVerifiedAdReward({
				sessionId: session.session_id,
				providerTxId: 'tx_cancel',
				source: 'webhook',
			}),
		).rejects.toThrow(UraniumError);
	});

	it('handles atomic pack purchases, prevents double-purchase, negative balance, and unauthorized equip', async () => {
		const service = new SyncUraniumService(createMemoryPersistence());
		const pack = await service.createPack(
			{
				name: 'Cyberpunk Collection',
				description: 'Test pack',
				category: 'animated_frame',
				rarity: 'legendary',
				priceUranium: 100,
				published: true,
			},
			'admin',
		);
		const deco = await service.createDecoration({
			pack_id: pack.id,
			name: 'Neon Halo',
			category: 'animated_frame',
			animation_type: 'glow',
		});

		// Cannot equip unowned decoration
		await expect(service.equipDecoration('1001', 'animated_frame', deco.id)).rejects.toThrow(UraniumError);

		// Cannot buy with insufficient balance
		await expect(service.purchasePack('1001', pack.id, 'idem_1')).rejects.toThrow(UraniumError);

		// Admin grants 150 U
		const adjusted = await service.adminAdjustBalance('1001', 150, 'Initial grant', 'owner');
		expect(adjusted.balance).toBe(150);

		// First purchase succeeds
		const purchase = await service.purchasePack('1001', pack.id, 'idem_2');
		expect(purchase.duplicate).toBe(false);
		expect(purchase.balance).toBe(50);

		// Duplicate idempotency key returns duplicate=true with no double charge
		const dup = await service.purchasePack('1001', pack.id, 'idem_2');
		expect(dup.duplicate).toBe(true);
		expect(dup.balance).toBe(50);

		// Different key on already owned pack is rejected
		await expect(service.purchasePack('1001', pack.id, 'idem_3')).rejects.toThrow(UraniumError);

		// Now equip succeeds and shows up on profile without leaking balance when private
		await service.equipDecoration('1001', 'animated_frame', deco.id);
		const profile = await service.getProfileUraniumAndDecorations('1001', '2002');
		expect('balance' in profile).toBe(false);
		expect(profile.equipped.animated_frame?.id).toBe(deco.id);

		// Admin negative balance protection
		await expect(service.adminAdjustBalance('1001', -100, 'Too large debit', 'owner')).rejects.toThrow(UraniumError);
	});

	it('blocks rewarded ads immediately when disabled by admin', async () => {
		const service = new SyncUraniumService(createMemoryPersistence());
		await service.updateConfig({adsEnabled: false}, 'admin');
		await expect(service.startAdSession('1001')).rejects.toThrow(UraniumError);
	});

	it('verifies HMAC-SHA256 webhook signatures securely', () => {
		process.env.SYNC_REWARDED_AD_WEBHOOK_SECRET = 'test_secret_value';
		const raw = JSON.stringify({session_id: 'ads_123', provider_tx_id: 'tx_1'});
		const validSig = crypto.createHmac('sha256', 'test_secret_value').update(raw).digest('hex');
		expect(verifyRewardedAdSignature(raw, validSig)).toBe(true);
		expect(verifyRewardedAdSignature(raw, `sha256=${validSig}`)).toBe(true);
		expect(verifyRewardedAdSignature(raw, 'deadbeef')).toBe(false);
		expect(verifyRewardedAdSignature(raw, null)).toBe(false);
	});
});
