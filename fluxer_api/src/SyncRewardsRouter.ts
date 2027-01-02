// SPDX-License-Identifier: AGPL-3.0-or-later

import {
	checkPlatformRateLimit,
	hashIpSafe,
	hasPermission,
	recordRewardsAuditEvent,
	resolveStaffRole,
	type StaffRole,
} from '@app/api/admin/SyncPlatformService';
import {isValidSnowflakeId} from '@app/api/auth/SyncAccountLikesService';
import {createUserID} from '@app/api/BrandedTypes';
import {getUserRepository} from '@app/api/middleware/ServiceSingletons';
import type {User} from '@app/api/models/User';
import {
	extractAdMobSignedQueryMessage,
	getProviderConfigSummary,
	type SyncPlatformId,
} from '@app/api/rewards/AdProviders';
import type {DecorationSlot} from '@app/api/rewards/DecorationCatalog';
import {
	adjustUserUraniumByAdmin,
	applyEquippedDecorations,
	checkAdStartRateLimit,
	equipOrUnequipDecoration,
	getAdAvailability,
	getEquippedDecorationsMap,
	getRewardsAdminConfig,
	getShopCatalogForUser,
	getUserAdHistory,
	getUserTransactions,
	getWalletSnapshot,
	listDecorationsForAdmin,
	listRewardsAdminTransactions,
	listSuspiciousRewardEvents,
	processVerifiedAdCallback,
	purchaseDecoration,
	startAdRewardSession,
	updateDecorationOverride,
	updateRewardsAdminConfig,
} from '@app/api/rewards/SyncRewardsService';
import type {HonoApp, HonoEnv} from '@app/api/types/HonoEnv';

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

