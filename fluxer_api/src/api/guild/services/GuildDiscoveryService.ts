// SPDX-License-Identifier: AGPL-3.0-or-later

import {type ChannelID, type GuildID, guildIdToRoleId, type UserID} from '@app/api/BrandedTypes';
import {Config} from '@app/api/Config';
import type {ChannelDataRepository} from '@app/api/channel/repositories/ChannelDataRepository';
import type {GuildDiscoveryRow} from '@app/api/database/types/GuildDiscoveryTypes';
import {type ThreadViewer, viewerActive} from '@app/api/experiment/ChannelThreadsGate';
import {mapGuildToGuildResponse} from '@app/api/guild/GuildModel';
import type {GuildDiscoveryRepository} from '@app/api/guild/repositories/GuildDiscoveryRepository';
import type {GuildRepository} from '@app/api/guild/repositories/GuildRepository';
import {channelToVisitorInput} from '@app/api/guild/visits/GuildVisitorAccess';
import {bumpGuildVisitorViewGeneration} from '@app/api/guild/visits/GuildVisitorViewGeneration';
import {contentModerationService} from '@app/api/infrastructure/ContentModerationService';
import type {IGatewayService} from '@app/api/infrastructure/IGatewayService';
import {Logger} from '@app/api/Logger';
import type {IGuildSearchService} from '@app/api/search/IGuildSearchService';
import {
	DISCOVERY_DEFAULT_LANGUAGE,
	DISCOVERY_MAX_TAGS,
	DiscoveryApplicationStatus,
	type DiscoveryCategory,
	isValidDiscoveryLanguage,
	isValidDiscoveryTag,
	normalizeDiscoveryTag,
} from '@fluxer/constants/src/DiscoveryConstants';
import {GuildFeatures, getEffectiveGuildVerificationLevel} from '@fluxer/constants/src/GuildConstants';
import {
	computeGuildVisitorChannelPermissions,
	GUILD_VISITOR_PERMISSIONS_MASK,
} from '@fluxer/constants/src/GuildVisitConstants';
import {THREAD_CHANNEL_TYPES, THREAD_ONLY_CHANNEL_TYPES} from '@fluxer/constants/src/ThreadConstants';
import {FeatureTemporarilyDisabledError} from '@fluxer/errors/src/domains/core/FeatureTemporarilyDisabledError';
import {DiscoveryAlreadyAppliedError} from '@fluxer/errors/src/domains/discovery/DiscoveryAlreadyAppliedError';
import {DiscoveryApplicationAlreadyReviewedError} from '@fluxer/errors/src/domains/discovery/DiscoveryApplicationAlreadyReviewedError';
import {DiscoveryApplicationNotFoundError} from '@fluxer/errors/src/domains/discovery/DiscoveryApplicationNotFoundError';
import {DiscoveryInsufficientMembersError} from '@fluxer/errors/src/domains/discovery/DiscoveryInsufficientMembersError';
import {DiscoveryNotDiscoverableError} from '@fluxer/errors/src/domains/discovery/DiscoveryNotDiscoverableError';
import type {GuildSearchFilters} from '@fluxer/schema/src/contracts/search/SearchDocumentTypes.jsx';
import type {DiscoveryApplicationPatchRequest} from '@fluxer/schema/src/domains/guild/GuildDiscoverySchemas';

function sanitizeTags(tags: ReadonlyArray<string> | null | undefined): Array<string> {
	if (!tags || tags.length === 0) return [];
	const seen = new Set<string>();
	const result: Array<string> = [];
	for (const tag of tags) {
		if (!isValidDiscoveryTag(tag)) continue;
		const normalized = normalizeDiscoveryTag(tag);
		if (seen.has(normalized)) continue;
		seen.add(normalized);
		result.push(normalized);
		if (result.length >= DISCOVERY_MAX_TAGS) break;
	}
	return result;
}

function resolveLanguage(language: string | null | undefined, fallback: string | null = null): string {
	if (language && isValidDiscoveryLanguage(language)) return language;
	if (fallback && isValidDiscoveryLanguage(fallback)) return fallback;
	return DISCOVERY_DEFAULT_LANGUAGE;
}

interface DiscoveryCategoryCount {
	category_type: number;
	count: number;
}

