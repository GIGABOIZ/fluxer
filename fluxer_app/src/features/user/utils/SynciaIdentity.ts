// SPDX-License-Identifier: AGPL-3.0-or-later

import synciaAvatarUrl from '@app/media/images/syncia-favicon.jpg';
import {FLUXERBOT_ID} from '@fluxer/constants/src/AppConstants';

export const SYNCIA_USER_ID = FLUXERBOT_ID;
export const SYNCIA_DISPLAY_NAME = 'Syncia';
export const SYNCIA_USERNAME = 'syncia';
export const SYNCIA_DISCRIMINATOR = '0000';
export const SYNCIA_MEMBER_SINCE_DATE = new Date(Date.UTC(2027, 0, 1));
export const SYNCIA_BIO =
	'Official SYNC system assistant responsible for system notifications, account updates, service alerts and automated messages. 💜';
export const SYNCIA_AVATAR_URL: string = synciaAvatarUrl;

export function isSynciaUserId(userId: string | null | undefined): boolean {
	return userId === FLUXERBOT_ID;
}
