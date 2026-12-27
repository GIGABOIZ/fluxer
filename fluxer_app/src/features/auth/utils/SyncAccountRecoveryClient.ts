// SPDX-License-Identifier: AGPL-3.0-or-later

import {
	fetchWithRequestCache,
	invalidateCachedPrefix,
} from '@app/features/platform/utils/SyncRequestCache';
import SessionManager from '@app/features/platform/state/AuthSession';

export type RecoveryProviderSlug = 'google' | 'microsoft' | 'github';

export interface FirebasePublicConfig {
	projectId: string;
	authDomain: string;
	apiKey: string;
}

export interface RecoveryConfigResponse {
	configured: boolean;
	providers: Array<RecoveryProviderSlug>;
	missing_config: Array<string>;
	firebase: FirebasePublicConfig | null;
}

export interface LinkedProviderSummary {
	provider: RecoveryProviderSlug;
	email_masked: string | null;
	email_verified?: boolean;
	linked_at: string;
}

export interface RecoveryStatusResponse {
	configured: boolean;
	missing_config: Array<string>;
	providers: Array<RecoveryProviderSlug>;
	linked_provider: LinkedProviderSummary | null;
	has_recovery_kit: boolean;
	reminder_eligible: boolean;
	reminder_dismissed: boolean;
}

export interface ReminderStateResponse {
	eligible: boolean;
	dismissed: boolean;
	has_linked_provider: boolean;
	rollout_cutoff_iso: string;
}

export interface AccountLikesSummary {
	user_id: string;
	count: number;
	liked_by_me: boolean;
}

function getAuthHeaders(includeAuth = true): Record<string, string> {
	const headers: Record<string, string> = {
		'Content-Type': 'application/json',
		Accept: 'application/json',
	};
	if (includeAuth) {
		const token = SessionManager.token;
		if (token) {
			// Fluxer API UserMiddleware expects raw session token (matching RestTransport.ts:605)
			headers.Authorization = token;
		}
	}
	return headers;
}

async function apiRequest<T>(
	path: string,
	options: RequestInit & {auth?: boolean; timeoutMs?: number} = {},
): Promise<{ok: true; status: number; data: T} | {ok: false; status: number; code: string; message: string; data?: T}> {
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
			data: body as T | undefined,
		};
	} catch (err) {
		const isAbort = err instanceof DOMException && err.name === 'AbortError';
		return {
			ok: false,
			status: 0,
			code: isAbort ? 'REQUEST_TIMEOUT' : 'NETWORK_ERROR',
			message: isAbort
				? 'Request timed out while contacting the server. Click Retry to try again.'
				: 'Network error while contacting the server. Please try again.',
		};
	} finally {
		window.clearTimeout(timer);
	}
}

export function getProviderDisplayName(provider: RecoveryProviderSlug): string {
	if (provider === 'google') return 'Google';
	if (provider === 'microsoft') return 'Microsoft';
	return 'GitHub';
}

const LIKES_CACHE_PREFIX = 'sync:likes:';
const LIKES_CACHE_TTL_MS = 45_000;

export async function fetchAccountLikes(userId: string): Promise<AccountLikesSummary | null> {
	return fetchWithRequestCache<AccountLikesSummary | null>(
		`${LIKES_CACHE_PREFIX}${userId}`,
		LIKES_CACHE_TTL_MS,
		async () => {
			const res = await apiRequest<AccountLikesSummary>(`/api/v1/sync/users/${encodeURIComponent(userId)}/likes`, {
				method: 'GET',
				auth: true,
			});
			return res.ok ? res.data : null;
		},
		(value) => value !== null,
	);
}

export async function submitPermanentAccountLike(userId: string) {
	const res = await apiRequest<AccountLikesSummary>(`/api/v1/sync/users/${encodeURIComponent(userId)}/likes`, {
		method: 'POST',
		auth: true,
	});
	if (res.ok) {
		invalidateCachedPrefix(`${LIKES_CACHE_PREFIX}${userId}`);
	}
	return res;
}

export async function fetchRecoveryConfig() {
	return apiRequest<RecoveryConfigResponse>('/api/v1/sync/recovery/config', {
		method: 'GET',
		auth: false,
	});
}

export async function fetchRecoveryStatus() {
	return apiRequest<RecoveryStatusResponse>('/api/v1/sync/recovery/status', {
		method: 'GET',
		auth: true,
	});
}

export async function fetchBindingReminderState() {
	return apiRequest<ReminderStateResponse>('/api/v1/sync/recovery/reminder', {
		method: 'GET',
		auth: true,
	});
}

export async function dismissBindingReminder() {
	return apiRequest<{dismissed: true}>('/api/v1/sync/recovery/reminder/dismiss', {
		method: 'POST',
		auth: true,
	});
}