interface DiscoveryGuildResult {
	id: string;
	name: string;
	icon: string | null;
	banner: string | null;
	description: string | null;
	category_type: number;
	primary_language: string | null;
	custom_tags: Array<string>;
	member_count: number;
	online_count: number;
	features: Array<string>;
	badge_ids: Array<string>;
	verification_level: number;
}

interface DiscoveryChannelPreview {
	guild: {id: string; name: string; icon: string | null};
	channel: {id: string; name: string | null; type: number};
}

const DISCOVERY_CATEGORY_FACET = 'discoveryCategory';

export function hasDiscoveryAutoApproval(features: ReadonlySet<string>): boolean {
	return features.has(GuildFeatures.VERIFIED) || features.has(GuildFeatures.PARTNERED);
}

function toDiscoveryCategoryCounts(
	counts: Readonly<Record<string, number>> | undefined,
): Array<DiscoveryCategoryCount> {
	if (!counts) {
		return [];
	}
	const entries: Array<DiscoveryCategoryCount> = [];
	for (const [key, count] of Object.entries(counts)) {
		const categoryType = Number.parseInt(key, 10);
		if (!Number.isInteger(categoryType) || count <= 0) {
			continue;
		}
		entries.push({category_type: categoryType, count});
	}
	return entries.sort((left, right) => left.category_type - right.category_type);
}

export class GuildDiscoveryService {
	constructor(
		private readonly discoveryRepository: GuildDiscoveryRepository,
		private readonly guildRepository: GuildRepository,
		private readonly gatewayService: IGatewayService,
		private readonly guildSearchService: IGuildSearchService | null,
		private readonly channelDataRepository: ChannelDataRepository,
	) {}

	async apply(params: {
		guildId: GuildID;
		userId: UserID;
		description: string;
		categoryId: number;
		primaryLanguage?: string;
		customTags?: ReadonlyArray<string>;
	}): Promise<GuildDiscoveryRow> {
		const {guildId, description, categoryId} = params;
		const primaryLanguage = resolveLanguage(params.primaryLanguage);
		const customTags = sanitizeTags(params.customTags);
		contentModerationService.scanText(description, {
			userId: params.userId,
			guildId,
			channelId: null,
			messageId: null,
			surface: 'profile_field',
		});
		const guild = await this.guildRepository.findUnique(guildId);
		if (!guild) {
			throw new DiscoveryApplicationNotFoundError();
		}
		const {eligible} = await this.getEligibility(guildId);
		if (!eligible) {
			throw new DiscoveryInsufficientMembersError();
		}
		const shouldAutoApprove = hasDiscoveryAutoApproval(guild.features);
		const existing = await this.discoveryRepository.findByGuildId(guildId);
		if (
			existing?.status === DiscoveryApplicationStatus.APPROVED ||
			(existing?.status === DiscoveryApplicationStatus.PENDING && !shouldAutoApprove)
		) {
			throw new DiscoveryAlreadyAppliedError();
		}
		const now = new Date();
		const row: GuildDiscoveryRow = {
			guild_id: guildId,
			status: shouldAutoApprove ? DiscoveryApplicationStatus.APPROVED : DiscoveryApplicationStatus.PENDING,
			category_type: categoryId as DiscoveryCategory,
			description,
			primary_language: primaryLanguage,
			custom_tags: customTags,
			applied_at: now,
			reviewed_at: shouldAutoApprove ? now : null,
			reviewed_by: null,
			review_reason: null,
			removed_at: null,
			removed_by: null,
			removal_reason: null,
		};
		if (existing) {
			await this.discoveryRepository.updateStatus(guildId, existing.status, existing.applied_at, row);
		} else {
			await this.discoveryRepository.upsert(row);
		}
		if (shouldAutoApprove) {
			await this.setDiscoverableFeature(guildId, true);
			if (this.guildSearchService) {
				const updatedGuild = await this.guildRepository.findUnique(guildId);
				if (updatedGuild) {
					await this.guildSearchService.updateGuild(updatedGuild, {
						description: row.description,
						categoryId: row.category_type,
						primaryLanguage: row.primary_language,
						tags: row.custom_tags,
					});
				}
			}
		}
		return row;
	}

