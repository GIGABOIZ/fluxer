// SPDX-License-Identifier: AGPL-3.0-or-later

import {isValidSnowflakeId} from '@app/api/auth/SyncAccountLikesService';
import {
	createDomainVerificationChallenge,
	deleteUserIntegration,
	getPublicIntegrationCatalog,
	handleIntegrationCallback,
	type IntegrationVisibility,
	listPublicUserIntegrations,
	listUserIntegrations,
	startIntegrationAuthorization,
	updateUserIntegrationVisibility,
	verifyDomainChallenge,
} from '@app/api/connection/SyncIntegrationsService';
import {createUserID} from '@app/api/BrandedTypes';
import {getUserRepository} from '@app/api/middleware/ServiceSingletons';
import type {User} from '@app/api/models/User';
import type {HonoApp, HonoEnv} from '@app/api/types/HonoEnv';

function jsonResponse(body: unknown, status = 200): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: {
			'Content-Type': 'application/json',
			'Cache-Control': 'no-store',
		},
	});
}

function resolveRequestOrigin(request: Request): string {
	const reqUrl = new URL(request.url);
	const rawHost =
		request.headers.get('x-forwarded-host')?.split(',')[0]?.trim() ||
		request.headers.get('host')?.trim() ||
		reqUrl.host;
	const rawProto =
		request.headers.get('x-forwarded-proto')?.split(',')[0]?.trim() ||
		reqUrl.protocol.replace(/:$/, '') ||
		'https';
	const proto = rawProto === 'http' || rawProto === 'https' ? rawProto : 'https';
	return `${proto}://${rawHost}`;
}

function buildInternalAuthHeaders(request: Request, authHeader: string): Record<string, string> {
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

async function resolveSessionUser(app: HonoApp<HonoEnv>, request: Request): Promise<User | null> {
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
					headers: buildInternalAuthHeaders(request, headerValue),
				}),
			);
			if (meRes.status !== 200) continue;
			const meJson = (await meRes.json()) as {id?: string};
			if (!meJson?.id || !isValidSnowflakeId(meJson.id)) continue;
			const userRepo = getUserRepository();
			const user = await userRepo.findUnique(createUserID(BigInt(meJson.id)));
			if (!user || user.isBot || user.isSystem || user.pendingDeletionAt !== null) continue;
			return user;
		} catch {
			// Try next candidate
		}
	}
	return null;
}

async function resolveRelationshipFlags(
	app: HonoApp<HonoEnv>,
	request: Request,
	viewerId: string | null,
	targetUserId: string,
): Promise<{isFriend: boolean; sharesMutualGuild: boolean}> {
	if (!viewerId || viewerId === targetUserId) {
		return {isFriend: false, sharesMutualGuild: false};
	}
	const rawAuth = request.headers.get('authorization')?.trim();
	if (!rawAuth) return {isFriend: false, sharesMutualGuild: false};
	const authToken = rawAuth.startsWith('Bearer ') ? rawAuth.slice('Bearer '.length).trim() : rawAuth;
	try {
		const res = await app.fetch(
			new Request(`http://internal/api/v1/users/${encodeURIComponent(targetUserId)}/profile`, {
				method: 'GET',
				headers: buildInternalAuthHeaders(request, authToken),
			}),
		);
		if (res.status !== 200) return {isFriend: false, sharesMutualGuild: false};
		const profile = (await res.json()) as {
			mutual_friends?: Array<unknown>;
			mutual_guilds?: Array<unknown>;
			user?: {id?: string};
		};
		const sharesMutualGuild = Array.isArray(profile.mutual_guilds) && profile.mutual_guilds.length > 0;
		const relRes = await app.fetch(
			new Request('http://internal/api/v1/users/@me/relationships', {
				method: 'GET',
				headers: buildInternalAuthHeaders(request, authToken),
			}),
		);
		let isFriend = false;
		if (relRes.ok) {
			const rels = (await relRes.json()) as Array<{id?: string; type?: number}>;
			isFriend = Array.isArray(rels) && rels.some((r) => String(r.id) === targetUserId && r.type === 1);
		}
		return {isFriend, sharesMutualGuild};
	} catch {
		return {isFriend: false, sharesMutualGuild: false};
	}
}

