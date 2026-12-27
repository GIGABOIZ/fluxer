// SPDX-License-Identifier: AGPL-3.0-or-later

import {beforeEach, describe, expect, it} from 'vitest';
import {
	accessSyncReportCase,
	editCommunitySubmissionByOwner,
	fileSyncReport,
	getAccountModerationState,
	getGovernanceSnapshot,
	getGuildSubmissionStatus,
	getRealGiftCatalog,
	getUserNotifications,
	grantGiftToUser,
	hasPermission,
	listCommunitySubmissionsAdmin,
	listSyncReports,
	markUserNotificationsRead,
	recordAccountModeration,
	resetPlatformTestState,
	resolveStaffRole,
	reviewCommunitySubmission,
	revokeAdminToken,
	setStaffRoleAssignment,
	submitCommunityServer,
	updateSyncReportCase,
	withdrawCommunitySubmission,
} from '@app/api/admin/SyncPlatformService';

describe('SyncPlatformService - Community Approval Workflow', () => {
	beforeEach(() => {
		resetPlatformTestState();
	});

	it('creates pending submission, prevents duplicates, supports owner edits, and transitions statuses', async () => {
		const sub = await submitCommunityServer({
			guildId: '500001',
			guildName: 'SYNC Gamers',
			guildIcon: null,
			guildBanner: null,
			guildOwnerId: '1001',
			memberCount: 12,
			submitterUserId: '1001',
			submitterUsername: 'alice',
			description: 'A friendly community for competitive and casual gaming.',
			categoryType: 0,
			primaryLanguage: 'en-US',
			customTags: ['gaming', 'fps', 'chill'],
			bypassRateLimit: true,
		});
		expect(sub.ok).toBe(true);
		if (!sub.ok) return;
		expect(sub.submission.status).toBe('pending');
		expect(sub.submission.submissionId).toBeTruthy();

		// Duplicate rejected
		const dup = await submitCommunityServer({
			guildId: '500001',
			guildName: 'SYNC Gamers',
			guildIcon: null,
			guildBanner: null,
			guildOwnerId: '1001',
			memberCount: 12,
			submitterUserId: '1001',
			submitterUsername: 'alice',
			description: 'Duplicate submission description text.',
			categoryType: 0,
			bypassRateLimit: true,
		});
		expect(dup.ok).toBe(false);
		if (!dup.ok) expect(dup.code).toBe('DUPLICATE_SUBMISSION');

		// Owner requests edit -> history updated
		const edited = await editCommunitySubmissionByOwner({
			guildId: '500001',
			editorUserId: '1001',
			editorUsername: 'alice',
			description: 'Updated description for SYNC Gamers community hub.',
		});
		expect(edited.ok).toBe(true);

		// Moderator marks under review -> requests changes -> owner resubmits -> approve -> suspend -> restore
		const modActor = {userId: '2001', username: 'mod_bob', role: 'moderator' as const, ipHash: 'abc123'};
		const r1 = await reviewCommunitySubmission({submissionId: sub.submission.submissionId, action: 'under_review', actor: modActor});
		expect(r1.ok && r1.submission.status).toBe('under_review');

		const rChanges = await reviewCommunitySubmission({
			submissionId: sub.submission.submissionId,
			action: 'request_changes',
			reason: 'Add server rules note to description.',
			actor: modActor,
		});
		expect(rChanges.ok && rChanges.submission.changesRequested).toBe(true);

		const resub = await editCommunitySubmissionByOwner({
			guildId: '500001',
			editorUserId: '1001',
			editorUsername: 'alice',
			description: 'Friendly SFW gaming hub with clear community rules.',
			resubmit: true,
		});
		expect(resub.ok && resub.submission.changesRequested).toBe(false);

		const appr = await reviewCommunitySubmission({submissionId: sub.submission.submissionId, action: 'approve', actor: modActor});
		expect(appr.ok && appr.submission.status).toBe('approved');

		const susp = await reviewCommunitySubmission({
			submissionId: sub.submission.submissionId,
			action: 'suspend',
			reason: 'Spam incident under investigation.',
			actor: modActor,
		});
		expect(susp.ok && susp.submission.status).toBe('suspended');

		const rest = await reviewCommunitySubmission({submissionId: sub.submission.submissionId, action: 'restore', actor: modActor});
		expect(rest.ok && rest.submission.status).toBe('approved');

		const listed = await listCommunitySubmissionsAdmin({status: 'approved'});
		expect(listed.length).toBe(1);

		const ownerStatus = await getGuildSubmissionStatus('500001');
		expect(ownerStatus?.history.length).toBeGreaterThanOrEqual(6);

		// Withdraw clears active lock
		const wd = await withdrawCommunitySubmission({guildId: '500001', userId: '1001', username: 'alice'});
		expect(wd.ok).toBe(true);
		expect(await getGuildSubmissionStatus('500001')).toBeNull();
	});

	it('requires rejection reason and notifies submitting owner', async () => {
		const sub = await submitCommunityServer({
			guildId: '500002',
			guildName: 'Test Guild',
			guildIcon: null,
			guildBanner: null,
			guildOwnerId: '1002',
			memberCount: 3,
			submitterUserId: '1002',
			submitterUsername: 'charlie',
			description: 'A test server awaiting community approval.',
			categoryType: 4,
			bypassRateLimit: true,
		});
		if (!sub.ok) throw new Error('expected ok');
		const actor = {userId: '1', username: 'gigaboiz', role: 'owner' as const, ipHash: null};
		const bad = await reviewCommunitySubmission({submissionId: sub.submission.submissionId, action: 'reject', actor});
		expect(bad.ok).toBe(false);

		const rej = await reviewCommunitySubmission({
			submissionId: sub.submission.submissionId,
			action: 'reject',
			reason: 'Incomplete server description.',
			actor,
		});
		expect(rej.ok && rej.submission.status).toBe('rejected');
		const notifs = await getUserNotifications('1002');
		expect(notifs.length).toBe(1);
		expect(notifs[0]?.body).toContain('Incomplete server description.');
	});
});

