// SPDX-License-Identifier: AGPL-3.0-or-later

import type {User} from '@app/features/user/models/User';
import {PublicUserFlags} from '@fluxer/constants/src/UserConstants';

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

type DecorationUser = Pick<User, 'isStaff' | 'username' | 'globalName' | 'flags'> | null | undefined;

function hasLegacyOrStaffDecoration(user: DecorationUser): boolean {
	if (!user) return false;
	if (typeof user.isStaff === 'function' && user.isStaff()) return true;
	const uname = (user.username ?? '').trim().toLowerCase();
	const gname = (user.globalName ?? '').trim().toLowerCase();
	return SYNC_DECORATED_USERNAMES.has(uname) || SYNC_DECORATED_USERNAMES.has(gname);
}

export function isSyncFounderUser(
	user: Pick<User, 'username' | 'globalName'> | null | undefined,
): boolean {
	if (!user) return false;
	const uname = (user.username ?? '').trim().toLowerCase();
	return uname === 'gigaboiz';
}

export function isSyncVerifiedUser(user: DecorationUser): boolean {
	if (!user) return false;
	if (hasLegacyOrStaffDecoration(user)) return true;
	return ((user.flags ?? 0) & PublicUserFlags.VERIFIED_BADGE) !== 0;
}

export function isSyncRgbNameplateUser(user: DecorationUser): boolean {
	if (!user) return false;
	if (hasLegacyOrStaffDecoration(user)) return true;
	return ((user.flags ?? 0) & PublicUserFlags.RGB_NAMEPLATE) !== 0;
}

export function isSyncRgbDecoratedUser(user: DecorationUser): boolean {
	return isSyncVerifiedUser(user) || isSyncRgbNameplateUser(user);
}

export function getSyncProfileShareUrl(userId: string): string {
	const origin = typeof window !== 'undefined' && window.location?.origin ? window.location.origin : '';
	return `${origin}/users/${userId}`;
}
