// SPDX-License-Identifier: AGPL-3.0-or-later

import type {User} from '@app/features/user/models/User';

const SYNC_DECORATED_USERNAMES = new Set([
	'veronika007',
	'indresh maurya',
	'mentalist',
	'epstein',
	'gigaboiz',
	'gigaboiz2',
	'arush442010',
	'dustbornsoul',
]);

export function isSyncFounderUser(
	user: Pick<User, 'username' | 'globalName'> | null | undefined,
): boolean {
	if (!user) return false;
	const uname = (user.username ?? '').trim().toLowerCase();
	return uname === 'gigaboiz';
}

export function isSyncRgbDecoratedUser(
	user: Pick<User, 'isStaff' | 'username' | 'globalName'> | null | undefined,
): boolean {
	if (!user) return false;
	if (typeof user.isStaff === 'function' && user.isStaff()) return true;
	const uname = (user.username ?? '').trim().toLowerCase();
	const gname = (user.globalName ?? '').trim().toLowerCase();
	return SYNC_DECORATED_USERNAMES.has(uname) || SYNC_DECORATED_USERNAMES.has(gname);
}

export function getSyncProfileShareUrl(userId: string): string {
	const origin = typeof window !== 'undefined' && window.location?.origin ? window.location.origin : '';
	return `${origin}/users/${userId}`;
}