export async function linkRecoveryProviderRequest(payload: {
	id_token: string;
	current_password: string;
	confirm_replace: boolean;
}) {
	return apiRequest<{
		ok: true;
		replaced: boolean;
		linked_provider: LinkedProviderSummary;
		email_notice_sent: boolean;
	}>('/api/v1/sync/recovery/link', {
		method: 'POST',
		auth: true,
		body: JSON.stringify(payload),
	});
}

export async function unlinkRecoveryProviderRequest(payload: {
	current_password: string;
	confirm_unlink: boolean;
	acknowledge_only_method: boolean;
}) {
	return apiRequest<{
		ok: true;
		unlinked_provider: RecoveryProviderSlug;
		email_notice_sent: boolean;
	}>('/api/v1/sync/recovery/unlink', {
		method: 'POST',
		auth: true,
		body: JSON.stringify(payload),
	});
}

export async function startForgotRecoveryRequest(login: string) {
	return apiRequest<{
		ok: true;
		transaction_id: string;
		expires_in: number;
		providers: Array<RecoveryProviderSlug>;
		message: string;
	}>('/api/v1/sync/recovery/forgot/start', {
		method: 'POST',
		auth: false,
		body: JSON.stringify({login}),
	});
}

export async function verifyForgotRecoveryRequest(payload: {transaction_id: string; id_token: string}) {
	return apiRequest<{
		ok: true;
		reset_token: string;
		expires_in: number;
		provider: RecoveryProviderSlug;
	}>('/api/v1/sync/recovery/forgot/verify', {
		method: 'POST',
		auth: false,
		body: JSON.stringify(payload),
	});
}

export async function completeForgotRecoveryRequest(payload: {
	transaction_id: string;
	reset_token: string;
	new_password: string;
}) {
	return apiRequest<{
		ok: true;
		user_id: string;
		username: string;
		recovery_key: string;
		created_at: string;
		sessions_revoked: number;
		email_notice_sent: boolean;
	}>('/api/v1/sync/recovery/forgot/complete', {
		method: 'POST',
		auth: false,
		body: JSON.stringify(payload),
	});
}

import {
	getProtectedIndexedDB,
	getProtectedLocalStorage,
	getProtectedSessionStorage,
} from '@app/features/platform/state/ProtectedWebStorage';

const FIREBASE_SDK_VERSION = '11.6.1';

function createMemoryStorage(): Storage {
	const map = new Map<string, string>();
	return {
		get length() {
			return map.size;
		},
		clear() {
			map.clear();
		},
		getItem(key: string) {
			return map.has(key) ? map.get(key)! : null;
		},
		key(index: number) {
			return Array.from(map.keys())[index] ?? null;
		},
		removeItem(key: string) {
			map.delete(key);
		},
		setItem(key: string, value: string) {
			map.set(key, String(value));
		},
	};
}

/**
 * ProtectedWebStorage deletes window.sessionStorage, localStorage, and indexedDB in production bundles.
 * Firebase Auth SDK (and browserPopupRedirectResolver) checks these storage APIs during signInWithPopup.
 * Temporarily expose the protected backends (or ephemeral memory fallbacks) only for the duration of
 * the popup, then restore the original window descriptors in finally.
 */
async function withWindowSessionStorage<T>(fn: () => Promise<T>): Promise<T> {
	if (typeof window === 'undefined') return fn();
	const w = window as unknown as Record<string, unknown>;
	const restores: Array<() => void> = [];

	const ensureProp = (prop: 'sessionStorage' | 'localStorage' | 'indexedDB', fallback: unknown) => {
		if (!fallback) return;
		let usable = false;
		try {
			usable = Boolean(w[prop]);
		} catch {
			usable = false;
		}
		if (usable) return;
		const prev = Object.getOwnPropertyDescriptor(window, prop);
		try {
			Object.defineProperty(window, prop, {
				value: fallback,
				configurable: true,
				writable: true,
			});
			restores.push(() => {
				try {
					if (prev) Object.defineProperty(window, prop, prev);
					else delete w[prop];
				} catch {
					// Ignore cleanup errors
				}
			});
		} catch {
			// Browser refused redefining property
		}
	};

	ensureProp('sessionStorage', getProtectedSessionStorage() ?? createMemoryStorage());
	ensureProp('localStorage', getProtectedLocalStorage() ?? createMemoryStorage());
	ensureProp('indexedDB', getProtectedIndexedDB());

	try {
		return await fn();
	} finally {
		for (const restore of restores) restore();
	}
}

/**
 * Authenticates the user with an official Firebase OAuth popup strictly for recovery binding/verification.
 * Uses a dedicated secondary Firebase app name so it never interferes with normal SYNC sessions.
 */