export async function handleSyncRewardsRequest(
	request: Request,
	reqUrl: URL,
	app: HonoApp<HonoEnv>,
): Promise<Response | null> {
	const pathname = reqUrl.pathname;
	const method = request.method.toUpperCase();

	// ===== 1. PUBLIC EQUIPPED COSMETICS (for rendering frames/effects/name styles on profiles) =====
	if (pathname === '/api/v1/sync/rewards/equipped' && method === 'GET') {
		const rawIds = reqUrl.searchParams.get('user_ids') ?? '';
		const ids = rawIds
			.split(',')
			.map((s) => s.trim())
			.filter((s) => isValidSnowflakeId(s))
			.slice(0, 100);
		if (ids.length === 0) return json({equipped: {}});
		return json({equipped: await getEquippedDecorationsMap(ids)});
	}

	// ===== 2. SIGNED SERVER-TO-SERVER REWARDED AD CALLBACK (GET for Google AdMob SSV + POST for HMAC S2S) =====
	const cbMatch = /^\/api\/v1\/sync\/rewards\/ads\/callback\/([^/]+)$/.exec(pathname);
	if (cbMatch && (method === 'GET' || method === 'POST')) {
		const providerId = decodeURIComponent(cbMatch[1] ?? '');
		const ipHash = hashIpSafe(getClientIp(request));
		if (!checkPlatformRateLimit(`ad-cb:${ipHash ?? 'anon'}`, 120)) {
			return json({code: 'RATE_LIMITED', message: 'Too many callbacks.'}, 429);
		}
		if (method === 'GET') {
			const sp = reqUrl.searchParams;
			const res = await processVerifiedAdCallback({
				providerId,
				payload: {
					sessionId: sp.get('custom_data') ?? '',
					userId: sp.get('user_id') ?? '',
					providerTransactionId: sp.get('transaction_id') ?? '',
					timestamp: sp.get('timestamp') ?? '',
					signature: sp.get('signature') ?? '',
					keyId: sp.get('key_id') ?? '',
					signedMessage: extractAdMobSignedQueryMessage(reqUrl.search) ?? '',
				},
				ipHash,
			});
			if (!res.ok) return json({code: res.code, message: res.message}, res.status);
			return json({
				ok: true,
				duplicate: res.duplicate,
				verification_only: res.verificationOnly === true,
				balance: res.wallet?.balance ?? null,
				transaction_id: res.transaction?.id ?? null,
			});
		}
		const rawPayload = await request.text();
		let body: Record<string, unknown> = {};
		try {
			const parsed = JSON.parse(rawPayload);
			if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
				body = parsed as Record<string, unknown>;
			}
		} catch {
			return json({code: 'INVALID_JSON', message: 'Invalid JSON payload.'}, 400);
		}
		const res = await processVerifiedAdCallback({
			providerId,
			payload: {
				sessionId: typeof body.session_id === 'string' ? body.session_id : '',
				userId: typeof body.user_id === 'string' ? body.user_id : '',
				providerTransactionId:
					typeof body.provider_transaction_id === 'string' ? body.provider_transaction_id : '',
				timestamp: body.timestamp != null ? String(body.timestamp) : '',
				signature:
					(typeof body.signature === 'string' ? body.signature : '') ||
					request.headers.get('x-sync-ad-signature')?.trim() ||
					'',
				rawPayload,
			},
			ipHash,
		});
		if (!res.ok) return json({code: res.code, message: res.message}, res.status);
		return json({
			ok: true,
			duplicate: res.duplicate,
			verification_only: res.verificationOnly === true,
			balance: res.wallet?.balance ?? null,
			transaction_id: res.transaction?.id ?? null,
		});
	}

	// ===== 3. AUTHENTICATED USER REWARDS, WALLET & DECORATION SHOP =====
	if (pathname.startsWith('/api/v1/sync/rewards/')) {
		const session = await resolveSession(app, request);
		if (!session) return json({code: 'UNAUTHORIZED', message: 'Sign in to access SYNC Rewards.'}, 401);
		const userId = session.user.id.toString();

		if (pathname === '/api/v1/sync/rewards/wallet' && method === 'GET') {
			const platform = reqUrl.searchParams.get('platform');
			return json(await getWalletSnapshot(userId, platform));
		}

		if (pathname === '/api/v1/sync/rewards/transactions' && method === 'GET') {
			const type = reqUrl.searchParams.get('type') ?? 'all';
			const limit = Number.parseInt(reqUrl.searchParams.get('limit') ?? '50', 10) || 50;
			return json({transactions: await getUserTransactions(userId, {type, limit})});
		}

		if (pathname === '/api/v1/sync/rewards/ads/availability' && method === 'GET') {
			const platform = reqUrl.searchParams.get('platform');
			return json(await getAdAvailability(userId, platform));
		}

		if (pathname === '/api/v1/sync/rewards/ads/history' && method === 'GET') {
			const limit = Number.parseInt(reqUrl.searchParams.get('limit') ?? '30', 10) || 30;
			return json({sessions: await getUserAdHistory(userId, limit)});
		}

		if (pathname === '/api/v1/sync/rewards/ads/sessions' && method === 'POST') {
			if (!checkAdStartRateLimit(userId)) {
				return json({code: 'RATE_LIMITED', message: 'Too many ad requests. Please wait a moment.'}, 429);
			}
			const body = await readJson(request);
			const res = await startAdRewardSession({
				userId,
				platformRaw: typeof body.platform === 'string' ? body.platform : null,
				idempotencyKey: typeof body.idempotency_key === 'string' ? body.idempotency_key : null,
			});
			if (!res.ok) return json({code: res.code, message: res.message}, res.status);
			return json(
				{
					ok: true,
					session: {
						session_id: res.session.sessionId,
						provider_id: res.session.providerId,
						provider_name: res.provider_name,
						platform: res.session.platform,
						reward_amount: res.session.rewardAmount,
						expires_at: res.session.expiresAt,
						launch_config: res.launch_config,
					},
				},
				201,
			);
		}

		if (pathname === '/api/v1/sync/rewards/shop' && method === 'GET') {
			return json(await getShopCatalogForUser(userId));
		}

		if (pathname === '/api/v1/sync/rewards/shop/purchase' && method === 'POST') {
			if (!checkPlatformRateLimit(`shop-buy:${userId}`, 30)) {
				return json({code: 'RATE_LIMITED', message: 'Slow down a little before purchasing again.'}, 429);
			}
			const body = await readJson(request);
			const decorationId = typeof body.decoration_id === 'string' ? body.decoration_id.trim() : '';
			if (!decorationId) return json({code: 'INVALID_ITEM', message: 'Select a decoration to purchase.'}, 400);
			const res = await purchaseDecoration({
				userId,
				decorationId,
				platformRaw: typeof body.platform === 'string' ? body.platform : null,
				idempotencyKey: typeof body.idempotency_key === 'string' ? body.idempotency_key : null,
			});
			if (!res.ok) return json({code: res.code, message: res.message}, res.status);
			return json({
				ok: true,
				duplicate: res.duplicate,
				balance: res.balance,
				owned: res.owned,
				transaction: res.transaction,
			});
		}

		if (pathname === '/api/v1/sync/rewards/shop/equip' && method === 'POST') {
			const body = await readJson(request);
			const slot = String(body.slot ?? '') as DecorationSlot;
			if (slot !== 'frame' && slot !== 'effect' && slot !== 'name' && slot !== 'background') {
				return json({code: 'INVALID_SLOT', message: 'Invalid decoration slot.'}, 400);
			}
			const decorationId =
				body.decoration_id === null || body.decoration_id === ''
					? null
					: typeof body.decoration_id === 'string'
						? body.decoration_id.trim()
						: null;
			const res = await equipOrUnequipDecoration({userId, decorationId, slot});
			if (!res.ok) return json({code: res.code, message: res.message}, res.status);
			return json({ok: true, equipped: res.equipped});
		}

		if (pathname === '/api/v1/sync/rewards/shop/apply' && method === 'POST') {
			const body = await readJson(request);
			const loadout: Partial<Record<DecorationSlot, string | null>> = {};
			for (const slot of ['frame', 'effect', 'name', 'background'] as const) {
				if (Object.prototype.hasOwnProperty.call(body, slot)) {
					const val = body[slot];
					loadout[slot] = val === null || val === '' ? null : typeof val === 'string' ? val.trim() : null;
				}
			}
			const res = await applyEquippedDecorations({userId, loadout});
			if (!res.ok) return json({code: res.code, message: res.message}, res.status);
			return json({ok: true, equipped: res.equipped});
		}

		return json({code: 'NOT_FOUND', message: 'Unknown SYNC Rewards endpoint.'}, 404);
	}

	// ===== 4. ADMIN REWARDS & SHOP CONTROLS (/api/v1/sync/admin/v2/rewards/*) =====
	if (!pathname.startsWith('/api/v1/sync/admin/v2/rewards')) return null;

	const session = await resolveSession(app, request);
	if (!session) return json({code: 'UNAUTHORIZED', message: 'Authentication required.'}, 401);

	const roleInfo = await resolveStaffRole({
		userId: session.user.id.toString(),
		username: session.user.username,
		acls: session.user.acls,
		tokenRaw: session.tokenRaw,
	});
	if (roleInfo.revoked) {
		return json({code: 'SESSION_REVOKED', message: 'This admin session has been revoked.'}, 401);
	}
	if (!roleInfo.role || !hasPermission(roleInfo.role as StaffRole, 'rewards:manage')) {
		return json({code: 'FORBIDDEN', message: 'Missing required permission: rewards:manage'}, 403);
	}

	const actor = {
		userId: session.user.id.toString(),
		username: session.user.username,
		role: roleInfo.role as StaffRole,
		ipHash: hashIpSafe(getClientIp(request)),
	};

	if (pathname === '/api/v1/sync/admin/v2/rewards/config') {
		if (method === 'GET') {
			return json({
				config: await getRewardsAdminConfig(),
				providers: getProviderConfigSummary(),
			});
		}
		if (method === 'PUT') {
			const body = await readJson(request);
			const updated = await updateRewardsAdminConfig({
				actorUserId: actor.userId,
				adsEnabled: typeof body.ads_enabled === 'boolean' ? body.ads_enabled : undefined,
				platformAdsEnabled:
					body.platform_ads_enabled && typeof body.platform_ads_enabled === 'object'
						? (body.platform_ads_enabled as Partial<Record<SyncPlatformId, boolean>>)
						: undefined,
				uraniumPerAd: body.uranium_per_ad !== undefined ? Number(body.uranium_per_ad) : undefined,
				dailyAdLimit: body.daily_ad_limit !== undefined ? Number(body.daily_ad_limit) : undefined,
			});
			await recordRewardsAuditEvent({
				actor,
				action: 'rewards_config_updated',
				targetType: 'system',
				targetId: 'rewards_config',
				reason: 'Updated rewarded ads settings',
				metadata: {
					ads_enabled: updated.adsEnabled,
					uranium_per_ad: updated.uraniumPerAd,
					daily_ad_limit: updated.dailyAdLimit,
				},
			});
			return json({ok: true, config: updated});
		}
	}

	if (pathname === '/api/v1/sync/admin/v2/rewards/decorations' && method === 'GET') {
		return json({decorations: await listDecorationsForAdmin()});
	}

	const decMatch = /^\/api\/v1\/sync\/admin\/v2\/rewards\/decorations\/([^/]+)$/.exec(pathname);
	if (decMatch && method === 'PUT') {
		const decorationId = decodeURIComponent(decMatch[1] ?? '');
		const body = await readJson(request);
		const res = await updateDecorationOverride({
			decorationId,
			priceUranium: body.price_uranium !== undefined ? Number(body.price_uranium) : undefined,
			available: typeof body.available === 'boolean' ? body.available : undefined,
			locked: typeof body.locked === 'boolean' ? body.locked : undefined,
			actorUserId: actor.userId,
		});
		if (!res.ok) return json({message: res.message}, res.status);
		await recordRewardsAuditEvent({
			actor,
			action: 'decoration_updated',
			targetType: 'system',
			targetId: decorationId,
			reason: 'Updated shop decoration settings',
			metadata: {
				price_uranium: res.override.priceUranium ?? null,
				available: res.override.available ?? null,
				locked: res.override.locked ?? null,
			},
		});
		return json({ok: true, override: res.override});
	}

	if (pathname === '/api/v1/sync/admin/v2/rewards/transactions' && method === 'GET') {
		const type = reqUrl.searchParams.get('type') ?? 'all';
		const userId = reqUrl.searchParams.get('user_id')?.trim() || undefined;
		const limit = Number.parseInt(reqUrl.searchParams.get('limit') ?? '100', 10) || 100;
		return json({transactions: await listRewardsAdminTransactions({type, userId, limit})});
	}

	if (pathname === '/api/v1/sync/admin/v2/rewards/suspicious' && method === 'GET') {
		const limit = Number.parseInt(reqUrl.searchParams.get('limit') ?? '100', 10) || 100;
		return json({events: await listSuspiciousRewardEvents(limit)});
	}

	if (pathname === '/api/v1/sync/admin/v2/rewards/wallets/adjust' && method === 'POST') {
		const body = await readJson(request);
		const targetUserId = typeof body.user_id === 'string' ? body.user_id.trim() : '';
		if (!isValidSnowflakeId(targetUserId)) {
			return json({code: 'INVALID_USER', message: 'Provide a valid target user ID.'}, 400);
		}
		const target = await getUserRepository().findUnique(createUserID(BigInt(targetUserId)));
		if (!target) return json({code: 'UNKNOWN_USER', message: 'Account not found.'}, 404);
		const rawType = String(body.type ?? 'admin_grant');
		const txType =
			rawType === 'admin_revoke' || rawType === 'refund' || rawType === 'promo_reward'
				? rawType
				: 'admin_grant';
		const res = await adjustUserUraniumByAdmin({
			targetUserId,
			amount: Number(body.amount ?? 0),
			type: txType,
			reason: typeof body.reason === 'string' ? body.reason : '',
			actorUserId: actor.userId,
			actorUsername: actor.username,
			idempotencyKey: typeof body.idempotency_key === 'string' ? body.idempotency_key : null,
		});
		if (!res.ok) return json({code: res.code, message: res.message}, res.status);
		await recordRewardsAuditEvent({
			actor,
			action: txType === 'admin_revoke' ? 'uranium_revoked' : 'uranium_granted',
			targetType: 'user',
			targetId: targetUserId,
			reason: res.transaction.description,
			metadata: {
				username: target.username,
				amount: res.transaction.amount,
				balance_after: res.wallet.balance,
				tx_type: txType,
			},
		});
		return json({ok: true, wallet: res.wallet, transaction: res.transaction}, 201);
	}

	return json({code: 'NOT_FOUND', message: 'Unknown SYNC rewards admin endpoint.'}, 404);
}