	async editApplication(params: {
		guildId: GuildID;
		userId: UserID;
		data: DiscoveryApplicationPatchRequest;
	}): Promise<GuildDiscoveryRow> {
		const {guildId, data} = params;
		contentModerationService.scanText(data.description ?? null, {
			userId: params.userId,
			guildId,
			channelId: null,
			messageId: null,
			surface: 'profile_field',
		});
		const existing = await this.discoveryRepository.findByGuildId(guildId);
		if (!existing) {
			throw new DiscoveryApplicationNotFoundError();
		}
		if (
			existing.status !== DiscoveryApplicationStatus.PENDING &&
			existing.status !== DiscoveryApplicationStatus.APPROVED
		) {
			throw new DiscoveryApplicationAlreadyReviewedError();
		}
		const updatedRow: GuildDiscoveryRow = {
			...existing,
			description: data.description ?? existing.description,
			category_type:
				data.category_type !== undefined ? (data.category_type as DiscoveryCategory) : existing.category_type,
			primary_language:
				data.primary_language !== undefined
					? resolveLanguage(data.primary_language, existing.primary_language ?? null)
					: existing.primary_language,
			custom_tags: data.custom_tags !== undefined ? sanitizeTags(data.custom_tags) : existing.custom_tags,
		};
		await this.discoveryRepository.updateStatus(guildId, existing.status, existing.applied_at, updatedRow);
		if (existing.status === DiscoveryApplicationStatus.APPROVED && this.guildSearchService) {
			const guild = await this.guildRepository.findUnique(guildId);
			if (guild) {
				await this.guildSearchService.updateGuild(guild, {
					description: updatedRow.description,
					categoryId: updatedRow.category_type,
					primaryLanguage: updatedRow.primary_language,
					tags: updatedRow.custom_tags,
				});
			}
		}
		return updatedRow;
	}

	async withdraw(params: {guildId: GuildID; userId: UserID}): Promise<void> {
		const {guildId} = params;
		const existing = await this.discoveryRepository.findByGuildId(guildId);
		if (!existing) {
			throw new DiscoveryApplicationNotFoundError();
		}
		await this.discoveryRepository.deleteByGuildId(guildId, existing.status, existing.applied_at);
		if (existing.status === DiscoveryApplicationStatus.APPROVED) {
			await this.setDiscoverableFeature(guildId, false);
			if (this.guildSearchService) {
				await this.guildSearchService.deleteGuild(guildId);
			}
		}
	}

	async getStatus(guildId: GuildID): Promise<GuildDiscoveryRow | null> {
		return this.discoveryRepository.findByGuildId(guildId);
	}

	async getEligibility(guildId: GuildID): Promise<{
		eligible: boolean;
		min_member_count: number;
	}> {
		const minMemberCount = Config.discovery.minMemberCount;
		const guild = await this.guildRepository.findUnique(guildId);
		const memberCount = guild?.memberCount ?? 0;
		return {eligible: memberCount >= minMemberCount, min_member_count: minMemberCount};
	}

	async approve(params: {guildId: GuildID; adminUserId: UserID; reason?: string}): Promise<GuildDiscoveryRow> {
		const {guildId, adminUserId, reason} = params;
		const existing = await this.discoveryRepository.findByGuildId(guildId);
		if (!existing) {
			throw new DiscoveryApplicationNotFoundError();
		}
		if (existing.status !== DiscoveryApplicationStatus.PENDING) {
			throw new DiscoveryApplicationAlreadyReviewedError();
		}
		const now = new Date();
		const updatedRow: GuildDiscoveryRow = {
			...existing,
			status: DiscoveryApplicationStatus.APPROVED,
			reviewed_at: now,
			reviewed_by: adminUserId,
			review_reason: reason ?? null,
		};
		await this.discoveryRepository.updateStatus(guildId, existing.status, existing.applied_at, updatedRow);
		await this.setDiscoverableFeature(guildId, true);
		if (this.guildSearchService) {
			const guild = await this.guildRepository.findUnique(guildId);
			if (guild) {
				await this.guildSearchService.updateGuild(guild, {
					description: updatedRow.description,
					categoryId: updatedRow.category_type,
					primaryLanguage: updatedRow.primary_language,
					tags: updatedRow.custom_tags,
				});
			}
		}
		return updatedRow;
	}

