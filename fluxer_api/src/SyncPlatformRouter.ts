// SPDX-License-Identifier: AGPL-3.0-or-later

import {SYNC_BADGE_CATALOG} from '@app/SyncBadgeCatalog';
import {
	accessSyncReportCase,
	checkPlatformRateLimit,
	type CommunitySubmissionStatus,
	dismissUserNotification,
	editCommunitySubmissionByOwner,
	fileSyncReport,
	findSynciaBroadcastByIdempotencyKey,
	getAccountModerationState,
	getBadgeHistory,
	getBadgeManagementCatalog,
	getDynamicIslandPreferences,
	getGovernanceSnapshot,
	getGuildSubmissionStatus,
	getRealGiftCatalog,
	getUserNotifications,
	grantBadgeToUser,
	grantGiftToUser,
	hashIpSafe,
	hasPermission,
	isOwnerAccount,
	isOwnerOnlyBadgeId,
	listCommunitySubmissionsAdmin,
	listStaffRoles,
	listSynciaBroadcasts,
	listSyncReports,
	markUserNotificationsRead,
	recordAccountModeration,
	recordSynciaBroadcast,
	removeBadgeFromUser,
	resetDynamicIslandPreferences,
	resolveStaffRole,
	reviewCommunitySubmission,
	revokeAdminToken,
	ROLE_PERMISSIONS,
	saveDynamicIslandPreferences,
	setStaffRoleAssignment,
	type StaffRole,
	submitCommunityServer,
	updateSyncReportCase,
	withdrawCommunitySubmission,
} from '@app/api/admin/SyncPlatformService';
import {
	isSynciaBroadcastEligible,
	recallSynciaMessages,
	sendSynciaBroadcastDms,
	SYNCIA_BROADCAST_MAX_LENGTH,
} from '@app/api/admin/SynciaBroadcastService';
import {
	appendWelcomeDelivery,
	applySynciaShortcuts,
	cancelScheduledBroadcast,
	claimPendingWelcomeBroadcastsForUser,
	composeSynciaRichMessage,
	createAutomationBroadcast,
	createPollInputFromRaw,
	findAutomationBroadcastByIdempotencyKey,
	getAutomationBroadcast,
	getDueScheduledBroadcasts,
	getSynciaPollView,
	isSafeMediaUrl,
	listAllSynciaPolls,
	listAutomationBroadcasts,
	markBroadcastDeleted,
	markBroadcastSent,
	sanitizeAttachments,
	setSynciaPollClosed,
	SYNCIA_SHORTCUTS,
	toggleWelcomeForBroadcast,
	voteSynciaPoll,
} from '@app/api/admin/SynciaAutomationService';
import {systemDmsHidden} from '@app/api/user/services/SystemDmMessage';
import {revokeAllAuthSessions} from '@app/api/auth/AuthSessionRevocation';
import {getAccountLikesSummary, isValidSnowflakeId} from '@app/api/auth/SyncAccountLikesService';
import {createGuildID, createUserID} from '@app/api/BrandedTypes';
import {getPublicIntegrationCatalog, listPublicUserIntegrations} from '@app/api/connection/SyncIntegrationsService';
import {deserializeReviver} from '@app/api/database/PersistentDevQueryExecutor';
import {getFirebaseTable} from '@app/api/database/FirebaseClient';
import {GuildDiscoveryRepository} from '@app/api/guild/repositories/GuildDiscoveryRepository';
import {Logger} from '@app/api/Logger';
import {getGatewayService} from '@app/api/middleware/ServiceRegistry';
import {getGuildRepository, getUserRepository} from '@app/api/middleware/ServiceSingletons';
import type {User} from '@app/api/models/User';
import type {HonoApp, HonoEnv} from '@app/api/types/HonoEnv';
import {DiscoveryApplicationStatus, DiscoveryCategoryLabels} from '@fluxer/constants/src/DiscoveryConstants';
import {GuildFeatures} from '@fluxer/constants/src/GuildConstants';
import {PremiumFlags, UserFlags} from '@fluxer/constants/src/UserConstants';
import {snowflakeToDate} from '@fluxer/snowflake/src/Snowflake';

const discoveryRepo = new GuildDiscoveryRepository();

function json(body: unknown, status = 200): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: {'Content-Type': 'application/json', 'Cache-Control': 'no-store'},
	});
}

function getClientIp(request: Request): string {
	return (
		request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
		request.headers.get('x-real-ip')?.trim() ||
		'unknown'
	);
}

function resolveOrigin(request: Request): string {
	const reqUrl = new URL(request.url);
	const rawHost =
		request.headers.get('x-forwarded-host')?.split(',')[0]?.trim() ||
		request.headers.get('host')?.trim() ||
		reqUrl.host;
	const rawProto =
		request.headers.get('x-forwarded-proto')?.split(',')[0]?.trim() ||
		reqUrl.protocol.replace(/:$/, '') ||
		'https';
	return `${rawProto === 'http' || rawProto === 'https' ? rawProto : 'https'}://${rawHost}`;
}

function buildInternalHeaders(request: Request, authHeader: string): Record<string, string> {
	const headers: Record<string, string> = {Authorization: authHeader};
	for (const key of ['x-forwarded-for', 'x-real-ip', 'x-vercel-forwarded-for', 'cf-connecting-ip', 'user-agent']) {
		const val = request.headers.get(key);
		if (val) headers[key] = val;
	}
	if (!headers['x-forwarded-for'] && !headers['x-real-ip']) {
		headers['x-real-ip'] = '127.0.0.1';
	}
	return headers;
}

async function resolveSession(
	app: HonoApp<HonoEnv>,
	request: Request,
): Promise<{user: User; tokenRaw: string} | null> {
	const rawHeader = request.headers.get('authorization')?.trim();
	if (!rawHeader) return null;
	const candidates = rawHeader.startsWith('Bearer ')
		? [rawHeader.slice('Bearer '.length).trim(), rawHeader]
		: [rawHeader];
	for (const headerValue of candidates) {
		if (!headerValue) continue;
		try {
			const meRes = await app.fetch(
				new Request('http://internal/api/v1/users/@me', {
					method: 'GET',
					headers: buildInternalHeaders(request, headerValue),
				}),
			);
			if (meRes.status !== 200) continue;
			const meJson = (await meRes.json()) as {id?: string};
			if (!meJson?.id || !isValidSnowflakeId(meJson.id)) continue;
			const user = await getUserRepository().findUnique(createUserID(BigInt(meJson.id)));
			if (!user || user.isSystem || user.pendingDeletionAt !== null) continue;
			return {user, tokenRaw: headerValue};
		} catch {
			// Try next candidate
		}
	}
	return null;
}

async function readJson(request: Request): Promise<Record<string, unknown>> {
	try {
		const parsed = await request.json();
		return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
			? (parsed as Record<string, unknown>)
			: {};
	} catch {
		return {};
	}
}

async function collectTableIds(tableName: string, idKey: string): Promise<Array<string>> {
	const res = await getFirebaseTable(tableName);
	if (!res?.rawJson) return [];
	const parsed = JSON.parse(res.rawJson, deserializeReviver) as unknown;
	const seen = new Set<string>();
	const ids: Array<string> = [];
	const walk = (node: unknown): void => {
		if (!node || typeof node !== 'object') return;
		if (Array.isArray(node)) {
			for (const item of node) walk(item);
			return;
		}
		const rec = node as Record<string, unknown>;
		if (rec[idKey] != null) {
			const val = String(rec[idKey]);
			if (isValidSnowflakeId(val) && !seen.has(val)) {
				seen.add(val);
				ids.push(val);
			}
			// Keep walking for nested rows only when object is a container map
			if (idKey === 'user_id' && typeof rec.username === 'string') return;
			if (idKey === 'guild_id' && typeof rec.name === 'string') return;
		}
		for (const v of Object.values(rec)) walk(v);
	};
	walk(parsed);
	return ids;
}

