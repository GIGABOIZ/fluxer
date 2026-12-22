// SPDX-License-Identifier: AGPL-3.0-or-later

import type {GuildSticker} from '@app/features/expressions/models/GuildSticker';

export interface SyncBuiltinStickerMeta {
	id: string;
	slug: string;
	name: string;
	description: string;
	tags: ReadonlyArray<string>;
}

export const SYNC_BUILTIN_STICKER_PACK_ID = 'syncia-pack';
export const SYNC_BUILTIN_STICKER_PACK_NAME = 'Syncia Stickers';

export const SYNC_BUILTIN_STICKERS: ReadonlyArray<SyncBuiltinStickerMeta> = [
	{
		id: '910000000000000001',
		slug: 'syncia-wave',
		name: 'Syncia Wave',
		description: 'Syncia waving hi',
		tags: ['syncia', 'wave', 'hi', 'hello', 'hey'],
	},
	{
		id: '910000000000000002',
		slug: 'syncia-think',
		name: 'Syncia Think',
		description: 'Syncia wondering with a question mark',
		tags: ['syncia', 'think', 'hmm', 'question', 'confused'],
	},
	{
		id: '910000000000000003',
		slug: 'syncia-sleep',
		name: 'Syncia Sleep',
		description: 'Syncia taking a cozy nap',
		tags: ['syncia', 'sleep', 'nap', 'tired', 'zzz', 'gn'],
	},
	{
		id: '910000000000000004',
		slug: 'syncia-shock',
		name: 'Syncia Shock',
		description: 'Syncia totally shocked',
		tags: ['syncia', 'shock', 'wow', 'omg', 'surprised', 'huh'],
	},
	{
		id: '910000000000000005',
		slug: 'syncia-yay',
		name: 'Syncia Yay',
		description: 'Syncia celebrating with confetti',
		tags: ['syncia', 'yay', 'happy', 'party', 'celebrate', 'gg'],
	},
	{
		id: '910000000000000006',
		slug: 'syncia-sad',
		name: 'Syncia Sad',
		description: 'Syncia feeling heartbroken',
		tags: ['syncia', 'sad', 'cry', 'tears', 'heartbreak'],
	},
	{
		id: '910000000000000007',
		slug: 'syncia-texting',
		name: 'Syncia Texting',
		description: 'Syncia happily chatting on phone',
		tags: ['syncia', 'text', 'chat', 'typing', 'phone', 'dm'],
	},
	{
		id: '910000000000000008',
		slug: 'syncia-music',
		name: 'Syncia Music',
		description: 'Syncia vibing with headset',
		tags: ['syncia', 'music', 'vibe', 'headset', 'vc', 'call'],
	},
	{
		id: '910000000000000009',
		slug: 'syncia-popcorn',
		name: 'Syncia Popcorn',
		description: 'Syncia watching with popcorn',
		tags: ['syncia', 'popcorn', 'watch', 'stream', 'movie', 'tea'],
	},
	{
		id: '910000000000000010',
		slug: 'syncia-dnd',
		name: 'Syncia Chill',
		description: 'Syncia relaxing on do not disturb',
		tags: ['syncia', 'dnd', 'chill', 'mute', 'relax', 'afk'],
	},
	{
		id: '910000000000000011',
		slug: 'syncia-ping',
		name: 'Syncia Ping',
		description: 'Syncia startled by a notification',
		tags: ['syncia', 'ping', 'notif', 'alert', 'notification', 'jump'],
	},
	{
		id: '910000000000000012',
		slug: 'syncia-qr',
		name: 'Syncia QR',
		description: 'Syncia showing a QR code',
		tags: ['syncia', 'qr', 'share', 'scan', 'add', 'link'],
	},
];

const SYNC_BUILTIN_STICKER_URL_BY_ID = new Map<string, string>(
	SYNC_BUILTIN_STICKERS.map((entry) => [entry.id, `/static/stickers/${entry.slug}.png`]),
);

const SYNC_BUILTIN_STICKER_ID_SET = new Set<string>(SYNC_BUILTIN_STICKERS.map((entry) => entry.id));

export function getSyncBuiltinStickerUrl(id: string): string | null {
	return SYNC_BUILTIN_STICKER_URL_BY_ID.get(id) ?? null;
}

export function isSyncBuiltinStickerId(id: string): boolean {
	return SYNC_BUILTIN_STICKER_ID_SET.has(id);
}

export function isSyncBuiltinSticker(sticker: Pick<GuildSticker, 'id'>): boolean {
	return SYNC_BUILTIN_STICKER_ID_SET.has(sticker.id);
}