	async reject(params: {guildId: GuildID; adminUserId: UserID; reason: string}): Promise<GuildDiscoveryRow> {
		const {guildId, adminUserId, reason} = params;
		const existing = await this.discoveryRepository.findByGuildId(guildId);
		if (!existing) {
			throw new DiscoveryApplicationNotFoundError();
		}
		if (existing.status !== DiscoveryApplicationStatus.PENDING) {
			throw new DiscoveryApplicationAlreadyReviewedError();
		}
		const now = new Date();
		const updatedRow: GuildDiscoveryRow = {
			...existing,
			status: DiscoveryApplicationStatus.REJECTED,
			reviewed_at: now,
			reviewed_by: adminUserId,
			review_reason: reason,
		};
		await this.discoveryRepository.updateStatus(guildId, existing.status, existing.applied_at, updatedRow);
		return updatedRow;
	}

	async remove(params: {guildId: GuildID; adminUserId: UserID; reason: string}): Promise<GuildDiscoveryRow> {
		const {guildId, adminUserId, reason} = params;
		const existing = await this.discoveryRepository.findByGuildId(guildId);
		if (!existing) {
			throw new DiscoveryApplicationNotFoundError();
		}
		if (existing.status !== DiscoveryApplicationStatus.APPROVED) {
			throw new DiscoveryNotDiscoverableError();
		}
		const now = new Date();
		const updatedRow: GuildDiscoveryRow = {
			...existing,
			status: DiscoveryApplicationStatus.REMOVED,
			removed_at: now,
			removed_by: adminUserId,
			removal_reason: reason,
		};
		await this.discoveryRepository.updateStatus(guildId, existing.status, existing.applied_at, updatedRow);
		await this.setDiscoverableFeature(guildId, false);
		if (this.guildSearchService) {
			await this.guildSearchService.deleteGuild(guildId);
		}
		return updatedRow;
	}

	async listByStatus(params: {status: string}): Promise<Array<GuildDiscoveryRow>> {
		return this.discoveryRepository.listFullByStatus(params.status);
	}

	async getChannelPreview(
		guildId: GuildID,
		channelId: ChannelID,
		viewer: ThreadViewer,
	): Promise<DiscoveryChannelPreview> {
		const [status, guild, channel, everyoneRole] = await Promise.all([
			this.discoveryRepository.findByGuildId(guildId),
			this.guildRepository.findUnique(guildId),
			this.channelDataRepository.findUnique(channelId),
			this.guildRepository.getRole(guildIdToRoleId(guildId), guildId),
		]);
		if (
			status?.status !== DiscoveryApplicationStatus.APPROVED ||
			!guild ||
			guild.nsfw ||
			guild.features.has(GuildFeatures.INVITES_DISABLED) ||
			!channel ||
			channel.guildId !== guildId ||
			!everyoneRole ||
			THREAD_CHANNEL_TYPES.has(channel.type) ||
			(THREAD_ONLY_CHANNEL_TYPES.has(channel.type) && !viewerActive(viewer, guildId))
		) {
			throw new DiscoveryNotDiscoverableError();
		}
		const permissions = computeGuildVisitorChannelPermissions({
			guildId: guildId.toString(),
			everyonePermissions: everyoneRole.permissions,
			guildNsfw: guild.nsfw,
			channel: channelToVisitorInput(channel),
			adultContentAllowed: false,
		});
		if ((permissions & GUILD_VISITOR_PERMISSIONS_MASK) !== GUILD_VISITOR_PERMISSIONS_MASK) {
			throw new DiscoveryNotDiscoverableError();
		}
		return {
			guild: {id: guild.id.toString(), name: guild.name, icon: guild.iconHash},
			channel: {id: channel.id.toString(), name: channel.name, type: channel.type},
		};
	}