async function syncApprovedGuildToDiscovery(params: {
	guildId: string;
	description: string;
	categoryType: number;
	primaryLanguage: string;
	customTags: Array<string>;
	reviewerUserId: string;
	enabled: boolean;
	status: 'approved' | 'rejected' | 'removed' | 'pending';
	reason: string | null;
}): Promise<void> {
	const guildRepo = getGuildRepository();
	const gId = createGuildID(BigInt(params.guildId));
	const guild = await guildRepo.findUnique(gId);
	if (!guild) return;
	const nextFeatures = new Set(guild.features);
	if (params.enabled) {
		nextFeatures.add(GuildFeatures.DISCOVERABLE);
		nextFeatures.add(GuildFeatures.VISITS_ENABLED);
	} else {
		nextFeatures.delete(GuildFeatures.DISCOVERABLE);
	}
	await guildRepo.upsertPartial(gId, {features: nextFeatures}, guild.toRow());
	const now = new Date();
	try {
		const existing = await discoveryRepo.findByGuildId(gId);
		const mappedStatus =
			params.status === 'approved'
				? DiscoveryApplicationStatus.APPROVED
				: params.status === 'rejected'
					? DiscoveryApplicationStatus.REJECTED
					: params.status === 'removed'
						? DiscoveryApplicationStatus.REMOVED
						: DiscoveryApplicationStatus.PENDING;
		const row = {
			guild_id: gId,
			status: mappedStatus,
			category_type: params.categoryType,
			description: params.description,
			primary_language: params.primaryLanguage,
			custom_tags: params.customTags,
			applied_at: existing?.applied_at ?? now,
			reviewed_at: now,
			reviewed_by: createUserID(BigInt(params.reviewerUserId)),
			review_reason: params.reason,
			removed_at: params.status === 'removed' ? now : null,
			removed_by: params.status === 'removed' ? createUserID(BigInt(params.reviewerUserId)) : null,
			removal_reason: params.status === 'removed' ? params.reason : null,
		};
		if (existing) {
			await discoveryRepo.updateStatus(gId, existing.status, existing.applied_at, row as never);
		} else {
			await discoveryRepo.upsert(row as never);
		}
	} catch (err) {
		Logger.warn({err, guildId: params.guildId}, '[SYNC Communities] Failed to mirror discovery row');
	}
}

function userAvatarUrl(user: User): string | null {
	return user.avatarHash ? `/api/media/avatars/${user.id}/${user.avatarHash}.webp` : null;
}

function userBannerUrl(user: User): string | null {
	return user.bannerHash ? `/api/media/banners/${user.id}/${user.bannerHash}.webp` : null;
}

function guildIconUrl(guildId: string, hash: string | null): string | null {
	return hash ? `/api/media/icons/${guildId}/${hash}.webp` : null;
}

function guildBannerUrl(guildId: string, hash: string | null): string | null {
	return hash ? `/api/media/banners/${guildId}/${hash}.webp` : null;
}

function safeUserSummary(user: User, restriction: {reason: string; at: string} | null) {
	const createdAt = snowflakeToDate(BigInt(user.id)).toISOString();
	const isSuspended = user.tempBannedUntil !== null && user.tempBannedUntil.getTime() > Date.now();
	const isPremium =
		(user.premiumFlags & PremiumFlags.ENABLED_OVERRIDE) !== 0 ||
		(user.premiumType !== null && user.premiumType > 0);
	return {
		id: user.id.toString(),
		username: user.username,
		discriminator: user.discriminator,
		global_name: user.globalName,
		avatar_url: userAvatarUrl(user),
		banner_url: userBannerUrl(user),
		accent_color: user.accentColor ?? null,
		is_bot: user.isBot,
		is_staff: (user.flags & UserFlags.STAFF) !== 0n,
		is_partner: (user.flags & UserFlags.PARTNER) !== 0n,
		is_bug_hunter: (user.flags & UserFlags.BUG_HUNTER) !== 0n,
		has_verified_badge:
			(user.flags & UserFlags.VERIFIED_BADGE) !== 0n || user.badgeIds.has(900000000000000001n),
		has_rgb_nameplate:
			(user.flags & UserFlags.RGB_NAMEPLATE) !== 0n || user.badgeIds.has(900000000000000041n),
		is_founder: user.username.trim().toLowerCase() === 'gigaboiz',
		is_premium: isPremium,
		email_verified: user.emailVerified,
		is_suspended: isSuspended,
		temp_banned_until: user.tempBannedUntil ? user.tempBannedUntil.toISOString() : null,
		is_restricted: Boolean(restriction),
		badge_count: user.badgeIds.size,
		created_at: createdAt,
		last_active_at: user.lastActiveAt ? user.lastActiveAt.toISOString() : null,
	};
}