async function readJsonBody(request: Request): Promise<Record<string, unknown>> {
	try {
		const parsed = await request.json();
		if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
			return parsed as Record<string, unknown>;
		}
		return {};
	} catch {
		return {};
	}
}

function redirectResponse(location: string): Response {
	return new Response(null, {
		status: 302,
		headers: {
			Location: location,
			'Cache-Control': 'no-store',
		},
	});
}

export async function handleSyncIntegrationsRequest(
	request: Request,
	reqUrl: URL,
	app: HonoApp<HonoEnv>,
): Promise<Response | null> {
	const method = request.method.toUpperCase();
	const pathname = reqUrl.pathname;
	if (!pathname.startsWith('/api/v1/sync/integrations')) return null;

	const origin = resolveRequestOrigin(request);

	// GET /api/v1/sync/integrations/catalog
	if (pathname === '/api/v1/sync/integrations/catalog' && method === 'GET') {
		const catalog = getPublicIntegrationCatalog(origin);
		const caller = await resolveSessionUser(app, request);
		const connections = caller ? await listUserIntegrations(caller.id.toString()) : [];
		return jsonResponse({providers: catalog, connections}, 200);
	}

	// GET /api/v1/sync/integrations/me
	if (pathname === '/api/v1/sync/integrations/me' && method === 'GET') {
		const caller = await resolveSessionUser(app, request);
		if (!caller) return jsonResponse({code: 'UNAUTHORIZED', message: 'Sign in to view your connections.'}, 401);
		const connections = await listUserIntegrations(caller.id.toString());
		return jsonResponse({connections}, 200);
	}

	// GET /api/v1/sync/integrations/public/:userId
	const publicMatch = /^\/api\/v1\/sync\/integrations\/public\/([^/]+)$/.exec(pathname);
	if (publicMatch && method === 'GET') {
		const targetUserId = decodeURIComponent(publicMatch[1] ?? '');
		if (!isValidSnowflakeId(targetUserId)) {
			return jsonResponse({code: 'INVALID_USER_ID', message: 'Invalid user ID.'}, 400);
		}
		const caller = await resolveSessionUser(app, request);
		const viewerUserId = caller ? caller.id.toString() : null;
		const rel = await resolveRelationshipFlags(app, request, viewerUserId, targetUserId);
		const connections = await listPublicUserIntegrations(targetUserId, {
			viewerUserId,
			isFriend: rel.isFriend,
			sharesMutualGuild: rel.sharesMutualGuild,
		});
		return jsonResponse({user_id: targetUserId, connections}, 200);
	}

	// POST /api/v1/sync/integrations/start/:provider
	const startMatch = /^\/api\/v1\/sync\/integrations\/start\/([^/]+)$/.exec(pathname);
	if (startMatch && method === 'POST') {
		const caller = await resolveSessionUser(app, request);
		if (!caller) return jsonResponse({code: 'UNAUTHORIZED', message: 'Sign in to connect an account.'}, 401);
		const providerId = decodeURIComponent(startMatch[1] ?? '').toLowerCase();
		const res = await startIntegrationAuthorization({
			userId: caller.id.toString(),
			providerId,
			origin,
		});
		if (!res.ok) {
			return jsonResponse(
				{
					code: res.code,
					message: res.message,
					...(res.missing_env ? {missing_env: res.missing_env} : {}),
				},
				res.status,
			);
		}
		return jsonResponse(res, 200);
	}

	// GET /api/v1/sync/integrations/callback/:provider
	const callbackMatch = /^\/api\/v1\/sync\/integrations\/callback\/([^/]+)$/.exec(pathname);
	if (callbackMatch && method === 'GET') {
		const providerId = decodeURIComponent(callbackMatch[1] ?? '').toLowerCase();
		const result = await handleIntegrationCallback({
			providerId,
			searchParams: reqUrl.searchParams,
		});
		const returnUrl = new URL('/channels/@me', origin);
		returnUrl.searchParams.set('sync_settings', 'connections');
		if (result.ok) {
			returnUrl.searchParams.set('connected', result.connection.provider);
		} else {
			returnUrl.searchParams.set('connection_error', result.code);
			if (result.provider) returnUrl.searchParams.set('provider', result.provider);
		}
		return redirectResponse(returnUrl.toString());
	}

	// POST /api/v1/sync/integrations/domain/challenge
	if (pathname === '/api/v1/sync/integrations/domain/challenge' && method === 'POST') {
		const caller = await resolveSessionUser(app, request);
		if (!caller) return jsonResponse({code: 'UNAUTHORIZED', message: 'Sign in to verify a domain.'}, 401);
		const body = await readJsonBody(request);
		const domain = typeof body.domain === 'string' ? body.domain : '';
		const res = await createDomainVerificationChallenge({
			userId: caller.id.toString(),
			domain,
		});
		if (!res.ok) {
			return jsonResponse({code: res.code, message: res.message}, res.status);
		}
		return jsonResponse(res, 201);
	}

	// POST /api/v1/sync/integrations/domain/verify
	if (pathname === '/api/v1/sync/integrations/domain/verify' && method === 'POST') {
		const caller = await resolveSessionUser(app, request);
		if (!caller) return jsonResponse({code: 'UNAUTHORIZED', message: 'Sign in to verify a domain.'}, 401);
		const body = await readJsonBody(request);
		const challengeId = typeof body.challenge_id === 'string' ? body.challenge_id : '';
		const rawVis = typeof body.visibility === 'string' ? body.visibility : undefined;
		const visibility =
			rawVis === 'everyone' || rawVis === 'friends' || rawVis === 'mutual_guilds'
				? (rawVis as IntegrationVisibility)
				: undefined;
		const res = await verifyDomainChallenge({
			userId: caller.id.toString(),
			challengeId,
			visibility,
		});
		if (!res.ok) {
			return jsonResponse(
				{code: res.code, message: res.message, ...(res.reason ? {reason: res.reason} : {})},
				res.status,
			);
		}
		return jsonResponse(res, 201);
	}

	// PATCH / DELETE /api/v1/sync/integrations/:connectionId
	const itemMatch = /^\/api\/v1\/sync\/integrations\/([^/]+)$/.exec(pathname);
	if (itemMatch) {
		const connectionId = decodeURIComponent(itemMatch[1] ?? '');
		if (!connectionId || ['catalog', 'me', 'public', 'start', 'callback', 'domain'].includes(connectionId)) {
			return jsonResponse({code: 'NOT_FOUND', message: 'Unknown integrations endpoint.'}, 404);
		}
		const caller = await resolveSessionUser(app, request);
		if (!caller) return jsonResponse({code: 'UNAUTHORIZED', message: 'Unauthorized'}, 401);

		if (method === 'PATCH') {
			const body = await readJsonBody(request);
			const visibility = typeof body.visibility === 'string' ? (body.visibility as IntegrationVisibility) : 'everyone';
			const res = await updateUserIntegrationVisibility({
				userId: caller.id.toString(),
				connectionId,
				visibility,
			});
			if (!res.ok) return jsonResponse({code: res.code, message: res.message}, res.status);
			return jsonResponse(res, 200);
		}

		if (method === 'DELETE') {
			const res = await deleteUserIntegration({
				userId: caller.id.toString(),
				connectionId,
			});
			if (!res.ok) return jsonResponse({code: res.code, message: res.message}, res.status);
			return jsonResponse(res, 200);
		}
	}

	return jsonResponse({code: 'NOT_FOUND', message: 'Unknown integrations endpoint.'}, 404);
}
