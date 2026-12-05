// SPDX-License-Identifier: AGPL-3.0-or-later

import {type GuildID, type UserID} from '@app/api/BrandedTypes';
import {mapChannelToResponse} from '@app/api/channel/ChannelMappers';
import {ChannelDataRepository} from '@app/api/channel/repositories/ChannelDataRepository';
import {
	mapGuildEmojiToResponse,
	mapGuildRoleToResponse,
	mapGuildStickerToResponse,
	mapGuildToPartialResponse,
} from '@app/api/guild/GuildModel';
import {GuildRepository} from '@app/api/guild/repositories/GuildRepository';
import type {IGatewayService} from '@app/api/infrastructure/IGatewayService';
import {RequestCacheImpl} from '@app/api/middleware/RequestCacheMiddleware';
import {getUserCacheService} from '@app/api/middleware/ServiceSingletons';
import {serializeVoiceStateWire, type SyncRealtimeBus} from '@app/SyncRealtimeBus';

const guildRepository = new GuildRepository();

export interface BuiltGuildReadyPayload {
	id: string;
	properties: Record<string, unknown>;
	channels: Array<Record<string, unknown>>;
	emojis: Array<ReturnType<typeof mapGuildEmojiToResponse>>;
	stickers: Array<ReturnType<typeof mapGuildStickerToResponse>>;
	members: Array<Record<string, unknown>>;
	member_count: number;
	online_count: number;
	presences: Array<Record<string, unknown>>;
	voice_states: Array<Record<string, unknown>>;
	roles: Array<ReturnType<typeof mapGuildRoleToResponse>>;
	joined_at: string | null;
}

export async function buildGuildReadyPayload(params: {
	guildId: GuildID;
	userId: UserID;
	gatewayService: IGatewayService;
	bus: SyncRealtimeBus;
}): Promise<BuiltGuildReadyPayload | null> {
	const {guildId, userId, gatewayService, bus} = params;
	const guild = await guildRepository.findUnique(guildId);
	if (!guild) {
		return null;
	}

	const requestCache = new RequestCacheImpl();
	const channelRepo = new ChannelDataRepository(requestCache);
	const userCacheService = getUserCacheService();

	try {
		const [roles, emojis, stickers, allChannels, viewableIds, membersResult] = await Promise.all([
			guildRepository.listRoles(guildId),
			guildRepository.listEmojis(guildId),
			guildRepository.listStickers(guildId),
			channelRepo.listGuildChannels(guildId, 'enrolled'),
			gatewayService.getViewableChannels({guildId, userId}),
			gatewayService.listGuildMembers({guildId, limit: 1000, offset: 0}),
		]);

		const viewableSet = new Set(viewableIds.map((id) => id.toString()));
		const visibleChannels = allChannels.filter((ch) => viewableSet.has(ch.id.toString()));
		const mappedChannels = await Promise.all(
			visibleChannels.map((channel) =>
				mapChannelToResponse({
					channel,
					currentUserId: userId,
					userCacheService,
					requestCache,
				}),
			),
		);

		const selfUidStr = userId.toString();
		const selfMember = membersResult.members.find((m) => m.user.id === selfUidStr);
		const guildIdStr = guild.id.toString();

		const presences: Array<Record<string, unknown>> = [];
		for (const member of membersResult.members) {
			const presence = bus.getPresence(member.user.id);
			const isOnline = presence ? presence.status !== 'offline' : bus.hasLocalSubscriber(member.user.id);
			if (isOnline) {
				presences.push({
					guild_id: guildIdStr,
					user: member.user,
					status: presence?.status ?? 'online',
					afk: presence?.afk ?? false,
					custom_status: presence?.customStatus ?? null,
				});
			}
		}

		const permissions = await gatewayService.getUserPermissions({guildId, userId});
		const properties: Record<string, unknown> = {
			...mapGuildToPartialResponse(guild),
			vanity_url_code: guild.vanityUrlCode,
			owner_id: guild.ownerId.toString(),
			system_channel_id: guild.systemChannelId ? guild.systemChannelId.toString() : null,
			system_channel_flags: guild.systemChannelFlags,
			rules_channel_id: guild.rulesChannelId ? guild.rulesChannelId.toString() : null,
			afk_channel_id: guild.afkChannelId ? guild.afkChannelId.toString() : null,
			afk_timeout: guild.afkTimeout,
			verification_level: guild.verificationLevel,
			mfa_level: guild.mfaLevel,
			nsfw_level: guild.nsfwLevel,
			nsfw: guild.nsfw,
			content_warning_level: guild.contentWarningLevel,
			content_warning_text: guild.contentWarningText,
			explicit_content_filter: guild.explicitContentFilter,
			default_message_notifications: guild.defaultMessageNotifications,
			disabled_operations: guild.disabledOperations,
			message_history_cutoff: guild.messageHistoryCutoff ? guild.messageHistoryCutoff.toISOString() : null,
			permissions: permissions.toString(),
		};

		return {
			id: guildIdStr,
			properties,
			channels: mappedChannels as Array<Record<string, unknown>>,
			emojis: emojis.map(mapGuildEmojiToResponse),
			stickers: stickers.map(mapGuildStickerToResponse),
			members: membersResult.members as unknown as Array<Record<string, unknown>>,
			member_count: Math.max(membersResult.total, membersResult.members.length),
			online_count: presences.length,
			presences,
			voice_states: bus.getGuildVoiceStates(guildIdStr).map(serializeVoiceStateWire),
			roles: roles.map(mapGuildRoleToResponse),
			joined_at: selfMember?.joined_at ?? new Date().toISOString(),
		};
	} finally {
		requestCache.clear();
	}
}
