// SPDX-License-Identifier: AGPL-3.0-or-later

import {buildPickerRows} from '@app/features/channel/components/pickers/shared/PickerRows';
import Sticker from '@app/features/emoji/state/EmojiSticker';
import StickerPicker from '@app/features/emoji/state/StickerPicker';
import type {GuildSticker} from '@app/features/expressions/models/GuildSticker';
import {
	SYNC_BUILTIN_STICKER_PACK_ID,
	SYNC_BUILTIN_STICKER_PACK_NAME,
} from '@app/features/expressions/utils/SyncStickerCatalog';
import {msg} from '@lingui/core/macro';
import {useLingui} from '@lingui/react/macro';
import {useMemo} from 'react';

const FAVORITED_DESCRIPTOR = msg({
	message: 'Favorited',
	comment: 'Short label in the use virtual rows hook. Keep it concise.',
});
const FREQUENTLY_USED_DESCRIPTOR = msg({
	message: 'Frequently used',
	comment: 'Short label in the use virtual rows hook. Keep it concise.',
});
export type VirtualRow =
	| {
			type: 'header';
			category: string;
			name: string;
			guildId?: string;
			index: number;
	  }
	| {
			type: 'sticker-row';
			stickers: Array<GuildSticker>;
			index: number;
			guildId?: string;
	  };
export const useVirtualRows = (
	searchTerm: string,
	renderedStickers: ReadonlyArray<GuildSticker>,
	favoriteStickers: ReadonlyArray<GuildSticker>,
	frequentlyUsedStickers: ReadonlyArray<GuildSticker>,
	stickersByGuildId: ReadonlyMap<string, ReadonlyArray<GuildSticker>>,
	stickersPerRow: number = 4,
) => {
	const {i18n} = useLingui();
	const collapsedCategories = StickerPicker.collapsedCategories;
	const builtinStickers = Sticker.getBuiltinStickers();
	return useMemo(
		() =>
			buildPickerRows({
				searchTerm,
				rendered: renderedStickers,
				favorites: favoriteStickers,
				frequent: frequentlyUsedStickers,
				byGuild: stickersByGuildId,
				extraSections:
					builtinStickers.length > 0
						? [
								{
									category: SYNC_BUILTIN_STICKER_PACK_ID,
									name: SYNC_BUILTIN_STICKER_PACK_NAME,
									items: builtinStickers,
								},
							]
						: [],
				perRow: stickersPerRow,
				isCollapsed: (category) => StickerPicker.isCategoryCollapsed(category),
				favoritesLabel: i18n._(FAVORITED_DESCRIPTOR),
				frequentLabel: i18n._(FREQUENTLY_USED_DESCRIPTOR),
				createRow: (stickers, index, guildId): Exclude<VirtualRow, {type: 'header'}> => ({
					type: 'sticker-row',
					stickers,
					index,
					guildId,
				}),
			}),
		[
			searchTerm,
			renderedStickers,
			favoriteStickers,
			frequentlyUsedStickers,
			stickersByGuildId,
			builtinStickers,
			stickersPerRow,
			collapsedCategories,
			i18n.locale,
		],
	);
};

export const getPickerRowItems = (row: VirtualRow) => (row.type === 'header' ? null : row.stickers);