export async function handleSyncPlatformRequest(
	request: Request,
	reqUrl: URL,
	app: HonoApp<HonoEnv>,
): Promise<Response | null> {
	const pathname = reqUrl.pathname;
	const method = request.method.toUpperCase();

	// ===== 1. USER-FACING INDEPENDENT COMMUNITY SUBMISSIONS =====
	const commGuildMatch = /^\/api\/v1\/sync\/communities\/guilds\/(\d{1,22})$/.exec(pathname);
	if (commGuildMatch) {
		const guildIdStr = commGuildMatch[1]!;
		const session = await resolveSession(app, request);
		if (!session) return json({code: 'UNAUTHORIZED', message: 'Sign in to manage community submissions.'}, 401);
		const guildRepo = getGuildRepository();
		const gId = createGuildID(BigInt(guildIdStr));
		const guild = await guildRepo.findUnique(gId);
		if (!guild) return json({code: 'UNKNOWN_GUILD', message: 'Server not found.'}, 404);
		const isOwner = guild.ownerId === session.user.id;
		const isStaff =
			session.user.username.trim().toLowerCase() === 'gigaboiz' ||
			session.user.acls.has('*') ||
			session.user.acls.has('discovery:review');
		if (!isOwner && !isStaff) {
			return json({code: 'FORBIDDEN', message: 'Only the server owner can manage community listing submissions.'}, 403);
		}

		if (method === 'GET') {
			const submission = await getGuildSubmissionStatus(guildIdStr);
			return json({submission, eligible: true, min_member_count: 1});
		}

		if (method === 'POST') {
			const body = await readJson(request);
			const res = await submitCommunityServer({
				guildId: guildIdStr,
				guildName: guild.name,
				guildIcon: guildIconUrl(guildIdStr, guild.iconHash),
				guildBanner: guildBannerUrl(guildIdStr, guild.bannerHash),
				guildOwnerId: guild.ownerId.toString(),
				memberCount: guild.memberCount,
				submitterUserId: session.user.id.toString(),
				submitterUsername: session.user.username,
				description: typeof body.description === 'string' ? body.description : '',
				categoryType: Number(body.category_type ?? 0),
				primaryLanguage: typeof body.primary_language === 'string' ? body.primary_language : 'en-US',
				customTags: body.custom_tags,
			});
			if (!res.ok) return json({code: res.code, message: res.message}, res.status);
			return json({submission: res.submission}, 201);
		}

		if (method === 'PATCH') {
			const body = await readJson(request);
			const res = await editCommunitySubmissionByOwner({
				guildId: guildIdStr,
				editorUserId: session.user.id.toString(),
				editorUsername: session.user.username,
				description: typeof body.description === 'string' ? body.description : undefined,
				categoryType: body.category_type !== undefined ? Number(body.category_type) : undefined,
				primaryLanguage: typeof body.primary_language === 'string' ? body.primary_language : undefined,
				customTags: body.custom_tags,
				resubmit: body.resubmit === true,
				guildSnapshot: {
					name: guild.name,
					icon: guildIconUrl(guildIdStr, guild.iconHash),
					banner: guildBannerUrl(guildIdStr, guild.bannerHash),
					memberCount: guild.memberCount,
				},
			});
			if (!res.ok) return json({code: res.code, message: res.message}, res.status);
			return json({submission: res.submission}, 200);
		}

		if (method === 'DELETE') {
			const res = await withdrawCommunitySubmission({
				guildId: guildIdStr,
				userId: session.user.id.toString(),
				username: session.user.username,
			});
			if (!res.ok) return json({message: res.message}, res.status);
			if (res.previousStatus === 'approved') {
				await syncApprovedGuildToDiscovery({
					guildId: guildIdStr,
					description: '',
					categoryType: 0,
					primaryLanguage: 'en-US',
					customTags: [],
					reviewerUserId: session.user.id.toString(),
					enabled: false,
					status: 'removed',
					reason: 'Withdrawn by owner',
				});
			}
			return json({ok: true}, 200);
		}
	}

	if (pathname === '/api/v1/sync/communities/directory' && method === 'GET') {
		const q = reqUrl.searchParams.get('q') ?? '';
		const approved = await listCommunitySubmissionsAdmin({status: 'approved', query: q});
		return json({communities: approved, categories: DiscoveryCategoryLabels});
	}

	// ===== 2. USER IN-APP NOTIFICATIONS (Gifts, Warnings, Community Decisions) =====
	if (pathname === '/api/v1/sync/notifications/me' && method === 'GET') {
		const session = await resolveSession(app, request);
		if (!session) return json({code: 'UNAUTHORIZED', message: 'Unauthorized'}, 401);
		const notifications = await getUserNotifications(session.user.id.toString());
		return json({notifications, unread_count: notifications.filter((n) => !n.read).length});
	}

	if (pathname === '/api/v1/sync/notifications/read' && method === 'POST') {
		const session = await resolveSession(app, request);
		if (!session) return json({code: 'UNAUTHORIZED', message: 'Unauthorized'}, 401);
		const body = await readJson(request);
		const notifId = typeof body.notification_id === 'string' ? body.notification_id : undefined;
		await markUserNotificationsRead(session.user.id.toString(), notifId);
		return json({ok: true});
	}

	if (pathname === '/api/v1/sync/notifications/dismiss' && method === 'POST') {
		const session = await resolveSession(app, request);
		if (!session) return json({code: 'UNAUTHORIZED', message: 'Unauthorized'}, 401);
		const body = await readJson(request);
		const notifId = typeof body.notification_id === 'string' ? body.notification_id : undefined;
		await dismissUserNotification(session.user.id.toString(), notifId);
		return json({ok: true});
	}

	// ===== 2b. DYNAMIC ISLAND SYNCED USER PREFERENCES =====
	if (pathname === '/api/v1/sync/dynamic-island/preferences') {
		const session = await resolveSession(app, request);
		if (!session) return json({code: 'UNAUTHORIZED', message: 'Unauthorized'}, 401);
		const uid = session.user.id.toString();
		if (method === 'GET') {
			return json({preferences: await getDynamicIslandPreferences(uid)});
		}
		if (method === 'PUT') {
			const body = await readJson(request);
			const updated = await saveDynamicIslandPreferences(uid, body);
			return json({ok: true, preferences: updated});
		}
		if (method === 'DELETE') {
			return json({ok: true, preferences: await resetDynamicIslandPreferences(uid)});
		}
	}

	// ===== 3. USER-SUBMITTED MODERATION REPORTS =====
	if (pathname === '/api/v1/sync/reports' && method === 'POST') {
		const session = await resolveSession(app, request);
		if (!session) return json({code: 'UNAUTHORIZED', message: 'Sign in to submit a report.'}, 401);
		const body = await readJson(request);
		const rawType = typeof body.report_type === 'string' ? body.report_type : 'user';
		const reportType = rawType === 'message' || rawType === 'guild' ? rawType : 'user';
		const res = await fileSyncReport({
			reporterUserId: session.user.id.toString(),
			reporterUsername: session.user.username,
			reportType,
			category: typeof body.category === 'string' ? body.category : 'other',
			reason: typeof body.reason === 'string' ? body.reason : '',
			targetUserId: typeof body.target_user_id === 'string' ? body.target_user_id : null,
			targetUsername: typeof body.target_username === 'string' ? body.target_username : null,
			targetGuildId: typeof body.target_guild_id === 'string' ? body.target_guild_id : null,
			targetChannelId: typeof body.target_channel_id === 'string' ? body.target_channel_id : null,
			targetMessageId: typeof body.target_message_id === 'string' ? body.target_message_id : null,
			capturedContext: typeof body.captured_context === 'string' ? body.captured_context : null,
		});
		if (!res.ok) return json({message: res.message}, res.status);
		return json({ok: true, report_id: res.report.reportId}, 201);
	}

	// ===== 3b. SYNCIA FIRST-LOGIN WELCOME REPLAY =====
	if (pathname === '/api/v1/sync/welcome/check' && method === 'POST') {
		const session = await resolveSession(app, request);
		if (!session) return json({code: 'UNAUTHORIZED', message: 'Unauthorized'}, 401);
		const userId = session.user.id.toString();
		const createdIso = snowflakeToDate(BigInt(userId)).toISOString();
		const pending = await claimPendingWelcomeBroadcastsForUser({userId, userCreatedAtIso: createdIso});
		if (pending.length === 0) return json({ok: true, delivered: 0});
		const [userIds, guildIds] = await Promise.all([
			collectTableIds('users', 'user_id'),
			collectTableIds('guilds', 'guild_id'),
		]);
		let delivered = 0;
		for (const item of pending) {
			const renderedText = applySynciaShortcuts(item.content, {
				username: session.user.username,
				displayName: session.user.globalName,
				userId,
				userCount: userIds.length,
				serverCount: guildIds.length,
			});
			const fullContent = composeSynciaRichMessage({
				renderedText,
				gifUrl: item.gifUrl,
				attachments: item.attachments,
				pollId: item.pollId,
			});
			if (!fullContent) continue;
			const res = await sendSynciaBroadcastDms({
				content: fullContent,
				recipientIds: [session.user.id],
			});
			if (res.ok && res.deliveries[0]) {
				await appendWelcomeDelivery(item.broadcastId, res.deliveries[0]);
				delivered += 1;
			}
		}
		return json({ok: true, delivered});
	}

	// ===== 3c. SYNCIA INTERACTIVE POLLS =====
	const pollMatch = /^\/api\/v1\/sync\/polls\/([a-zA-Z0-9_-]{4,40})(\/vote)?$/.exec(pathname);
	if (pollMatch) {
		const pollId = pollMatch[1]!;
		const isVote = Boolean(pollMatch[2]);
		const session = await resolveSession(app, request);
		if (!session) return json({code: 'UNAUTHORIZED', message: 'Sign in to vote in Syncia polls.'}, 401);
		const viewerId = session.user.id.toString();
		if (!isVote && method === 'GET') {
			const poll = await getSynciaPollView(pollId, viewerId);
			if (!poll) return json({code: 'UNKNOWN_POLL', message: 'Poll not found.'}, 404);
			return json({poll});
		}
		if (isVote && method === 'POST') {
			const body = await readJson(request);
			const rawIds = Array.isArray(body.option_ids) ? body.option_ids : [];
			const optionIds = rawIds.filter((v): v is string => typeof v === 'string');
			const res = await voteSynciaPoll({pollId, userId: viewerId, optionIds});
			if (!res.ok) return json({code: res.code, message: res.message}, res.status);
			return json({ok: true, poll: res.poll});
		}
	}

	// ===== 4. SEPARATE ADMIN PORTAL API (/api/v1/sync/admin/v2/*) =====
	if (!pathname.startsWith('/api/v1/sync/admin/v2')) return null;

	const session = await resolveSession(app, request);
	if (!session) return json({code: 'UNAUTHORIZED', message: 'Authentication required.'}, 401);

	const roleInfo = await resolveStaffRole({
		userId: session.user.id.toString(),
		username: session.user.username,
		acls: session.user.acls,
		tokenRaw: session.tokenRaw,
	});
	if (roleInfo.revoked) {
		return json({code: 'SESSION_REVOKED', message: 'This admin session has been revoked. Sign in again.'}, 401);
	}
	if (!roleInfo.role) {
		return json({code: 'FORBIDDEN', message: 'Administrator or staff privileges are required.'}, 403);
	}

	const actor = {
		userId: session.user.id.toString(),
		username: session.user.username,
		role: roleInfo.role as StaffRole,
		ipHash: hashIpSafe(getClientIp(request)),
	};

	const requirePerm = (perm: Parameters<typeof hasPermission>[1]) => {
		if (!hasPermission(actor.role, perm)) {
			return json({code: 'FORBIDDEN', message: `Missing required permission: ${perm}`}, 403);
		}
		return null;
	};

	// GET /me
	if (pathname === '/api/v1/sync/admin/v2/me' && method === 'GET') {
		return json({
			user: safeUserSummary(session.user, null),
			role: actor.role,
			permissions: roleInfo.permissions,
		});
	}

	// POST /session/revoke
	if (pathname === '/api/v1/sync/admin/v2/session/revoke' && method === 'POST') {
		await revokeAdminToken({
			tokenRaw: session.tokenRaw,
			actorUserId: actor.userId,
			actorUsername: actor.username,
			actorRole: actor.role,
			ipHash: actor.ipHash,
		});
		return json({ok: true});
	}

	// GET /overview
	if (pathname === '/api/v1/sync/admin/v2/overview' && method === 'GET') {
		const denied = requirePerm('dashboard:view');
		if (denied) return denied;

		const userRepo = getUserRepository();
		const [userIds, guildIds, submissions, gov] = await Promise.all([
			collectTableIds('users', 'user_id'),
			collectTableIds('guilds', 'guild_id'),
			listCommunitySubmissionsAdmin({status: 'all'}),
			getGovernanceSnapshot(),
		]);

		const countsByStatus = {
			pending: 0,
			under_review: 0,
			approved: 0,
			rejected: 0,
			suspended: 0,
		};
		for (const s of submissions) {
			countsByStatus[s.status] = (countsByStatus[s.status] ?? 0) + 1;
		}

		// Recent registrations (top 8 newest user snowflakes)
		const newestIds = [...userIds]
			.sort((a, b) => (BigInt(b) > BigInt(a) ? 1 : BigInt(b) < BigInt(a) ? -1 : 0))
			.slice(0, 8);
		const recentUsers: Array<ReturnType<typeof safeUserSummary>> = [];
		for (const uid of newestIds) {
			const u = await userRepo.findUnique(createUserID(BigInt(uid)));
			if (u) recentUsers.push(safeUserSummary(u, null));
		}

		return json({
			metrics: {
				total_accounts: userIds.length,
				total_servers: guildIds.length,
				pending_submissions: countsByStatus.pending + countsByStatus.under_review,
				approved_communities: countsByStatus.approved,
				suspended_communities: countsByStatus.suspended,
				rejected_submissions: countsByStatus.rejected,
				open_reports: gov.openReportsCount,
				total_gifts_granted: gov.gifts.length,
				restricted_accounts: gov.restrictedCount,
			},
			recent_registrations: recentUsers,
			recent_actions: gov.auditLog.slice(0, 10),
			recent_submissions: submissions.slice(0, 8),
		});
	}

	// GET /communities
	if (pathname === '/api/v1/sync/admin/v2/communities' && method === 'GET') {
		const denied = requirePerm('discovery:review');
		if (denied) return denied;
		const statusParam = (reqUrl.searchParams.get('status') ?? 'all') as CommunitySubmissionStatus | 'all';
		const q = reqUrl.searchParams.get('q') ?? '';
		const submissions = await listCommunitySubmissionsAdmin({status: statusParam, query: q});
		// Enrich live guild stats where available
		const guildRepo = getGuildRepository();
		const enriched = await Promise.all(
			submissions.map(async (sub) => {
				const guild = await guildRepo.findUnique(createGuildID(BigInt(sub.guildId))).catch(() => null);
				return {
					...sub,
					live_member_count: guild?.memberCount ?? sub.memberCount,
					live_guild_name: guild?.name ?? sub.guildName,
					live_icon: guild ? guildIconUrl(sub.guildId, guild.iconHash) : sub.guildIcon,
					live_banner: guild ? guildBannerUrl(sub.guildId, guild.bannerHash) : sub.guildBanner,
				};
			}),
		);
		return json({submissions: enriched, categories: DiscoveryCategoryLabels});
	}

	// POST /communities/:submissionId/review
	const reviewMatch = /^\/api\/v1\/sync\/admin\/v2\/communities\/([^/]+)\/review$/.exec(pathname);
	if (reviewMatch && method === 'POST') {
		const submissionId = decodeURIComponent(reviewMatch[1] ?? '');
		const body = await readJson(request);
		const action = String(body.action ?? '') as
			| 'under_review'
			| 'approve'
			| 'reject'
			| 'request_changes'
			| 'suspend'
			| 'restore';
		if (!['under_review', 'approve', 'reject', 'request_changes', 'suspend', 'restore'].includes(action)) {
			return json({message: 'Invalid review action.'}, 400);
		}
		const res = await reviewCommunitySubmission({
			submissionId,
			action,
			reason: typeof body.reason === 'string' ? body.reason : null,
			actor,
		});
		if (!res.ok) return json({message: res.message}, res.status);

		const sub = res.submission;
		if (action === 'approve' || action === 'restore') {
			await syncApprovedGuildToDiscovery({
				guildId: sub.guildId,
				description: sub.description,
				categoryType: sub.categoryType,
				primaryLanguage: sub.primaryLanguage,
				customTags: sub.customTags,
				reviewerUserId: actor.userId,
				enabled: true,
				status: 'approved',
				reason: sub.reviewReason,
			});
		} else if (action === 'suspend' || action === 'reject') {
			await syncApprovedGuildToDiscovery({
				guildId: sub.guildId,
				description: sub.description,
				categoryType: sub.categoryType,
				primaryLanguage: sub.primaryLanguage,
				customTags: sub.customTags,
				reviewerUserId: actor.userId,
				enabled: false,
				status: action === 'reject' ? 'rejected' : 'removed',
				reason: sub.reviewReason,
			});
		}
		return json({ok: true, submission: sub});
	}

	// GET /accounts (paginated search — never dumps whole user DB)
	if (pathname === '/api/v1/sync/admin/v2/accounts' && method === 'GET') {
		const denied = requirePerm('accounts:view_basic');
		if (denied) return denied;
		const q = (reqUrl.searchParams.get('q') ?? '').trim().toLowerCase();
		const filter = (reqUrl.searchParams.get('filter') ?? 'all').trim().toLowerCase();
		const page = Math.max(1, Number.parseInt(reqUrl.searchParams.get('page') ?? '1', 10) || 1);
		const limit = Math.min(50, Math.max(1, Number.parseInt(reqUrl.searchParams.get('limit') ?? '20', 10) || 20));

		const userRepo = getUserRepository();
		const govRes = await getFirebaseTable('sync_admin_governance');
		const restrictedMap: Record<string, {reason: string; at: string}> = {};
		if (govRes?.rawJson) {
			try {
				const parsed = JSON.parse(govRes.rawJson) as {restrictedUsers?: Record<string, {reason: string; at: string}>};
				if (parsed.restrictedUsers) Object.assign(restrictedMap, parsed.restrictedUsers);
			} catch {
				// Ignore
			}
		}

		// Exact snowflake fast-path
		if (/^\d{1,22}$/.test(q)) {
			const exact = await userRepo.findUnique(createUserID(BigInt(q)));
			if (!exact) return json({accounts: [], total: 0, page: 1, limit});
			return json({
				accounts: [safeUserSummary(exact, restrictedMap[exact.id.toString()] ?? null)],
				total: 1,
				page: 1,
				limit,
			});
		}

		const userIds = await collectTableIds('users', 'user_id');
		const orderedIds = [...userIds].sort((a, b) => (BigInt(b) > BigInt(a) ? 1 : BigInt(b) < BigInt(a) ? -1 : 0));
		const matched: Array<ReturnType<typeof safeUserSummary>> = [];
		for (const uid of orderedIds) {
			const u = await userRepo.findUnique(createUserID(BigInt(uid)));
			if (!u) continue;
			const summary = safeUserSummary(u, restrictedMap[uid] ?? null);
			if (filter === 'verified' && !summary.email_verified && !u.badgeIds.has(900000000000000001n)) continue;
			if (filter === 'staff' && !summary.is_staff && !summary.is_founder) continue;
			if (filter === 'suspended' && !summary.is_suspended && !summary.is_restricted) continue;
			if (filter === 'bot' && !summary.is_bot) continue;
			if (q) {
				const hay = `${summary.id} ${summary.username} ${summary.global_name ?? ''}`.toLowerCase();
				if (!hay.includes(q)) continue;
			}
			matched.push(summary);
		}
		const offset = (page - 1) * limit;
		return json({
			accounts: matched.slice(offset, offset + limit),
			total: matched.length,
			page,
			limit,
		});
	}

	// GET /accounts/:userId (complete profile view — zero secrets)
	const acctDetailMatch = /^\/api\/v1\/sync\/admin\/v2\/accounts\/(\d{1,22})$/.exec(pathname);
	if (acctDetailMatch && method === 'GET') {
		const denied = requirePerm('accounts:view_full');
		if (denied) return denied;
		const targetId = acctDetailMatch[1]!;
		const userRepo = getUserRepository();
		const target = await userRepo.findUnique(createUserID(BigInt(targetId)));
		if (!target) return json({message: 'Account not found.'}, 404);

		const guildRepo = getGuildRepository();
		const [modState, likesSummary, connections, guilds, staffList] = await Promise.all([
			getAccountModerationState(targetId),
			getAccountLikesSummary(targetId, null),
			listPublicUserIntegrations(targetId, {
				viewerUserId: targetId, // Staff account view shows verified non-secret public/linked metadata only
				isFriend: false,
				sharesMutualGuild: false,
			}),
			guildRepo.listUserGuilds(createUserID(BigInt(targetId))).catch(() => []),
			listStaffRoles(),
		]);

		const badges = SYNC_BADGE_CATALOG.filter((b) => target.badgeIds.has(BigInt(b.id))).map((b) => ({
			id: b.id,
			name: b.name,
			category: b.category,
			color: b.color,
			description: b.description,
			svg: b.svg,
			owner_only: isOwnerOnlyBadgeId(b.id),
		}));

		// Friend count only when caller holds friends:view permission (never exposes private friend list)
		let friendCount: number | null = null;
		if (hasPermission(actor.role, 'friends:view')) {
			try {
				const relRes = await getFirebaseTable('user_relationships');
				if (relRes?.rawJson) {
					const parsed = JSON.parse(relRes.rawJson, deserializeReviver) as unknown;
					let count = 0;
					const walk = (n: unknown): void => {
						if (!n || typeof n !== 'object') return;
						if (Array.isArray(n)) {
							for (const i of n) walk(i);
							return;
						}
						const r = n as Record<string, unknown>;
						if (String(r.user_id ?? '') === targetId && Number(r.type) === 1) count += 1;
						for (const v of Object.values(r)) {
							if (v && typeof v === 'object') walk(v);
						}
					};
					walk(parsed);
					friendCount = count;
				} else {
					friendCount = 0;
				}
			} catch {
				friendCount = null;
			}
		}

		const staffAssignment = staffList.find((s) => s.userId === targetId) ?? null;

		return json({
			account: {
				...safeUserSummary(target, modState.restriction),
				bio: target.bio ?? null,
				pronouns: target.pronouns ?? null,
				banner_color: target.bannerColor ?? null,
				avatar_color: target.avatarColor ?? null,
				email: hasPermission(actor.role, 'accounts:flags') ? target.email : null,
				staff_role: isOwnerAccount(target.username, target.acls, targetId) ? 'owner' : (staffAssignment?.role ?? null),
				is_owner: isOwnerAccount(target.username, target.acls, targetId),
				badges,
				connected_accounts: connections,
				likes_count: likesSummary.count,
				friend_count: friendCount,
				guilds: guilds.slice(0, 50).map((g) => ({
					id: g.id.toString(),
					name: g.name,
					icon: guildIconUrl(g.id.toString(), g.iconHash),
					member_count: g.memberCount,
					is_owner: g.ownerId === target.id,
				})),
				moderation_history: modState.history,
				restriction: modState.restriction,
				gifts_received: modState.gifts,
			},
		});
	}

	// POST /accounts/:userId/actions (warn, restrict, unrestrict, suspend, restore, update_flags)
	const acctActionMatch = /^\/api\/v1\/sync\/admin\/v2\/accounts\/(\d{1,22})\/actions$/.exec(pathname);
	if (acctActionMatch && method === 'POST') {
		const targetId = acctActionMatch[1]!;
		const body = await readJson(request);
		const action = String(body.action ?? '');
		const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
		if (reason.length < 3) {
			return json({message: 'Provide a clear reason (at least 3 characters) for audit logging.'}, 400);
		}
		if (['suspend', 'restore'].includes(action)) {
			const denied = requirePerm('accounts:suspend');
			if (denied) return denied;
		} else if (action === 'update_flags') {
			const denied = requirePerm('accounts:flags');
			if (denied) return denied;
		} else if (['warn', 'restrict', 'unrestrict'].includes(action)) {
			const denied = requirePerm('accounts:moderate');
			if (denied) return denied;
		} else {
			return json({message: 'Invalid account moderation action.'}, 400);
		}

		const userRepo = getUserRepository();
		const target = await userRepo.findUnique(createUserID(BigInt(targetId)));
		if (!target) return json({message: 'Account not found.'}, 404);
		if (isOwnerAccount(target.username, target.acls, targetId) && actor.role !== 'owner') {
			return json({message: 'Cannot moderate the SYNC owner account.'}, 403);
		}

		let durationHours: number | null = null;
		if (action === 'suspend') {
			durationHours = Math.min(24 * 365, Math.max(1, Number(body.duration_hours ?? 24) || 24));
			const until = new Date(Date.now() + durationHours * 3_600_000);
			await userRepo.patchUpsert(target.id, {temp_banned_until: until}, target.toRow());
			await revokeAllAuthSessions({users: userRepo, gateway: getGatewayService()}, target.id).catch(() => 0);
		} else if (action === 'restore') {
			await userRepo.patchUpsert(target.id, {temp_banned_until: null}, target.toRow());
		} else if (action === 'update_flags') {
			let nextFlags = target.flags;
			const nextBadges = new Set<bigint>(target.badgeIds);
			const toggle = (bit: bigint, enabled: unknown) => {
				if (typeof enabled !== 'boolean') return;
				nextFlags = enabled ? nextFlags | bit : nextFlags & ~bit;
			};
			toggle(UserFlags.STAFF, body.is_staff);
			toggle(UserFlags.PARTNER, body.is_partner);
			toggle(UserFlags.BUG_HUNTER, body.is_bug_hunter);
			if (typeof body.has_verified_badge === 'boolean') {
				toggle(UserFlags.VERIFIED_BADGE, body.has_verified_badge);
				if (body.has_verified_badge) nextBadges.add(900000000000000001n);
				else nextBadges.delete(900000000000000001n);
			}
			if (typeof body.has_rgb_nameplate === 'boolean') {
				toggle(UserFlags.RGB_NAMEPLATE, body.has_rgb_nameplate);
				if (body.has_rgb_nameplate) nextBadges.add(900000000000000041n);
				else nextBadges.delete(900000000000000041n);
			}
			const patch: Record<string, unknown> = {flags: nextFlags, badge_ids: nextBadges};
			if (typeof body.email_verified === 'boolean') patch.email_verified = body.email_verified;
			await userRepo.patchUpsert(target.id, patch as never, target.toRow());
		}

		const record = await recordAccountModeration({
			actor,
			targetUserId: targetId,
			targetUsername: target.username,
			action: action as 'warn' | 'restrict' | 'unrestrict' | 'suspend' | 'restore' | 'update_flags',
			reason,
			durationHours,
		});
		return json({ok: true, record});
	}

	// GET /badges/catalog
	if (pathname === '/api/v1/sync/admin/v2/badges/catalog' && method === 'GET') {
		const denied = requirePerm('badges:manage');
		if (denied) return denied;
		return json({
			badges: getBadgeManagementCatalog().map((b) => ({
				...b,
				can_manage: !b.owner_only || actor.role === 'owner',
			})),
		});
	}

	// GET /badges/history
	if (pathname === '/api/v1/sync/admin/v2/badges/history' && method === 'GET') {
		const denied = requirePerm('badges:manage');
		if (denied) return denied;
		const userIdFilter = reqUrl.searchParams.get('user_id')?.trim() || null;
		return json({history: await getBadgeHistory(userIdFilter)});
	}

	// POST /accounts/:userId/badges — grant badge
	const badgeGrantMatch = /^\/api\/v1\/sync\/admin\/v2\/accounts\/(\d{1,22})\/badges$/.exec(pathname);
	if (badgeGrantMatch && method === 'POST') {
		const denied = requirePerm('badges:manage');
		if (denied) return denied;
		const targetId = badgeGrantMatch[1]!;
		const body = await readJson(request);
		const badgeId = typeof body.badge_id === 'string' ? body.badge_id.trim() : '';
		if (!/^\d{1,22}$/.test(badgeId)) {
			return json({message: 'Provide a valid badge_id.'}, 400);
		}
		const userRepo = getUserRepository();
		const target = await userRepo.findUnique(createUserID(BigInt(targetId)));
		if (!target) return json({message: 'Account not found.'}, 404);
		const res = await grantBadgeToUser({
			actor,
			targetUserId: targetId,
			targetUsername: target.username,
			targetIsOwner: isOwnerAccount(target.username, target.acls, targetId),
			badgeId,
			reason: typeof body.reason === 'string' ? body.reason : null,
			confirmPrivileged: body.confirm_privileged === true,
			alreadyOwned: target.badgeIds.has(BigInt(badgeId)),
			applyGrant: async () => {
				const nextBadges = new Set<bigint>(target.badgeIds);
				nextBadges.add(BigInt(badgeId));
				let nextFlags = target.flags;
				if (badgeId === '900000000000000001') nextFlags |= UserFlags.VERIFIED_BADGE;
				if (badgeId === '900000000000000041') nextFlags |= UserFlags.RGB_NAMEPLATE;
				await userRepo.patchUpsert(target.id, {badge_ids: nextBadges, flags: nextFlags}, target.toRow());
			},
		});
		if (!res.ok) return json({code: res.code, message: res.message}, res.status);
		return json({ok: true, record: res.record}, 201);
	}

	// DELETE /accounts/:userId/badges/:badgeId — remove badge
	const badgeRemoveMatch = /^\/api\/v1\/sync\/admin\/v2\/accounts\/(\d{1,22})\/badges\/(\d{1,22})$/.exec(pathname);
	if (badgeRemoveMatch && method === 'DELETE') {
		const denied = requirePerm('badges:manage');
		if (denied) return denied;
		const targetId = badgeRemoveMatch[1]!;
		const badgeId = badgeRemoveMatch[2]!;
		const body = await readJson(request);
		const reason = typeof body.reason === 'string'
			? body.reason
			: reqUrl.searchParams.get('reason');
		const confirmPrivileged = body.confirm_privileged === true || reqUrl.searchParams.get('confirm_privileged') === 'true';
		const userRepo = getUserRepository();
		const target = await userRepo.findUnique(createUserID(BigInt(targetId)));
		if (!target) return json({message: 'Account not found.'}, 404);
		const res = await removeBadgeFromUser({
			actor,
			targetUserId: targetId,
			targetUsername: target.username,
			targetIsOwner: isOwnerAccount(target.username, target.acls, targetId),
			badgeId,
			reason: reason ?? null,
			confirmPrivileged,
			currentlyOwned: target.badgeIds.has(BigInt(badgeId)),
			applyRemove: async () => {
				const nextBadges = new Set<bigint>(target.badgeIds);
				nextBadges.delete(BigInt(badgeId));
				let nextFlags = target.flags;
				if (badgeId === '900000000000000001') nextFlags &= ~UserFlags.VERIFIED_BADGE;
				if (badgeId === '900000000000000041') nextFlags &= ~UserFlags.RGB_NAMEPLATE;
				await userRepo.patchUpsert(target.id, {badge_ids: nextBadges, flags: nextFlags}, target.toRow());
			},
		});
		if (!res.ok) return json({code: res.code, message: res.message}, res.status);
		return json({ok: true, record: res.record});
	}

	// GET /gifts/catalog
	if (pathname === '/api/v1/sync/admin/v2/gifts/catalog' && method === 'GET') {
		const denied = requirePerm('gifts:grant');
		if (denied) return denied;
		return json({items: getRealGiftCatalog()});
	}

	// GET /gifts/history
	if (pathname === '/api/v1/sync/admin/v2/gifts/history' && method === 'GET') {
		const denied = requirePerm('gifts:grant');
		if (denied) return denied;
		const gov = await getGovernanceSnapshot();
		return json({gifts: gov.gifts});
	}

	// POST /gifts
	if (pathname === '/api/v1/sync/admin/v2/gifts' && method === 'POST') {
		const denied = requirePerm('gifts:grant');
		if (denied) return denied;
		const body = await readJson(request);
		const recipientUserId = typeof body.recipient_user_id === 'string' ? body.recipient_user_id.trim() : '';
		const itemType = body.item_type === 'entitlement' ? 'entitlement' : 'badge';
		const itemId = typeof body.item_id === 'string' ? body.item_id.trim() : '';
		if (!isValidSnowflakeId(recipientUserId)) {
			return json({message: 'Select a valid recipient account.'}, 400);
		}
		const userRepo = getUserRepository();
		const target = await userRepo.findUnique(createUserID(BigInt(recipientUserId)));
		if (!target) return json({message: 'Recipient account not found.'}, 404);

		const isPremiumAlready = (target.premiumFlags & PremiumFlags.ENABLED_OVERRIDE) !== 0;
		const alreadyOwned =
			itemType === 'entitlement'
				? itemId === 'sync_premium_override' && isPremiumAlready
				: /^\d+$/.test(itemId) && target.badgeIds.has(BigInt(itemId));

		const res = await grantGiftToUser({
			actor,
			recipientUserId,
			recipientUsername: target.username,
			recipientIsOwner: isOwnerAccount(target.username, target.acls, recipientUserId),
			itemType,
			itemId,
			message: typeof body.message === 'string' ? body.message : null,
			idempotencyKey: typeof body.idempotency_key === 'string' ? body.idempotency_key : null,
			alreadyOwned,
			confirmPrivileged: body.confirm_privileged === true,
			applyGrant: async () => {
				if (itemType === 'entitlement' && itemId === 'sync_premium_override') {
					await userRepo.patchUpsert(
						target.id,
						{
							premium_flags: target.premiumFlags | PremiumFlags.ENABLED_OVERRIDE,
							premium_type: (target.premiumType ?? 2) as never,
						},
						target.toRow(),
					);
					return;
				}
				const nextBadges = new Set<bigint>(target.badgeIds);
				nextBadges.add(BigInt(itemId));
				await userRepo.patchUpsert(target.id, {badge_ids: nextBadges}, target.toRow());
			},
		});
		if (!res.ok) return json({code: res.code, message: res.message}, res.status);
		return json({ok: true, gift: res.gift}, 201);
	}

	// GET /reports
	if (pathname === '/api/v1/sync/admin/v2/reports' && method === 'GET') {
		const denied = requirePerm('reports:view');
		if (denied) return denied;
		const reports = await listSyncReports({
			actorRole: actor.role,
			status: reqUrl.searchParams.get('status') ?? 'all',
			reportType: reqUrl.searchParams.get('report_type') ?? 'all',
		});
		return json({reports});
	}

	// GET / PATCH /reports/:reportId (case-gated access w/ mandatory audit reason!)
	const reportCaseMatch = /^\/api\/v1\/sync\/admin\/v2\/reports\/([^/]+)$/.exec(pathname);
	if (reportCaseMatch) {
		const reportId = decodeURIComponent(reportCaseMatch[1] ?? '');
		if (method === 'GET') {
			const reason = reqUrl.searchParams.get('access_reason') ?? request.headers.get('x-sync-access-reason') ?? '';
			const res = await accessSyncReportCase({reportId, accessReason: reason, actor});
			if (!res.ok) return json({message: res.message}, res.status);
			return json({report: res.report});
		}
		if (method === 'PATCH') {
			const body = await readJson(request);
			const res = await updateSyncReportCase({
				reportId,
				status: typeof body.status === 'string' ? (body.status as never) : undefined,
				resolutionNote: typeof body.resolution_note === 'string' ? body.resolution_note : undefined,
				addNote: typeof body.note === 'string' ? body.note : undefined,
				actor,
			});
			if (!res.ok) return json({message: res.message}, res.status);
			return json({ok: true, report: res.report});
		}
	}

	// GET /connections/status
	if (pathname === '/api/v1/sync/admin/v2/connections/status' && method === 'GET') {
		const denied = requirePerm('connections:view');
		if (denied) return denied;
		const origin = resolveOrigin(request);
		const catalog = getPublicIntegrationCatalog(origin);
		const intTable = await getFirebaseTable('sync_integrations');
		const linkedCounts: Record<string, number> = {};
		if (intTable?.rawJson) {
			try {
				const parsed = JSON.parse(intTable.rawJson) as {
					connectionsByUser?: Record<string, Record<string, {provider?: string}>>;
				};
				for (const userMap of Object.values(parsed.connectionsByUser ?? {})) {
					for (const rec of Object.values(userMap ?? {})) {
						if (rec?.provider) linkedCounts[rec.provider] = (linkedCounts[rec.provider] ?? 0) + 1;
					}
				}
			} catch {
				// Ignore
			}
		}
		return json({
			providers: catalog.map((p) => ({
				...p,
				linked_accounts_count: linkedCounts[p.id] ?? 0,
			})),
		});
	}

	const dispatchDueSchedules = async () => {
		const due = await getDueScheduledBroadcasts();
		if (due.length === 0) return 0;
		const [userIds, guildIds] = await Promise.all([
			collectTableIds('users', 'user_id'),
			collectTableIds('guilds', 'guild_id'),
		]);
		const userRepo = getUserRepository();
		const nowMs = Date.now();
		const eligibleIds: Array<ReturnType<typeof createUserID>> = [];
		let skippedCount = 0;
		for (const uid of userIds) {
			const u = await userRepo.findUnique(createUserID(BigInt(uid)));
			if (u && isSynciaBroadcastEligible(u, nowMs)) eligibleIds.push(u.id);
			else skippedCount += 1;
		}
		let executed = 0;
		for (const sched of due) {
			const delivery = await sendSynciaBroadcastDms({
				recipientIds: eligibleIds,
				renderForRecipient: (recipient) =>
					composeSynciaRichMessage({
						renderedText: applySynciaShortcuts(sched.content, {
							username: recipient.username,
							displayName: recipient.globalName,
							userId: recipient.id.toString(),
							userCount: userIds.length,
							serverCount: guildIds.length,
						}),
						gifUrl: sched.gifUrl,
						attachments: sched.attachments,
						pollId: sched.pollId,
					}),
			});
			if (delivery.ok) {
				await markBroadcastSent(sched.broadcastId, {
					totalEligible: eligibleIds.length,
					sentCount: delivery.sentCount,
					skippedCount,
					failedCount: delivery.failedCount,
					deliveries: delivery.deliveries,
				});
				executed += 1;
			}
		}
		return executed;
	};

	// GET /broadcast/preview (Owner only — real eligible recipient count + shortcuts)
	if (pathname === '/api/v1/sync/admin/v2/broadcast/preview' && method === 'GET') {
		const denied = requirePerm('broadcast:send');
		if (denied) return denied;
		const userRepo = getUserRepository();
		const [userIds, guildIds, dmsDisabled] = await Promise.all([
			collectTableIds('users', 'user_id'),
			collectTableIds('guilds', 'guild_id'),
			systemDmsHidden(),
		]);
		const nowMs = Date.now();
		let eligibleCount = 0;
		let skippedCount = 0;
		for (const uid of userIds) {
			const u = await userRepo.findUnique(createUserID(BigInt(uid)));
			if (u && isSynciaBroadcastEligible(u, nowMs)) eligibleCount += 1;
			else skippedCount += 1;
		}
		return json({
			eligible_count: eligibleCount,
			skipped_count: skippedCount,
			total_users: userIds.length,
			total_servers: guildIds.length,
			direct_messages_disabled: dmsDisabled,
			max_length: SYNCIA_BROADCAST_MAX_LENGTH,
			shortcuts: SYNCIA_SHORTCUTS,
		});
	}

	// GET /broadcast/history (Owner only — also runs any due scheduled messages)
	if (pathname === '/api/v1/sync/admin/v2/broadcast/history' && method === 'GET') {
		const denied = requirePerm('broadcast:send');
		if (denied) return denied;
		await dispatchDueSchedules().catch(() => 0);
		const [autoList, legacyList, polls] = await Promise.all([
			listAutomationBroadcasts(),
			listSynciaBroadcasts(),
			listAllSynciaPolls(),
		]);
		const pollMap = new Map(polls.map((p) => [p.poll_id, p]));
		const merged = autoList.map((b) => ({
			...b,
			poll: b.pollId ? (pollMap.get(b.pollId) ?? null) : null,
			can_recall: b.deliveries.length > 0,
		}));
		// Keep legacy pre-automation entries visible cleanly
		for (const leg of legacyList) {
			if (merged.some((m) => m.broadcastId === leg.broadcastId)) continue;
			merged.push({
				broadcastId: leg.broadcastId,
				idempotencyKey: leg.idempotencyKey,
				status: 'sent',
				mode: leg.mode,
				content: leg.content,
				gifUrl: null,
				attachments: [],
				pollId: null,
				actorUserId: leg.actorUserId,
				actorUsername: leg.actorUsername,
				scheduledAt: null,
				sendToNewUsers: false,
				welcomeActivatedAt: null,
				totalEligible: leg.totalEligible,
				sentCount: leg.sentCount,
				skippedCount: leg.skippedCount,
				failedCount: leg.failedCount,
				deliveries: [],
				deletedAt: null,
				createdAt: leg.createdAt,
				sentAt: leg.createdAt,
				poll: null,
				can_recall: false,
			});
		}
		merged.sort((a, b) => (Date.parse(b.createdAt) || 0) - (Date.parse(a.createdAt) || 0));
		return json({broadcasts: merged, polls});
	}

	// GET /broadcast/polls (Owner only — live poll graphs)
	if (pathname === '/api/v1/sync/admin/v2/broadcast/polls' && method === 'GET') {
		const denied = requirePerm('broadcast:send');
		if (denied) return denied;
		return json({polls: await listAllSynciaPolls()});
	}

	// POST /broadcast/polls/:pollId/close (Owner only)
	const pollCloseMatch = /^\/api\/v1\/sync\/admin\/v2\/broadcast\/polls\/([^/]+)\/close$/.exec(pathname);
	if (pollCloseMatch && method === 'POST') {
		const denied = requirePerm('broadcast:send');
		if (denied) return denied;
		const pollId = decodeURIComponent(pollCloseMatch[1] ?? '');
		const body = await readJson(request);
		const res = await setSynciaPollClosed(pollId, body.closed !== false);
		if (!res.ok) return json({message: res.message}, res.status);
		return json({ok: true, poll: res.poll});
	}

	// POST /broadcast/process-scheduled (Owner only)
	if (pathname === '/api/v1/sync/admin/v2/broadcast/process-scheduled' && method === 'POST') {
		const denied = requirePerm('broadcast:send');
		if (denied) return denied;
		const executed = await dispatchDueSchedules();
		return json({ok: true, executed});
	}

	// PATCH /broadcast/:broadcastId/welcome (Owner only — toggle sending past message to new users)
	const bWelcomeMatch = /^\/api\/v1\/sync\/admin\/v2\/broadcast\/([^/]+)\/welcome$/.exec(pathname);
	if (bWelcomeMatch && method === 'PATCH') {
		const denied = requirePerm('broadcast:send');
		if (denied) return denied;
		const broadcastId = decodeURIComponent(bWelcomeMatch[1] ?? '');
		const body = await readJson(request);
		const updated = await toggleWelcomeForBroadcast(broadcastId, body.enabled === true);
		if (!updated) return json({message: 'Broadcast not found or cannot be toggled.'}, 404);
		return json({ok: true, broadcast: updated});
	}

	// POST /broadcast/:broadcastId/send-now (Owner only — execute scheduled broadcast immediately)
	const bSendNowMatch = /^\/api\/v1\/sync\/admin\/v2\/broadcast\/([^/]+)\/send-now$/.exec(pathname);
	if (bSendNowMatch && method === 'POST') {
		const denied = requirePerm('broadcast:send');
		if (denied) return denied;
		const broadcastId = decodeURIComponent(bSendNowMatch[1] ?? '');
		const sched = await getAutomationBroadcast(broadcastId);
		if (!sched || sched.status !== 'scheduled') {
			return json({message: 'Scheduled broadcast not found.'}, 404);
		}
		const [userIds, guildIds] = await Promise.all([
			collectTableIds('users', 'user_id'),
			collectTableIds('guilds', 'guild_id'),
		]);
		const userRepo = getUserRepository();
		const nowMs = Date.now();
		const eligibleIds: Array<ReturnType<typeof createUserID>> = [];
		let skippedCount = 0;
		for (const uid of userIds) {
			const u = await userRepo.findUnique(createUserID(BigInt(uid)));
			if (u && isSynciaBroadcastEligible(u, nowMs)) eligibleIds.push(u.id);
			else skippedCount += 1;
		}
		const delivery = await sendSynciaBroadcastDms({
			recipientIds: eligibleIds,
			renderForRecipient: (recipient) =>
				composeSynciaRichMessage({
					renderedText: applySynciaShortcuts(sched.content, {
						username: recipient.username,
						displayName: recipient.globalName,
						userId: recipient.id.toString(),
						userCount: userIds.length,
						serverCount: guildIds.length,
					}),
					gifUrl: sched.gifUrl,
					attachments: sched.attachments,
					pollId: sched.pollId,
				}),
		});
		if (!delivery.ok) return json({code: delivery.code, message: delivery.message}, delivery.status);
		const updated = await markBroadcastSent(sched.broadcastId, {
			totalEligible: eligibleIds.length,
			sentCount: delivery.sentCount,
			skippedCount,
			failedCount: delivery.failedCount,
			deliveries: delivery.deliveries,
		});
		return json({ok: true, broadcast: updated});
	}

	// DELETE /broadcast/:broadcastId (Owner only — cancel scheduled OR recall/delete sent DMs!)
	const bDeleteMatch = /^\/api\/v1\/sync\/admin\/v2\/broadcast\/([^/]+)$/.exec(pathname);
	if (bDeleteMatch && method === 'DELETE') {
		const denied = requirePerm('broadcast:send');
		if (denied) return denied;
		const broadcastId = decodeURIComponent(bDeleteMatch[1] ?? '');
		const existing = await getAutomationBroadcast(broadcastId);
		if (!existing) return json({message: 'Broadcast not found.'}, 404);
		if (existing.status === 'scheduled') {
			const cancelled = await cancelScheduledBroadcast(broadcastId);
			return json({ok: true, broadcast: cancelled, deleted_messages_count: 0, failed_deletes_count: 0});
		}
		const marked = await markBroadcastDeleted(broadcastId);
		if (!marked) return json({message: 'Broadcast not found.'}, 404);
		const shouldRecall = reqUrl.searchParams.get('recall') !== 'false';
		const recallRes =
			shouldRecall && marked.deliveries.length > 0
				? await recallSynciaMessages(marked.deliveries)
				: {deletedCount: 0, failedCount: 0};
		return json({
			ok: true,
			broadcast: marked.broadcast,
			deleted_messages_count: recallRes.deletedCount,
			failed_deletes_count: recallRes.failedCount,
		});
	}

	// POST /broadcast (Owner only — immediate, test, scheduled, or welcome-only with rich media & polls)
	if (pathname === '/api/v1/sync/admin/v2/broadcast' && method === 'POST') {
		const denied = requirePerm('broadcast:send');
		if (denied) return denied;
		if (!checkPlatformRateLimit(`broadcast:${actor.userId}`, 10)) {
			return json(
				{code: 'RATE_LIMITED', message: 'Too many Syncia broadcasts sent recently. Wait a minute and try again.'},
				429,
			);
		}
		const body = await readJson(request);
		const content = typeof body.content === 'string' ? body.content.trim() : '';
		const gifUrlRaw = typeof body.gif_url === 'string' ? body.gif_url.trim() : '';
		const gifUrl = gifUrlRaw && isSafeMediaUrl(gifUrlRaw) ? gifUrlRaw : null;
		if (gifUrlRaw && !gifUrl) {
			return json({code: 'INVALID_GIF_URL', message: 'GIF URL must start with https://, http://, or /api/media/.'}, 400);
		}
		const attachments = sanitizeAttachments(body.attachments);
		const pollInput = createPollInputFromRaw(body.poll);

		if (!content && !gifUrl && attachments.length === 0 && !pollInput) {
			return json({code: 'EMPTY_MESSAGE', message: 'Add text, a GIF, an attachment, or a poll.'}, 400);
		}
		if (content.length > SYNCIA_BROADCAST_MAX_LENGTH) {
			return json(
				{code: 'MESSAGE_TOO_LONG', message: `Message must be ${SYNCIA_BROADCAST_MAX_LENGTH} characters or fewer.`},
				400,
			);
		}

		const rawMode = String(body.mode ?? 'all');
		const mode: 'all' | 'test' | 'scheduled' | 'welcome' =
			rawMode === 'test' || rawMode === 'scheduled' || rawMode === 'welcome' ? rawMode : 'all';
		const sendToNewUsers = body.send_to_new_users === true || mode === 'welcome';

		if (mode === 'all' && body.confirm_all !== true) {
			return json(
				{code: 'CONFIRMATION_REQUIRED', message: 'Explicit confirmation is required to DM every SYNC user.'},
				400,
			);
		}

		let scheduledAt: string | null = null;
		if (mode === 'scheduled') {
			const ms = typeof body.scheduled_at === 'string' ? Date.parse(body.scheduled_at) : Number.NaN;
			if (!Number.isFinite(ms) || ms <= Date.now() + 10_000) {
				return json({code: 'INVALID_SCHEDULE_TIME', message: 'Schedule time must be in the future.'}, 400);
			}
			scheduledAt = new Date(ms).toISOString();
		}

		const idempotencyKey = typeof body.idempotency_key === 'string' ? body.idempotency_key.trim() : '';
		if (idempotencyKey) {
			const existing = await findAutomationBroadcastByIdempotencyKey(idempotencyKey);
			if (existing) return json({ok: true, broadcast: existing, duplicate: true});
		}

		// Scheduled or Welcome-only: persist now without sending immediately
		if (mode === 'scheduled' || mode === 'welcome') {
			const created = await createAutomationBroadcast({
				idempotencyKey: idempotencyKey || null,
				status: mode === 'scheduled' ? 'scheduled' : 'welcome_only',
				mode,
				content,
				gifUrl,
				attachments,
				pollInput,
				actorUserId: actor.userId,
				actorUsername: actor.username,
				scheduledAt,
				sendToNewUsers,
			});
			return json({ok: true, broadcast: created.broadcast, poll: created.poll}, 201);
		}

		// Immediate send (all or test)
		const userRepo = getUserRepository();
		const [userIds, guildIds] = await Promise.all([
			collectTableIds('users', 'user_id'),
			collectTableIds('guilds', 'guild_id'),
		]);
		const recipientIds: Array<ReturnType<typeof createUserID>> = [];
		let skippedCount = 0;
		if (mode === 'test') {
			recipientIds.push(session.user.id);
		} else {
			const nowMs = Date.now();
			for (const uid of userIds) {
				const u = await userRepo.findUnique(createUserID(BigInt(uid)));
				if (u && isSynciaBroadcastEligible(u, nowMs)) recipientIds.push(u.id);
				else skippedCount += 1;
			}
		}

		// Pre-create record & poll so pollId is embedded inside every delivered DM!
		const pre = await createAutomationBroadcast({
			idempotencyKey: idempotencyKey || null,
			status: 'sent',
			mode,
			content,
			gifUrl,
			attachments,
			pollInput,
			actorUserId: actor.userId,
			actorUsername: actor.username,
			sendToNewUsers: mode === 'all' ? sendToNewUsers : false,
			totalEligible: recipientIds.length,
			skippedCount,
		});

		const delivery = await sendSynciaBroadcastDms({
			recipientIds,
			renderForRecipient: (recipient) =>
				composeSynciaRichMessage({
					renderedText: applySynciaShortcuts(content, {
						username: recipient.username,
						displayName: recipient.globalName,
						userId: recipient.id.toString(),
						userCount: userIds.length,
						serverCount: guildIds.length,
					}),
					gifUrl,
					attachments,
					pollId: pre.poll?.pollId ?? null,
				}),
		});
		if (!delivery.ok) {
			await markBroadcastDeleted(pre.broadcast.broadcastId);
			return json({code: delivery.code, message: delivery.message}, delivery.status);
		}

		const finalized = await markBroadcastSent(pre.broadcast.broadcastId, {
			totalEligible: recipientIds.length,
			sentCount: delivery.sentCount,
			skippedCount,
			failedCount: delivery.failedCount,
			deliveries: delivery.deliveries,
		});
		await recordSynciaBroadcast({
			actor,
			mode,
			content: content || (pollInput ? `[Poll] ${pollInput.question}` : '[Media]'),
			idempotencyKey: idempotencyKey || null,
			totalEligible: recipientIds.length,
			sentCount: delivery.sentCount,
			skippedCount,
			failedCount: delivery.failedCount,
		});
		return json(
			{
				ok: true,
				broadcast: finalized,
				poll: pre.poll,
				failed_user_ids: delivery.failedUserIds,
			},
			201,
		);
	}

	// GET /audit
	if (pathname === '/api/v1/sync/admin/v2/audit' && method === 'GET') {
		const denied = requirePerm('audit:view');
		if (denied) return denied;
		const q = (reqUrl.searchParams.get('q') ?? '').trim().toLowerCase();
		const gov = await getGovernanceSnapshot();
		const entries = q
			? gov.auditLog.filter((e) =>
					`${e.actorUsername} ${e.action} ${e.targetType} ${e.targetId} ${e.reason ?? ''}`
						.toLowerCase()
						.includes(q),
				)
			: gov.auditLog;
		return json({entries: entries.slice(0, 300), total: entries.length});
	}

	// GET / PUT /staff
	if (pathname === '/api/v1/sync/admin/v2/staff') {
		if (method === 'GET') {
			const denied = requirePerm('audit:view');
			if (denied) return denied;
			return json({
				staff: await listStaffRoles(),
				role_permissions: ROLE_PERMISSIONS,
			});
		}
		if (method === 'PUT') {
			const denied = requirePerm('staff:manage');
			if (denied) return denied;
			const body = await readJson(request);
			const targetUserId = typeof body.user_id === 'string' ? body.user_id.trim() : '';
			const rawRole = body.role === null || body.role === '' ? null : String(body.role);
			if (!isValidSnowflakeId(targetUserId)) {
				return json({message: 'Invalid user ID.'}, 400);
			}
			if (rawRole !== null && !['admin', 'moderator', 'reviewer'].includes(rawRole)) {
				return json({message: 'Role must be admin, moderator, reviewer, or null.'}, 400);
			}
			const target = await getUserRepository().findUnique(createUserID(BigInt(targetUserId)));
			if (!target) return json({message: 'Account not found.'}, 404);
			const res = await setStaffRoleAssignment({
				actor,
				targetUserId,
				targetUsername: target.username,
				targetIsOwner: isOwnerAccount(target.username, target.acls, targetUserId),
				role: rawRole as Exclude<StaffRole, 'owner'> | null,
			});
			if (!res.ok) return json({message: res.message}, res.status);
			return json({ok: true, staff: res.staffRoles});
		}
	}

	return json({code: 'NOT_FOUND', message: 'Unknown SYNC admin v2 endpoint.'}, 404);
}
