// SPDX-License-Identifier: AGPL-3.0-or-later

import {
	findSynciaBroadcastByIdempotencyKey,
	hasPermission,
	listSynciaBroadcasts,
	recordSynciaBroadcast,
	resetPlatformTestState,
} from '@app/api/admin/SyncPlatformService';
import {deliverSynciaBroadcast, isSynciaBroadcastEligible} from '@app/api/admin/SynciaBroadcastService';
import {createUserID} from '@app/api/BrandedTypes';
import {SYSTEM_USER_ID} from '@app/api/constants/Core';
import {EMPTY_USER_ROW} from '@app/api/database/types/UserTypes';
import {User} from '@app/api/models/User';
import {UserFlags} from '@fluxer/constants/src/UserConstants';
import {beforeEach, describe, expect, it} from 'vitest';

function makeUser(overrides: Partial<ConstructorParameters<typeof User>[0]> = {}): User {
	return new User({
		...EMPTY_USER_ROW,
		user_id: createUserID(123456n),
		username: 'alice',
		discriminator: 1,
		bot: false,
		system: false,
		flags: 0n,
		...overrides,
	});
}

describe('SynciaBroadcastService', () => {
	beforeEach(() => {
		resetPlatformTestState();
	});

	it('restricts broadcast:send permission to owner only', () => {
		expect(hasPermission('owner', 'broadcast:send')).toBe(true);
		expect(hasPermission('admin', 'broadcast:send')).toBe(false);
		expect(hasPermission('moderator', 'broadcast:send')).toBe(false);
		expect(hasPermission('reviewer', 'broadcast:send')).toBe(false);
	});

	it('filters ineligible users accurately', () => {
		const now = Date.now();
		expect(isSynciaBroadcastEligible(makeUser(), now)).toBe(true);
		expect(isSynciaBroadcastEligible(makeUser({user_id: SYSTEM_USER_ID}), now)).toBe(false);
		expect(isSynciaBroadcastEligible(makeUser({bot: true}), now)).toBe(false);
		expect(isSynciaBroadcastEligible(makeUser({system: true}), now)).toBe(false);
		expect(isSynciaBroadcastEligible(makeUser({pending_deletion_at: new Date(now)}), now)).toBe(false);
		expect(isSynciaBroadcastEligible(makeUser({flags: UserFlags.DELETED}), now)).toBe(false);
		expect(isSynciaBroadcastEligible(makeUser({flags: UserFlags.SELF_DELETED}), now)).toBe(false);
		expect(isSynciaBroadcastEligible(makeUser({flags: UserFlags.DISABLED}), now)).toBe(false);
		expect(isSynciaBroadcastEligible(makeUser({temp_banned_until: new Date(now + 60_000)}), now)).toBe(false);
		expect(isSynciaBroadcastEligible(makeUser({temp_banned_until: new Date(now - 60_000)}), now)).toBe(true);
	});

	it('delivers in batches and isolates per-recipient failures', async () => {
		const ids = [createUserID(1n), createUserID(2n), createUserID(3n), createUserID(4n)];
		const delivered: Array<string> = [];
		const result = await deliverSynciaBroadcast({
			recipientIds: ids,
			concurrency: 2,
			sendOne: async (id) => {
				if (id === 2n) throw new Error('simulated failure');
				delivered.push(id.toString());
			},
		});
		expect(result.sentCount).toBe(3);
		expect(result.failedCount).toBe(1);
		expect(result.failedUserIds).toEqual(['2']);
		expect(delivered.sort()).toEqual(['1', '3', '4']);
	});

	it('records broadcast history with idempotency lookup', async () => {
		const saved = await recordSynciaBroadcast({
			actor: {userId: '100', username: 'gigaboiz', role: 'owner', ipHash: 'abcd'},
			mode: 'all',
			content: 'Hey everyone! Maintenance is done 💜',
			idempotencyKey: 'idem-1',
			totalEligible: 10,
			sentCount: 9,
			skippedCount: 2,
			failedCount: 1,
		});
		expect(saved.sentCount).toBe(9);
		const history = await listSynciaBroadcasts();
		expect(history).toHaveLength(1);
		expect(history[0]?.broadcastId).toBe(saved.broadcastId);
		const dup = await findSynciaBroadcastByIdempotencyKey('idem-1');
		expect(dup?.broadcastId).toBe(saved.broadcastId);
		expect(await findSynciaBroadcastByIdempotencyKey('missing')).toBeNull();
	});
});