	async searchDiscoverable(params: {
		query?: string;
		categoryId?: number;
		primaryLanguage?: string;
		tag?: string;
		sortBy?: string;
		limit: number;
		offset: number;
	}): Promise<{
		guilds: Array<DiscoveryGuildResult>;
		total: number;
		category_counts: Array<DiscoveryCategoryCount>;
	}> {
		if (!this.guildSearchService) {
			return this.searchDiscoverableFromDatabase(params);
		}
		const language =
			params.primaryLanguage && isValidDiscoveryLanguage(params.primaryLanguage) ? params.primaryLanguage : undefined;
		const tag = params.tag && params.tag.trim().length > 0 ? normalizeDiscoveryTag(params.tag) : undefined;
		const sortBy = params.sortBy === 'relevance' ? 'relevance' : 'memberCount';
		const filters: GuildSearchFilters = {
			isDiscoverable: true,
			discoveryCategory: params.categoryId,
			discoveryPrimaryLanguage: language,
			discoveryTag: tag,
			sortBy,
			sortOrder: 'desc',
		};
		const categoryFacetFilters: GuildSearchFilters = {...filters, discoveryCategory: undefined};
		const [results, categoryFacets] = await Promise.all([
			this.guildSearchService.searchGuilds(params.query ?? '', filters, {
				limit: params.limit,
				offset: params.offset,
			}),
			this.guildSearchService.searchGuilds(params.query ?? '', categoryFacetFilters, {
				limit: 0,
				facets: [DISCOVERY_CATEGORY_FACET],
			}),
		]);
		const categoryCounts = toDiscoveryCategoryCounts(categoryFacets.facetCounts?.[DISCOVERY_CATEGORY_FACET]);
		const guilds: Array<DiscoveryGuildResult> = results.hits.map((hit) => ({
			id: hit.id,
			name: hit.name,
			icon: hit.iconHash,
			banner: hit.bannerHash,
			description: hit.discoveryDescription,
			category_type: hit.discoveryCategory ?? 0,
			primary_language: hit.discoveryPrimaryLanguage ?? null,
			custom_tags: hit.discoveryTags ?? [],
			member_count: hit.memberCount,
			online_count: 0,
			features: hit.features,
			badge_ids: hit.badgeIds ?? [],
			verification_level: getEffectiveGuildVerificationLevel(hit.verificationLevel, hit.isDiscoverable),
		}));
		const total = results.total;
		if (guilds.length > 0) {
			try {
				const guildIds = guilds.map((g) => BigInt(g.id) as GuildID);
				const freshCounts = await this.gatewayService.getDiscoveryGuildCounts(guildIds);
				for (const guild of guilds) {
					const counts = freshCounts.get(BigInt(guild.id) as GuildID);
					if (counts) {
						if (counts.memberCount > 0) {
							guild.member_count = counts.memberCount;
						}
						guild.online_count = counts.onlineCount;
					}
				}
			} catch (error) {
				Logger.warn(
					{error: error instanceof Error ? error.message : String(error)},
					'[discovery] Failed to fetch fresh guild counts from gateway, using stale values',
				);
			}
		}
		return {guilds, total, category_counts: categoryCounts};
	}

