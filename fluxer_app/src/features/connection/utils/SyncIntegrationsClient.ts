// SPDX-License-Identifier: AGPL-3.0-or-later

import {
	fetchWithRequestCache,
	getCachedValue,
	invalidateCachedPrefix,
} from '@app/features/platform/utils/SyncRequestCache';
import SessionManager from '@app/features/platform/state/AuthSession';

export type IntegrationProviderId =
	| 'steam'
	| 'spotify'
	| 'twitch'
	| 'youtube'
	| 'github'
	| 'reddit'
	| 'roblox'
	| 'battlenet'
	| 'epicgames'
	| 'xbox'
	| 'riotgames'
	| 'psn'
	| 'domain';

export type IntegrationCategory = 'gaming' | 'music' | 'social' | 'development' | 'other';
export type IntegrationVisibility = 'everyone' | 'friends' | 'mutual_guilds';
export type IntegrationAvailability = 'available' | 'awaiting_credentials' | 'unsupported_no_public_api';

export interface IntegrationCatalogEntry {
	id: IntegrationProviderId;
	name: string;
	category: IntegrationCategory;
	description: string;
	auth_kind: 'openid2' | 'oauth2' | 'dns_domain' | 'none';
	availability: IntegrationAvailability;
	configured: boolean;
	missing_env: Array<string>;
	requires_approval: boolean;
	unsupported_reason: string | null;
	callback_url: string | null;
	docs_note: string;
}

export interface IntegrationConnectionItem {
	connection_id: string;
	provider: IntegrationProviderId;
	provider_name: string;
	category: IntegrationCategory;
	external_id: string;
	display_name: string;
	username: string | null;
	profile_url: string | null;
	avatar_url: string | null;
	verified: boolean;
	visibility: IntegrationVisibility;
	status: 'connected' | 'expired';
	connected_at: string;
	updated_at: string;
}

export interface DomainChallengeResponse {
	challenge_id: string;
	domain: string;
	token: string;
	dns_host: string;
	dns_value: string;
	well_known_url: string;
	expires_at: string;
}

type ApiResult<T> =
	| {ok: true; status: number; data: T}
	| {ok: false; status: number; code: string; message: string; missing_env?: Array<string>};

function getAuthHeaders(includeAuth = true): Record<string, string> {
	const headers: Record<string, string> = {
		'Content-Type': 'application/json',
		Accept: 'application/json',
	};
	if (includeAuth && SessionManager.token) {
		headers.Authorization = SessionManager.token;
	}
	return headers;
}

async function apiRequest<T>(
	path: string,
	options: RequestInit & {auth?: boolean; timeoutMs?: number} = {},
): Promise<ApiResult<T>> {
	const {auth = true, timeoutMs = 10_000, ...init} = options;
	const controller = new AbortController();
	const timer = window.setTimeout(() => controller.abort(), timeoutMs);
	try {
		const res = await fetch(path, {
			...init,
			signal: init.signal ?? controller.signal,
			headers: {
				...getAuthHeaders(auth),
				...((init.headers as Record<string, string> | undefined) ?? {}),
			},
		});
		let body: unknown = null;
		try {
			body = await res.json();
		} catch {
			body = null;
		}
		if (res.ok) {
			return {ok: true, status: res.status, data: body as T};
		}
		const errObj = body && typeof body === 'object' ? (body as Record<string, unknown>) : {};
		return {
			ok: false,
			status: res.status,
			code: typeof errObj.code === 'string' ? errObj.code : `HTTP_${res.status}`,
			message:
				typeof errObj.message === 'string'
					? errObj.message
					: `Request failed (${res.status}). Please try again.`,
			missing_env: Array.isArray(errObj.missing_env) ? (errObj.missing_env as Array<string>) : undefined,
		};
	} catch (err) {
		const isAbort = err instanceof DOMException && err.name === 'AbortError';
		return {
			ok: false,
			status: 0,
			code: isAbort ? 'REQUEST_TIMEOUT' : 'NETWORK_ERROR',
			message: isAbort
				? 'Request timed out. Please retry.'
				: 'Network error while contacting SYNC. Please try again.',
		};
	} finally {
		window.clearTimeout(timer);
	}
}

export function fetchIntegrationsCatalog() {
	return apiRequest<{providers: Array<IntegrationCatalogEntry>; connections: Array<IntegrationConnectionItem>}>(
		'/api/v1/sync/integrations/catalog',
		{method: 'GET', auth: true},
	);
}

export function fetchPublicIntegrations(userId: string) {
	return apiRequest<{user_id: string; connections: Array<IntegrationConnectionItem>}>(
		`/api/v1/sync/integrations/public/${encodeURIComponent(userId)}`,
		{method: 'GET', auth: true},
	);
}

export function startIntegrationConnect(provider: IntegrationProviderId) {
	return apiRequest<{ok: true; auth_url: string; expires_in: number; provider: IntegrationProviderId}>(
		`/api/v1/sync/integrations/start/${encodeURIComponent(provider)}`,
		{method: 'POST', auth: true},
	);
}

export function createDomainChallenge(domain: string) {
	return apiRequest<DomainChallengeResponse>('/api/v1/sync/integrations/domain/challenge', {
		method: 'POST',
		auth: true,
		body: JSON.stringify({domain}),
	});
}

export function verifyDomainChallengeRequest(challengeId: string, visibility: IntegrationVisibility = 'everyone') {
	return apiRequest<{ok: true; connection: IntegrationConnectionItem; method: 'dns_txt' | 'well_known'; detail: string}>(
		'/api/v1/sync/integrations/domain/verify',
		{
			method: 'POST',
			auth: true,
			body: JSON.stringify({challenge_id: challengeId, visibility}),
			timeoutMs: 15_000,
		},
	);
}

export function updateIntegrationVisibility(connectionId: string, visibility: IntegrationVisibility) {
	return apiRequest<{ok: true; connection: IntegrationConnectionItem}>(
		`/api/v1/sync/integrations/${encodeURIComponent(connectionId)}`,
		{
			method: 'PATCH',
			auth: true,
			body: JSON.stringify({visibility}),
		},
	);
}

export function disconnectIntegration(connectionId: string) {
	return apiRequest<{ok: true}>(`/api/v1/sync/integrations/${encodeURIComponent(connectionId)}`, {
		method: 'DELETE',
		auth: true,
	});
}

const PUBLIC_INTEGRATIONS_CACHE_PREFIX = 'sync:integrations:public:';
const CACHE_TTL_MS = 60_000;

export function getCachedPublicIntegrations(userId: string): Array<IntegrationConnectionItem> | null {
	return getCachedValue<Array<IntegrationConnectionItem>>(`${PUBLIC_INTEGRATIONS_CACHE_PREFIX}${userId}`);
}

export function invalidatePublicIntegrationsCache(userId?: string): void {
	if (userId) {
		invalidateCachedPrefix(`${PUBLIC_INTEGRATIONS_CACHE_PREFIX}${userId}`);
	} else {
		invalidateCachedPrefix(PUBLIC_INTEGRATIONS_CACHE_PREFIX);
	}
}

export async function fetchPublicIntegrationsCached(userId: string): Promise<Array<IntegrationConnectionItem>> {
	return fetchWithRequestCache<Array<IntegrationConnectionItem>>(
		`${PUBLIC_INTEGRATIONS_CACHE_PREFIX}${userId}`,
		CACHE_TTL_MS,
		async () => {
			const res = await fetchPublicIntegrations(userId);
			return res.ok ? res.data.connections : [];
		},
	);
}