describe('SyncPlatformService - RBAC, Gifts, Moderation & Reports', () => {
	beforeEach(() => {
		resetPlatformTestState();
	});

	it('enforces RBAC, staff role management, and session revocation', async () => {
		const regular = await resolveStaffRole({userId: '99', username: 'random', acls: new Set(), tokenRaw: 'tok1'});
		expect(regular.role).toBeNull();

		const owner = await resolveStaffRole({userId: '1', username: 'gigaboiz', acls: new Set(['*']), tokenRaw: 'tokOwner'});
		expect(owner.role).toBe('owner');
		expect(hasPermission(owner.role, 'staff:manage')).toBe(true);

		// Moderator cannot grant gifts or manage staff
		expect(hasPermission('moderator', 'gifts:grant')).toBe(false);
		expect(hasPermission('moderator', 'staff:manage')).toBe(false);
		expect(hasPermission('reviewer', 'accounts:suspend')).toBe(false);

		const assign = await setStaffRoleAssignment({
			actor: {userId: '1', username: 'gigaboiz', role: 'owner', ipHash: null},
			targetUserId: '50',
			targetUsername: 'helper',
			role: 'moderator',
		});
		expect(assign.ok).toBe(true);
		const helperRole = await resolveStaffRole({userId: '50', username: 'helper', acls: new Set(), tokenRaw: 'tokHelper'});
		expect(helperRole.role).toBe('moderator');

		// Revoke session token
		await revokeAdminToken({
			tokenRaw: 'tokHelper',
			actorUserId: '50',
			actorUsername: 'helper',
			actorRole: 'moderator',
			ipHash: null,
		});
		const revoked = await resolveStaffRole({userId: '50', username: 'helper', acls: new Set(), tokenRaw: 'tokHelper'});
		expect(revoked.revoked).toBe(true);
		expect(revoked.role).toBeNull();
	});

	it('grants real catalog gifts with duplicate guard, notification, and audit log', async () => {
		const catalog = getRealGiftCatalog();
		expect(catalog.length).toBeGreaterThan(10);
		const firstBadge = catalog.find((i) => i.item_type === 'badge')!;
		let appliedCount = 0;

		// Moderator blocked
		const modTry = await grantGiftToUser({
			actor: {userId: '50', username: 'mod', role: 'moderator', ipHash: null},
			recipientUserId: '77',
			recipientUsername: 'dan',
			itemType: 'badge',
			itemId: firstBadge.item_id,
			alreadyOwned: false,
			applyGrant: async () => {
				appliedCount += 1;
			},
		});
		expect(modTry.ok).toBe(false);
		expect(appliedCount).toBe(0);

		// Nonexistent item blocked
		const fakeItem = await grantGiftToUser({
			actor: {userId: '1', username: 'gigaboiz', role: 'owner', ipHash: null},
			recipientUserId: '77',
			recipientUsername: 'dan',
			itemType: 'badge',
			itemId: '999999999999',
			alreadyOwned: false,
			applyGrant: async () => {
				appliedCount += 1;
			},
		});
		expect(fakeItem.ok).toBe(false);

		// Admin grants real item
		const ok = await grantGiftToUser({
			actor: {userId: '1', username: 'gigaboiz', role: 'owner', ipHash: null},
			recipientUserId: '77',
			recipientUsername: 'dan',
			itemType: 'badge',
			itemId: firstBadge.item_id,
			message: 'Thanks for testing SYNC!',
			idempotencyKey: 'idem-1',
			alreadyOwned: false,
			applyGrant: async () => {
				appliedCount += 1;
			},
		});
		expect(ok.ok).toBe(true);
		expect(appliedCount).toBe(1);

		// Duplicate idempotency key rejected
		const dup = await grantGiftToUser({
			actor: {userId: '1', username: 'gigaboiz', role: 'owner', ipHash: null},
			recipientUserId: '77',
			recipientUsername: 'dan',
			itemType: 'badge',
			itemId: firstBadge.item_id,
			idempotencyKey: 'idem-1',
			alreadyOwned: false,
			applyGrant: async () => {
				appliedCount += 1;
			},
		});
		expect(dup.ok).toBe(false);
		expect(appliedCount).toBe(1);

		const notifs = await getUserNotifications('77');
		expect(notifs[0]?.type).toBe('gift');
		await markUserNotificationsRead('77', notifs[0]?.id);
		expect((await getUserNotifications('77'))[0]?.read).toBe(true);
	});

	it('logs moderation actions and enforces audit-logged, PII-redacted report case access', async () => {
		await recordAccountModeration({
			actor: {userId: '1', username: 'gigaboiz', role: 'owner', ipHash: null},
			targetUserId: '88',
			targetUsername: 'eve',
			action: 'warn',
			reason: 'Keep chat respectful.',
		});
		const state = await getAccountModerationState('88');
		expect(state.history.length).toBe(1);

		const filed = await fileSyncReport({
			reporterUserId: '10',
			reporterUsername: 'reporter_real',
			reportType: 'message',
			category: 'harassment',
			reason: 'Abusive direct message received.',
			targetUserId: '88',
			targetUsername: 'eve',
			capturedContext: 'Reported message excerpt here.',
		});
		expect(filed.ok).toBe(true);
		if (!filed.ok) return;

		// Moderator listing sees redacted reporter PII and no inline context
		const modList = await listSyncReports({actorRole: 'moderator'});
		expect(modList[0]?.reporterUsername).toBe('Protected reporter');
		expect(modList[0]?.hasCapturedContext).toBe(true);

		// Opening case without reason rejected
		const noReason = await accessSyncReportCase({
			reportId: filed.report.reportId,
			accessReason: '',
			actor: {userId: '50', username: 'mod', role: 'moderator', ipHash: null},
		});
		expect(noReason.ok).toBe(false);

		// Opening case with reason succeeds and records immutable audit entry
		const opened = await accessSyncReportCase({
			reportId: filed.report.reportId,
			accessReason: 'Investigating harassment report #1',
			actor: {userId: '50', username: 'mod', role: 'moderator', ipHash: null},
		});
		expect(opened.ok).toBe(true);
		if (opened.ok) {
			expect(opened.report.capturedContext).toBe('Reported message excerpt here.');
			expect(opened.report.reporterUsername).toBe('Protected reporter');
		}

		const resolved = await updateSyncReportCase({
			reportId: filed.report.reportId,
			status: 'resolved',
			resolutionNote: 'Warning issued to reported account.',
			actor: {userId: '50', username: 'mod', role: 'moderator', ipHash: null},
		});
		expect(resolved.ok && resolved.report.status).toBe('resolved');

		const gov = await getGovernanceSnapshot();
		expect(gov.auditLog.some((e) => e.action === 'report_case_accessed')).toBe(true);
		expect(gov.auditLog.some((e) => e.action === 'report_case_updated')).toBe(true);
	});
});
