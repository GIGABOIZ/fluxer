// SPDX-License-Identifier: AGPL-3.0-or-later

import {
	applySynciaShortcuts,
	cancelScheduledBroadcast,
	claimPendingWelcomeBroadcastsForUser,
	composeSynciaRichMessage,
	createAutomationBroadcast,
	createPollInputFromRaw,
	getDueScheduledBroadcasts,
	isSafeMediaUrl,
	markBroadcastDeleted,
	resetSynciaAutomationTestState,
	setSynciaPollClosed,
	toggleWelcomeForBroadcast,
	voteSynciaPoll,
} from '@app/api/admin/SynciaAutomationService';
import {beforeEach, describe, expect, it} from 'vitest';

describe('SynciaAutomationService', () => {
	beforeEach(() => {
		resetSynciaAutomationTestState();
	});

	it('resolves template shortcuts safely and case-insensitively', () => {
		const rendered = applySynciaShortcuts(
			'Hey [displayname] (@[USERNAME])! ID=[userid], [mention], [date], users=[usercount], servers=[servercount].',
			{
				username: 'arush442010',
				displayName: 'Arush',
				userId: '12345',
				userCount: 42,
				serverCount: 7,
				date: new Date('2027-01-01T12:00:00Z'),
			},
		);
		expect(rendered).toBe(
			'Hey Arush (@arush442010)! ID=12345, <@12345>, 2027-01-01, users=42, servers=7.',
		);
	});

	it('validates media URLs and composes rich markers cleanly', () => {
		expect(isSafeMediaUrl('https://cdn.example.com/a.gif')).toBe(true);
		expect(isSafeMediaUrl('/api/media/abc.webp')).toBe(true);
		expect(isSafeMediaUrl('javascript:alert(1)')).toBe(false);
		expect(isSafeMediaUrl('data:text/html,<script>')).toBe(false);

		const msg = composeSynciaRichMessage({
			renderedText: 'Hello!',
			gifUrl: 'https://cdn.example.com/wave.gif',
			attachments: [{kind: 'file', url: 'https://cdn.example.com/guide.pdf', label: 'Guide'}],
			pollId: 'poll1234',
		});
		expect(msg).toContain('[[SYNC_GIF:https://cdn.example.com/wave.gif]]');
		expect(msg).toContain('[[SYNC_ATT:file|https://cdn.example.com/guide.pdf|Guide]]');
		expect(msg).toContain('[[SYNC_POLL:poll1234]]');
	});

	it('supports interactive poll voting, percentages, single-choice guard, and closing', async () => {
		const pollInput = createPollInputFromRaw({
			question: 'Favorite SYNC theme?',
			options: ['Liquid Glass', 'SYNC Punk', 'AMOLED Dark'],
			multi_select: false,
		});
		const created = await createAutomationBroadcast({
			status: 'sent',
			mode: 'all',
			content: 'Vote now!',
			pollInput,
			actorUserId: '1',
			actorUsername: 'gigaboiz',
		});
		expect(created.poll).not.toBeNull();
		const pollId = created.poll!.pollId;

		const v1 = await voteSynciaPoll({pollId, userId: 'u1', optionIds: ['opt_1']});
		expect(v1.ok).toBe(true);
		const v2 = await voteSynciaPoll({pollId, userId: 'u2', optionIds: ['opt_2']});
		expect(v2.ok).toBe(true);
		if (v2.ok) {
			expect(v2.poll.total_voters).toBe(2);
			expect(v2.poll.options[0]?.percentage).toBe(50);
			expect(v2.poll.options[1]?.percentage).toBe(50);
		}

		const badMulti = await voteSynciaPoll({pollId, userId: 'u3', optionIds: ['opt_1', 'opt_2']});
		expect(badMulti.ok).toBe(false);
		if (!badMulti.ok) expect(badMulti.code).toBe('SINGLE_CHOICE_ONLY');

		await setSynciaPollClosed(pollId, true);
		const closedVote = await voteSynciaPoll({pollId, userId: 'u3', optionIds: ['opt_3']});
		expect(closedVote.ok).toBe(false);
		if (!closedVote.ok) expect(closedVote.code).toBe('POLL_CLOSED');
	});

	it('sends welcome/past messages only once to new upcoming users', async () => {
		const past = await createAutomationBroadcast({
			status: 'sent',
			mode: 'all',
			content: 'Welcome [username]!',
			actorUserId: '1',
			actorUsername: 'gigaboiz',
			sendToNewUsers: false,
		});
		await toggleWelcomeForBroadcast(past.broadcast.broadcastId, true);

		const oldUserIso = new Date(Date.now() - 86_400_000).toISOString();
		expect(await claimPendingWelcomeBroadcastsForUser({userId: 'old', userCreatedAtIso: oldUserIso})).toHaveLength(0);

		const newUserIso = new Date(Date.now() + 5_000).toISOString();
		const firstClaim = await claimPendingWelcomeBroadcastsForUser({userId: 'new1', userCreatedAtIso: newUserIso});
		expect(firstClaim).toHaveLength(1);
		expect(firstClaim[0]?.broadcastId).toBe(past.broadcast.broadcastId);

		const secondClaim = await claimPendingWelcomeBroadcastsForUser({userId: 'new1', userCreatedAtIso: newUserIso});
		expect(secondClaim).toHaveLength(0);
	});

	it('handles scheduling, cancellation, and message deletion recall metadata', async () => {
		const dueSched = await createAutomationBroadcast({
			status: 'scheduled',
			mode: 'scheduled',
			content: 'Due soon!',
			scheduledAt: new Date(Date.now() - 5_000).toISOString(),
			actorUserId: '1',
			actorUsername: 'gigaboiz',
		});
		expect(await getDueScheduledBroadcasts()).toHaveLength(1);

		const cancelled = await cancelScheduledBroadcast(dueSched.broadcast.broadcastId);
		expect(cancelled?.status).toBe('cancelled');
		expect(await getDueScheduledBroadcasts()).toHaveLength(0);

		const sent = await createAutomationBroadcast({
			status: 'sent',
			mode: 'all',
			content: 'Recall me!',
			actorUserId: '1',
			actorUsername: 'gigaboiz',
			deliveries: [{userId: 'u1', channelId: 'c1', messageId: 'm1'}],
		});
		const deleted = await markBroadcastDeleted(sent.broadcast.broadcastId);
		expect(deleted?.broadcast.status).toBe('deleted');
		expect(deleted?.deliveries).toEqual([{userId: 'u1', channelId: 'c1', messageId: 'm1'}]);
	});
});
