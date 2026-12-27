// SPDX-License-Identifier: AGPL-3.0-or-later

import {beforeEach, describe, expect, it} from 'vitest';
import {
	accessSyncReportCase,
	dismissUserNotification,
	editCommunitySubmissionByOwner,
	fileSyncReport,
	getAccountModerationState,
	getBadgeHistory,
	getDynamicIslandPreferences,
	getGovernanceSnapshot,
	getGuildSubmissionStatus,
	getRealGiftCatalog,
	getUserNotifications,
	grantBadgeToUser,
	grantGiftToUser,
	hasPermission,
	listCommunitySubmissionsAdmin,
	listSyncReports,
	markUserNotificationsRead,
	OWNER_ONLY_ADMIN_BADGE_ID,
	OWNER_ONLY_FOUNDER_BADGE_ID,
	pushUserSecurityNotification,
	recordAccountModeration,
	removeBadgeFromUser,
	resetDynamicIslandPreferences,
	resetPlatformTestState,
	resolveStaffRole,
	reviewCommunitySubmission,
	revokeAdminToken,
	saveDynamicIslandPreferences,
	setStaffRoleAssignment,
	submitCommunityServer,
	updateSyncReportCase,
	withdrawCommunitySubmission,
} from '@app/api/admin/SyncPlatformService';
import {resolveSessionClientInfo} from '@app/api/utils/SessionClientIdentity';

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