	private async searchDiscoverableFromDatabase(params: {
		query?: string;
		categoryId?: number;
		primaryLanguage?: string;
		tag?: string;
		sortBy?: string;
		limit: number;
		offset: number;
	}): Promise<{
		guilds: Array<DiscoveryGuildResult>;
		total: number;
		category_counts: Array<DiscoveryCategoryCount>;
	}> {
		const language =
			params.primaryLanguage && isValidDiscoveryLanguage(params.primaryLanguage) ? params.primaryLanguage : undefined;
		const tag = params.tag && params.tag.trim().length > 0 ? normalizeDiscoveryTag(params.tag) : undefined;
		const rawQuery = (params.query ?? '').trim().toLowerCase();
		const rows = await this.discoveryRepository.listFullByStatus(DiscoveryApplicationStatus.APPROVED);
		if (rows.length === 0) {
			return {guilds: [], total: 0, category_counts: []};
		}
		const guildEntries = await Promise.all(
			rows.map(async (row) => ({row, guild: await this.guildRepository.findUnique(row.guild_id)})),
		);
		const matchingAll = guildEntries.filter(({row, guild}) => {
			if (!guild) return false;
			if (!guild.features.has(GuildFeatures.DISCOVERABLE)) return false;
			if (guild.nsfw) return false;
			if (language && (row.primary_language ?? '') !== language) return false;
			if (tag) {
				const normalizedTags = (row.custom_tags ?? []).map((t) => normalizeDiscoveryTag(t));
				if (!normalizedTags.includes(tag)) return false;
			}
			if (rawQuery.length > 0) {
				const hayName = (guild.name ?? '').toLowerCase();
				const hayDesc = (row.description ?? guild.description ?? '').toLowerCase();
				const hayTags = (row.custom_tags ?? []).join(' ').toLowerCase();
				if (!hayName.includes(rawQuery) && !hayDesc.includes(rawQuery) && !hayTags.includes(rawQuery)) {
					return false;
				}
			}
			return true;
		});
		const categoryCountMap: Record<string, number> = {};
		for (const {row} of matchingAll) {
			const key = String(row.category_type ?? 0);
			categoryCountMap[key] = (categoryCountMap[key] ?? 0) + 1;
		}
		const categoryCounts = toDiscoveryCategoryCounts(categoryCountMap);
		const filtered =
			params.categoryId !== undefined
				? matchingAll.filter(({row}) => (row.category_type ?? 0) === params.categoryId)
				: matchingAll;
		const scoreMatch = (name: string, desc: string): number => {
			if (rawQuery.length === 0) return 0;
			const lowerName = name.toLowerCase();
			if (lowerName === rawQuery) return 4;
			if (lowerName.startsWith(rawQuery)) return 3;
			if (lowerName.includes(rawQuery)) return 2;
			if (desc.toLowerCase().includes(rawQuery)) return 1;
			return 0;
		};
		const sorted = [...filtered].sort((a, b) => {
			if (params.sortBy === 'relevance' && rawQuery.length > 0) {
				const sa = scoreMatch(a.guild!.name, a.row.description ?? a.guild!.description ?? '');
				const sb = scoreMatch(b.guild!.name, b.row.description ?? b.guild!.description ?? '');
				if (sb !== sa) return sb - sa;
			}
			const ma = a.guild!.memberCount ?? 0;
			const mb = b.guild!.memberCount ?? 0;
			if (mb !== ma) return mb - ma;
			return a.guild!.id < b.guild!.id ? -1 : a.guild!.id > b.guild!.id ? 1 : 0;
		});
		const total = sorted.length;
		const page = sorted.slice(params.offset, params.offset + params.limit);
		const guilds: Array<DiscoveryGuildResult> = page.map(({row, guild}) => ({
			id: guild!.id.toString(),
			name: guild!.name,
			icon: guild!.iconHash ?? null,
			banner: guild!.bannerHash ?? null,
			description: row.description ?? guild!.description ?? null,
			category_type: row.category_type ?? 0,
			primary_language: row.primary_language ?? null,
			custom_tags: row.custom_tags ?? [],
			member_count: guild!.memberCount ?? 0,
			online_count: 0,
			features: Array.from(guild!.features),
			badge_ids: [],
			verification_level: getEffectiveGuildVerificationLevel(guild!.verificationLevel, true),
		}));
		if (guilds.length > 0) {
			try {
				const guildIds = guilds.map((g) => BigInt(g.id) as GuildID);
				const freshCounts = await this.gatewayService.getDiscoveryGuildCounts(guildIds);
				for (const guild of guilds) {
					const counts = freshCounts.get(BigInt(guild.id) as GuildID);
					if (counts) {
						if (counts.memberCount > 0) {
							guild.member_count = counts.memberCount;
						}
						guild.online_count = counts.onlineCount;
					}
				}
			} catch (error) {
				Logger.warn(
					{error: error instanceof Error ? error.message : String(error)},
					'[discovery] Failed to fetch fresh guild counts from gateway, using stored values',
				);
			}
		}
		return {guilds, total, category_counts: categoryCounts};
	}

	private async setDiscoverableFeature(guildId: GuildID, enabled: boolean): Promise<void> {
		await bumpGuildVisitorViewGeneration(guildId);
		const guild = await this.guildRepository.findUnique(guildId);
		if (!guild) return;
		const newFeatures = new Set(guild.features);
		if (enabled) {
			newFeatures.add(GuildFeatures.DISCOVERABLE);
			newFeatures.add(GuildFeatures.VISITS_ENABLED);
		} else {
			newFeatures.delete(GuildFeatures.DISCOVERABLE);
		}
		const updatedGuild = await this.guildRepository.upsertPartial(guildId, {features: newFeatures}, guild.toRow());
		await this.gatewayService.dispatchGuild({
			guildId,
			event: 'GUILD_UPDATE',
			data: mapGuildToGuildResponse(updatedGuild),
		});
	}
}
