export const API_BASE = (import.meta.env.VITE_SYNC_API_URL || 'https://app.synchat.cv').replace(/\/+$/, '');
const TOKEN_KEY = 'sync_admin_session_token';

export type StaffRole = 'owner' | 'admin' | 'moderator' | 'reviewer';

export interface AdminUserSummary {
  id: string;
  username: string;
  discriminator: string;
  global_name: string | null;
  avatar_url: string | null;
  banner_url: string | null;
  accent_color: number | null;
  is_bot: boolean;
  is_staff: boolean;
  is_partner: boolean;
  is_bug_hunter: boolean;
  has_verified_badge?: boolean;
  has_rgb_nameplate?: boolean;
  is_founder: boolean;
  is_premium: boolean;
  email_verified: boolean;
  is_suspended: boolean;
  temp_banned_until: string | null;
  is_restricted: boolean;
  badge_count: number;
  created_at: string;
  last_active_at: string | null;
}

export interface AdminSession {
  user: AdminUserSummary;
  role: StaffRole;
  permissions: string[];
}

export function resolveMediaUrl(path: string | null | undefined): string | null {
  if (!path) return null;
  if (path.startsWith('http://') || path.startsWith('https://')) return path;
  return `${API_BASE}${path.startsWith('/') ? '' : '/'}${path}`;
}

export function getStoredToken(): string | null {
  try {
    return window.sessionStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

export function setStoredToken(token: string | null): void {
  try {
    if (token) window.sessionStorage.setItem(TOKEN_KEY, token);
    else window.sessionStorage.removeItem(TOKEN_KEY);
  } catch {
    // Ignore storage errors
  }
}

export class ApiError extends Error {
  status: number;
  code?: string;
  constructor(message: string, status: number, code?: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export async function apiFetch<T>(
  path: string,
  options: RequestInit & { auth?: boolean } = {},
): Promise<T> {
  const { auth = true, headers: extraHeaders, ...init } = options;
  const headers: Record<string, string> = {
    Accept: 'application/json',
    ...(init.body ? { 'Content-Type': 'application/json' } : {}),
    ...((extraHeaders as Record<string, string>) || {}),
  };
  if (auth) {
    const token = getStoredToken();
    if (token) headers.Authorization = token;
  }
  const res = await fetch(`${API_BASE}${path}`, {
    ...init,
    headers,
    signal: init.signal ?? AbortSignal.timeout(15_000),
  });
  let body: unknown = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }
  if (!res.ok) {
    const err = body && typeof body === 'object' ? (body as Record<string, unknown>) : {};
    const msg =
      typeof err.message === 'string'
        ? err.message
        : `Request failed (${res.status})`;
    throw new ApiError(msg, res.status, typeof err.code === 'string' ? err.code : undefined);
  }
  return body as T;
}

export type StaffLoginResult =
  | { kind: 'ok'; session: AdminSession }
  | { kind: 'mfa_required'; ticket: string; totp: boolean; webauthn: boolean };

export async function loginStaff(login: string, password: string): Promise<StaffLoginResult> {
  const trimmed = login.trim();
  const payload = trimmed.includes('@') ? { email: trimmed, password } : { login: trimmed, password };
  const loginRes = await apiFetch<{
    token?: string;
    access_token?: string;
    session_token?: string;
    mfa?: boolean;
    ticket?: string;
    totp?: boolean;
    webauthn?: boolean;
  }>('/api/v1/auth/login', {
    method: 'POST',
    auth: false,
    body: JSON.stringify(payload),
  });
  if (loginRes.ticket && !loginRes.token && !loginRes.access_token && !loginRes.session_token) {
    return {
      kind: 'mfa_required',
      ticket: loginRes.ticket,
      totp: loginRes.totp !== false,
      webauthn: Boolean(loginRes.webauthn),
    };
  }
  const token = loginRes.token || loginRes.access_token || loginRes.session_token;
  if (!token) {
    const keys = Object.keys(loginRes || {}).join(', ') || 'empty';
    throw new ApiError(
      `Server did not return a session token (received: ${keys}). Complete 2FA or check account verification on app.synchat.cv.`,
      500,
    );
  }
  setStoredToken(token);
  try {
    return { kind: 'ok', session: await apiFetch<AdminSession>('/api/v1/sync/admin/v2/me') };
  } catch (err) {
    setStoredToken(null);
    throw err;
  }
}

export async function completeMfaLogin(ticket: string, code: string): Promise<AdminSession> {
  const cleanCode = code.replace(/\s+/g, '');
  const mfaRes = await apiFetch<{ token?: string; access_token?: string }>('/api/v1/auth/login/mfa/totp', {
    method: 'POST',
    auth: false,
    body: JSON.stringify({ ticket, code: cleanCode }),
  });
  const token = mfaRes.token || mfaRes.access_token;
  if (!token) {
    throw new ApiError('2FA succeeded but server did not return a session token.', 500);
  }
  setStoredToken(token);
  try {
    return await apiFetch<AdminSession>('/api/v1/sync/admin/v2/me');
  } catch (err) {
    setStoredToken(null);
    throw err;
  }
}

export async function logoutStaff(): Promise<void> {
  try {
    await apiFetch('/api/v1/sync/admin/v2/session/revoke', { method: 'POST' });
  } catch {
    // Best-effort server revocation
  }
  try {
    await apiFetch('/api/v1/auth/logout', { method: 'POST' });
  } catch {
    // Ignore
  }
  setStoredToken(null);
}

export function canPerm(session: AdminSession | null, perm: string): boolean {
  return Boolean(session?.permissions.includes(perm));
}

export function fmtDate(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString();
}