describe('SyncPlatformService - Badge Management & Strict Owner-Only Enforcement', () => {
	beforeEach(() => {
		resetPlatformTestState();
	});

	const ownerActor = {userId: '1', username: 'gigaboiz', role: 'owner' as const, ipHash: 'ownerip'};
	const adminActor = {userId: '2', username: 'admin_alex', role: 'admin' as const, ipHash: 'adminip'};
	const modActor = {userId: '3', username: 'mod_sam', role: 'moderator' as const, ipHash: 'modip'};
	const normalBadgeId = '900000000000000007'; // Bug Hunter

	it('lets admins grant and remove ordinary badges with history, notification, and audit logs', async () => {
		const owned = new Set<string>();
		const grantRes = await grantBadgeToUser({
			actor: adminActor,
			targetUserId: '500',
			targetUsername: 'player1',
			badgeId: normalBadgeId,
			reason: 'Reported critical issue',
			alreadyOwned: owned.has(normalBadgeId),
			applyGrant: async () => {
				owned.add(normalBadgeId);
			},
		});
		expect(grantRes.ok).toBe(true);
		expect(owned.has(normalBadgeId)).toBe(true);

		const notifs = await getUserNotifications('500');
		expect(notifs[0]?.title).toContain('Bug Hunter');

		const removeRes = await removeBadgeFromUser({
			actor: adminActor,
			targetUserId: '500',
			targetUsername: 'player1',
			badgeId: normalBadgeId,
			reason: 'Granted in error',
			currentlyOwned: owned.has(normalBadgeId),
			applyRemove: async () => {
				owned.delete(normalBadgeId);
			},
		});
		expect(removeRes.ok).toBe(true);
		expect(owned.has(normalBadgeId)).toBe(false);

		const history = await getBadgeHistory('500');
		expect(history.length).toBe(2);
		expect(history[0]?.action).toBe('removed');
		expect(history[1]?.action).toBe('granted');

		const gov = await getGovernanceSnapshot();
		expect(gov.auditLog.some((e) => e.action === 'badge_granted')).toBe(true);
		expect(gov.auditLog.some((e) => e.action === 'badge_removed')).toBe(true);
	});

	it('blocks moderators, non-owners on privileged badges, gift bypass, and owner account edits', async () => {
		let applied = 0;

		// Moderator cannot grant or remove
		const modRemove = await removeBadgeFromUser({
			actor: modActor,
			targetUserId: '500',
			targetUsername: 'player1',
			badgeId: normalBadgeId,
			currentlyOwned: true,
			applyRemove: async () => {
				applied += 1;
			},
		});
		expect(modRemove.ok).toBe(false);
		if (!modRemove.ok) expect(modRemove.status).toBe(403);

		// Admin cannot grant Founder or Administrator badge to self or others
		for (const privId of [OWNER_ONLY_FOUNDER_BADGE_ID, OWNER_ONLY_ADMIN_BADGE_ID]) {
			const denyGrant = await grantBadgeToUser({
				actor: adminActor,
				targetUserId: '2',
				targetUsername: 'admin_alex',
				badgeId: privId,
				confirmPrivileged: true,
				alreadyOwned: false,
				applyGrant: async () => {
					applied += 1;
				},
			});
			expect(denyGrant.ok).toBe(false);
			if (!denyGrant.ok) expect(denyGrant.code).toBe('OWNER_ONLY_BADGE');

			const denyRemove = await removeBadgeFromUser({
				actor: adminActor,
				targetUserId: '900',
				targetUsername: 'other',
				badgeId: privId,
				confirmPrivileged: true,
				currentlyOwned: true,
				applyRemove: async () => {
					applied += 1;
				},
			});
			expect(denyRemove.ok).toBe(false);
			if (!denyRemove.ok) expect(denyRemove.code).toBe('OWNER_ONLY_BADGE');

			// Gift endpoint cannot bypass owner-only restriction either
			const denyGift = await grantGiftToUser({
				actor: adminActor,
				recipientUserId: '2',
				recipientUsername: 'admin_alex',
				itemType: 'badge',
				itemId: privId,
				alreadyOwned: false,
				applyGrant: async () => {
					applied += 1;
				},
			});
			expect(denyGift.ok).toBe(false);
			if (!denyGift.ok) expect(denyGift.code).toBe('OWNER_ONLY_BADGE');
		}

		// Admin cannot modify owner account badges
		const denyOwnerTarget = await removeBadgeFromUser({
			actor: adminActor,
			targetUserId: '1',
			targetUsername: 'gigaboiz',
			targetIsOwner: true,
			badgeId: normalBadgeId,
			currentlyOwned: true,
			applyRemove: async () => {
				applied += 1;
			},
		});
		expect(denyOwnerTarget.ok).toBe(false);
		if (!denyOwnerTarget.ok) expect(denyOwnerTarget.code).toBe('OWNER_PROTECTED');
		expect(applied).toBe(0);

		// Owner must explicitly confirm privileged badge actions
		const noConfirm = await grantBadgeToUser({
			actor: ownerActor,
			targetUserId: '900',
			targetUsername: 'co_lead',
			badgeId: OWNER_ONLY_ADMIN_BADGE_ID,
			confirmPrivileged: false,
			alreadyOwned: false,
			applyGrant: async () => {
				applied += 1;
			},
		});
		expect(noConfirm.ok).toBe(false);
		if (!noConfirm.ok) expect(noConfirm.code).toBe('CONFIRMATION_REQUIRED');

		const ownerGrant = await grantBadgeToUser({
			actor: ownerActor,
			targetUserId: '900',
			targetUsername: 'co_lead',
			badgeId: OWNER_ONLY_ADMIN_BADGE_ID,
			reason: 'Promoted to platform admin identity',
			confirmPrivileged: true,
			alreadyOwned: false,
			applyGrant: async () => {
				applied += 1;
			},
		});
		expect(ownerGrant.ok).toBe(true);
		expect(applied).toBe(1);

		const ownerRemove = await removeBadgeFromUser({
			actor: ownerActor,
			targetUserId: '900',
			targetUsername: 'co_lead',
			badgeId: OWNER_ONLY_ADMIN_BADGE_ID,
			reason: 'Stepped down',
			confirmPrivileged: true,
			currentlyOwned: true,
			applyRemove: async () => {
				applied += 1;
			},
		});
		expect(ownerRemove.ok).toBe(true);
		expect(applied).toBe(2);

		const gov = await getGovernanceSnapshot();
		expect(gov.auditLog.filter((e) => e.action === 'privileged_badge_denied').length).toBe(6);
		expect(gov.auditLog.some((e) => e.action === 'privileged_badge_granted')).toBe(true);
		expect(gov.auditLog.some((e) => e.action === 'privileged_badge_removed')).toBe(true);
	});

	it('supports security notifications and dismissible inbox history', async () => {
		await pushUserSecurityNotification({
			userId: '701',
			title: 'New sign-in to your SYNC account',
			body: 'iPhone · Safari (approx. country: IN, IP-based).',
		});
		const before = await getUserNotifications('701');
		expect(before.length).toBe(1);
		expect(before[0]?.type).toBe('security');
		expect(before[0]?.read).toBe(false);

		await markUserNotificationsRead('701', before[0]?.id);
		expect((await getUserNotifications('701'))[0]?.read).toBe(true);

		await dismissUserNotification('701', before[0]?.id);
		expect((await getUserNotifications('701')).length).toBe(0);
	});
});