export async function authenticateWithFirebaseProvider(
	provider: RecoveryProviderSlug,
	firebaseConfig: FirebasePublicConfig,
): Promise<string> {
	// Wrap dynamic SDK import + initialization + popup inside withWindowSessionStorage
	// because ProtectedWebStorage removes window.sessionStorage in production bundles.
	try {
		return await withWindowSessionStorage(async () => {
			const appModule = (await import(
				/* webpackIgnore: true */
				`https://www.gstatic.com/firebasejs/${FIREBASE_SDK_VERSION}/firebase-app.js`
			)) as {
				initializeApp: (cfg: Record<string, string>, name?: string) => unknown;
				getApps: () => Array<{name: string}>;
			};
			const authModule = (await import(
				/* webpackIgnore: true */
				`https://www.gstatic.com/firebasejs/${FIREBASE_SDK_VERSION}/firebase-auth.js`
			)) as {
				getAuth: (app: unknown) => unknown;
				initializeAuth?: (app: unknown, deps: {persistence?: unknown; popupRedirectResolver?: unknown}) => unknown;
				browserPopupRedirectResolver?: unknown;
				inMemoryPersistence?: unknown;
				GoogleAuthProvider: new () => {setCustomParameters: (p: Record<string, string>) => void};
				GithubAuthProvider: new () => {setCustomParameters: (p: Record<string, string>) => void};
				OAuthProvider: new (id: string) => {setCustomParameters: (p: Record<string, string>) => void};
				signInWithPopup: (
					auth: unknown,
					prov: unknown,
					resolver?: unknown,
				) => Promise<{user: {getIdToken: (force?: boolean) => Promise<string>}}>;
				signOut: (auth: unknown) => Promise<void>;
			};

			const appName = 'sync-recovery-binding';
			const existing = appModule.getApps().find((a) => a.name === appName);
			const app =
				existing ??
				appModule.initializeApp(
					{
						apiKey: firebaseConfig.apiKey,
						authDomain: firebaseConfig.authDomain,
						projectId: firebaseConfig.projectId,
					},
					appName,
				);
			let auth: unknown;
			if (!existing && typeof authModule.initializeAuth === 'function') {
				try {
					auth = authModule.initializeAuth(app, {
						persistence: authModule.inMemoryPersistence,
						popupRedirectResolver: authModule.browserPopupRedirectResolver,
					});
				} catch {
					auth = authModule.getAuth(app);
				}
			} else {
				auth = authModule.getAuth(app);
			}
			let prov: unknown;
			if (provider === 'google') {
				const g = new authModule.GoogleAuthProvider();
				g.setCustomParameters({prompt: 'select_account'});
				prov = g;
			} else if (provider === 'microsoft') {
				const m = new authModule.OAuthProvider('microsoft.com');
				m.setCustomParameters({prompt: 'select_account'});
				prov = m;
			} else {
				const gh = new authModule.GithubAuthProvider();
				gh.setCustomParameters({allow_signup: 'false'});
				prov = gh;
			}

			const credential = await authModule.signInWithPopup(
				auth,
				prov,
				authModule.browserPopupRedirectResolver,
			);
			const idToken = await credential.user.getIdToken(true);
			// Sign out of the ephemeral recovery popup session immediately; SYNC keeps its own session.
			await authModule.signOut(auth).catch(() => undefined);
			return idToken;
		});
	} catch (err) {
		const code =
			err && typeof err === 'object' && 'code' in err ? String((err as {code?: unknown}).code ?? '') : '';
		const msg = err instanceof Error ? err.message : '';
		const label = getProviderDisplayName(provider);
		if (code === 'auth/missing-initial-state' || msg.toLowerCase().includes('missing initial state')) {
			throw new Error(
				`Your browser blocked session storage during ${label} sign-in. Allow popups & temporary site storage for this site (e.g. disable strict storage blocking/Shields for ${typeof window !== 'undefined' ? window.location.hostname : 'this site'}), then try again.`,
			);
		}
		if (code === 'auth/unauthorized-domain') {
			const host = typeof window !== 'undefined' ? window.location.hostname : 'this domain';
			throw new Error(
				`${host} is not yet authorized in Firebase Authentication (Authorized domains). Add "${host}" in Firebase Console → Authentication → Settings → Authorized domains.`,
			);
		}
		if (code === 'auth/operation-not-allowed') {
			throw new Error(
				`${label} sign-in is not enabled yet in Firebase Authentication. Enable ${label} under Firebase Console → Authentication → Sign-in method.`,
			);
		}
		if (code === 'auth/popup-blocked') {
			throw new Error(`Your browser blocked the ${label} sign-in popup. Allow popups for this site and try again.`);
		}
		if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
			throw new Error(`${label} sign-in was cancelled before completion.`);
		}
		if (code === 'auth/account-exists-with-different-credential') {
			throw new Error(
				`An account with that email already exists under a different provider in Firebase. Use your original provider or configure account linking.`,
			);
		}
		throw err;
	}
}