describe('SessionClientIdentity - Device & Browser Parsing', () => {
	it('returns accurate conservative labels without inventing unknown device models', () => {
		const winChrome = resolveSessionClientInfo({
			userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.6778.86 Safari/537.36',
			reportedOs: null,
			productName: 'SYNC',
		});
		expect(winChrome.deviceModel).toBe('Windows PC');
		expect(winChrome.browser).toBe('Chrome');
		expect(winChrome.browserVersion).toBe('131.0');

		const samsung = resolveSessionClientInfo({
			userAgent: 'Mozilla/5.0 (Linux; Android 14; SM-S928B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/26.0 Chrome/122.0.0.0 Mobile Safari/537.36',
			reportedOs: null,
			productName: 'SYNC',
		});
		expect(samsung.deviceModel).toBe('Samsung Galaxy');
		expect(samsung.browser).toBe('Samsung Internet');
		expect(samsung.device).toBe('mobile');

		const iphone = resolveSessionClientInfo({
			userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1',
			reportedOs: null,
			productName: 'SYNC',
		});
		expect(iphone.deviceModel).toBe('iPhone');
		expect(iphone.browser).toBe('Safari');
		expect(iphone.device).toBe('mobile');

		const linuxFf = resolveSessionClientInfo({
			userAgent: 'Mozilla/5.0 (X11; Linux x86_64; rv:132.0) Gecko/20100101 Firefox/132.0',
			reportedOs: null,
			productName: 'SYNC',
		});
		expect(linuxFf.deviceModel).toBe('Linux Desktop');
		expect(linuxFf.browser).toBe('Firefox');

		const empty = resolveSessionClientInfo({userAgent: null, reportedOs: null, productName: 'SYNC'});
		expect(empty.deviceModel).toBeNull();
		expect(empty.browser).toBeNull();
	});
});

describe('SyncPlatformService - Dynamic Island Preferences & Notification Dedupe', () => {
	beforeEach(() => {
		resetPlatformTestState();
	});

	it('saves, clamps, merges, and resets synced Dynamic Island preferences per user', async () => {
		const initial = await getDynamicIslandPreferences('u1');
		expect(initial.enabled).toBe(true);
		expect(initial.positionPreset).toBe('top-center');

		const updated = await saveDynamicIslandPreferences('u1', {
			positionPreset: 'custom',
			customX: 1.5, // clamped to 0.98
			customY: -0.2, // clamped to 0.02
			collapsedStyle: 'compact',
			animationIntensity: 'subtle',
			autoCollapseSeconds: 45, // clamped to 30
			tempDurationSeconds: 1, // clamped to 3
			activities: {unreads: false},
			adminCategories: {warning: false},
		});
		expect(updated.customX).toBe(0.98);
		expect(updated.customY).toBe(0.02);
		expect(updated.collapsedStyle).toBe('compact');
		expect(updated.animationIntensity).toBe('subtle');
		expect(updated.autoCollapseSeconds).toBe(30);
		expect(updated.tempDurationSeconds).toBe(3);
		expect(updated.activities.unreads).toBe(false);
		expect(updated.activities.calls).toBe(true);
		expect(updated.adminCategories.warning).toBe(false);
		expect(updated.adminCategories.gift).toBe(true);

		// Isolated per user
		const otherUser = await getDynamicIslandPreferences('u2');
		expect(otherUser.collapsedStyle).toBe('pill');
		expect(otherUser.activities.unreads).toBe(true);

		// Reset restores defaults
		const reset = await resetDynamicIslandPreferences('u1');
		expect(reset.positionPreset).toBe('top-center');
		expect(reset.customX).toBeNull();
		expect(reset.activities.unreads).toBe(true);
	});

	it('suppresses duplicate notifications within 5 minutes and notifies on unrestrict/restore', async () => {
		await pushUserSecurityNotification({
			userId: 'u55',
			title: 'New sign-in to your SYNC account',
			body: 'Windows PC · Chrome 131',
		});
		await pushUserSecurityNotification({
			userId: 'u55',
			title: 'New sign-in to your SYNC account',
			body: 'Windows PC · Chrome 131',
		});
		expect((await getUserNotifications('u55')).length).toBe(1);

		await recordAccountModeration({
			actor: {userId: '1', username: 'gigaboiz', role: 'owner', ipHash: null},
			targetUserId: 'u55',
			targetUsername: 'alice',
			action: 'restore',
			reason: 'Appeal approved',
		});
		const after = await getUserNotifications('u55');
		expect(after.some((n) => n.title === 'Account Restored')).toBe(true);
	});
});
