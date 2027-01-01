// SPDX-License-Identifier: AGPL-3.0-or-later

import type {UserID} from '@app/api/BrandedTypes';
import {ChannelService} from '@app/api/channel/services/ChannelService';
import {SYSTEM_USER_ID} from '@app/api/constants/Core';
import {createApiContext} from '@app/api/CreateApiContext';
import {DisabledLiveKitService} from '@app/api/infrastructure/DisabledLiveKitService';
import type {ILiveKitService} from '@app/api/infrastructure/ILiveKitService';
import {InMemoryVoiceRoomStore} from '@app/api/infrastructure/InMemoryVoiceRoomStore';
import type {IVoiceRoomStore} from '@app/api/infrastructure/IVoiceRoomStore';
import {Logger} from '@app/api/Logger';
import {createRequestCache} from '@app/api/middleware/RequestCacheMiddleware';
import {
	getLiveKitServiceInstance,
	getVoiceAvailabilityService,
	getVoiceRoomStoreInstance,
} from '@app/api/middleware/ServiceRegistry';
import {
	getAttachmentUploadTraceRepository,
	getAvatarService,
	getChannelRepository,
	getEmbedService,
	getFavoriteMemeRepository,
	getGuildAuditLogService,
	getGuildRepository,
	getInviteRepository,
	getLimitConfigService,
	getPurgeQueue,
	getReadStateService,
	getStorageService,
	getUserCacheService,
	getUserPermissionUtils,
	getUserRepository,
	getVirusScanServiceInstance,
	getWebhookRepository,
} from '@app/api/middleware/ServiceSingletons';
import type {User} from '@app/api/models/User';
import {sendSystemDmMessage, systemDmsHidden} from '@app/api/user/services/SystemDmMessage';
import {UserChannelService} from '@app/api/user/services/UserChannelService';
import {UserFlags} from '@fluxer/constants/src/UserConstants';

const INELIGIBLE_FLAGS = UserFlags.DELETED | UserFlags.SELF_DELETED | UserFlags.DISABLED;
export const SYNCIA_BROADCAST_MAX_LENGTH = 4000;
const DEFAULT_CONCURRENCY = 6;

export function isSynciaBroadcastEligible(user: User, nowMs = Date.now()): boolean {
	if (user.id === SYSTEM_USER_ID) return false;
	if (user.isBot || user.isSystem) return false;
	if (user.pendingDeletionAt !== null) return false;
	if ((user.flags & INELIGIBLE_FLAGS) !== 0n) return false;
	if (user.tempBannedUntil !== null && user.tempBannedUntil.getTime() > nowMs) return false;
	return true;
}

export interface BroadcastDeliveryResult {
	sentCount: number;
	failedCount: number;
	failedUserIds: Array<string>;
}

export async function deliverSynciaBroadcast(params: {
	recipientIds: Array<UserID>;
	sendOne: (recipientId: UserID) => Promise<void>;
	concurrency?: number;
}): Promise<BroadcastDeliveryResult> {
	const {recipientIds, sendOne} = params;
	const concurrency = Math.max(1, Math.min(params.concurrency ?? DEFAULT_CONCURRENCY, 12));
	let sentCount = 0;
	let failedCount = 0;
	const failedUserIds: Array<string> = [];
	let cursor = 0;

	async function worker(): Promise<void> {
		while (cursor < recipientIds.length) {
			const idx = cursor;
			cursor += 1;
			const recipientId = recipientIds[idx];
			if (recipientId === undefined) break;
			try {
				await sendOne(recipientId);
				sentCount += 1;
			} catch (err) {
				failedCount += 1;
				if (failedUserIds.length < 25) {
					failedUserIds.push(recipientId.toString());
				}
				Logger.warn(
					{recipientId: recipientId.toString(), err},
					'[SYNC Broadcast] Syncia DM delivery failed for recipient',
				);
			}
		}
	}

	const workerCount = Math.min(concurrency, Math.max(1, recipientIds.length));
	await Promise.all(Array.from({length: workerCount}, () => worker()));
	return {sentCount, failedCount, failedUserIds};
}

function buildBroadcastChannelServices() {
	const apiContext = createApiContext();
	const userRepository = getUserRepository();
	const channelRepository = getChannelRepository();
	const liveKitService: ILiveKitService = getLiveKitServiceInstance() ?? new DisabledLiveKitService();
	const voiceRoomStore: IVoiceRoomStore = getVoiceRoomStoreInstance() ?? new InMemoryVoiceRoomStore();
	const channelService = new ChannelService(
		apiContext,
		channelRepository,
		userRepository,
		getGuildRepository(),
		getUserCacheService(),
		getEmbedService(),
		getReadStateService(),
		getStorageService(),
		getAttachmentUploadTraceRepository(),
		getAvatarService(),
		getVirusScanServiceInstance(),
		getPurgeQueue(),
		getFavoriteMemeRepository(),
		getGuildAuditLogService(),
		voiceRoomStore,
		liveKitService,
		getInviteRepository(),
		getWebhookRepository(),
		getLimitConfigService(),
		getVoiceAvailabilityService(),
	);
	const userChannelService = new UserChannelService(
		apiContext,
		channelService,
		channelRepository,
		getUserPermissionUtils(),
		getLimitConfigService(),
	);
	return {
		userRepository,
		channelService,
		userChannelService,
		userCacheService: getUserCacheService(),
	};
}

export async function sendSynciaBroadcastDms(params: {
	content: string;
	recipientIds: Array<UserID>;
}): Promise<
	| {ok: true; sentCount: number; failedCount: number; failedUserIds: Array<string>}
	| {ok: false; status: number; code: string; message: string}
> {
	if (await systemDmsHidden()) {
		return {
			ok: false,
			status: 400,
			code: 'DIRECT_MESSAGES_DISABLED',
			message: 'Direct messages are currently disabled on this SYNC instance.',
		};
	}

	const {userRepository, channelService, userChannelService, userCacheService} = buildBroadcastChannelServices();
	const systemUser = await userRepository.findUniqueAssert(SYSTEM_USER_ID);
	const requestCache = createRequestCache();
	try {
		const result = await deliverSynciaBroadcast({
			recipientIds: params.recipientIds,
			sendOne: async (recipientId) => {
				await sendSystemDmMessage({
					systemUser,
					recipientId,
					content: params.content,
					userChannelService,
					channelService,
					userCacheService,
					requestCache,
				});
			},
			concurrency: DEFAULT_CONCURRENCY,
		});
		return {ok: true, ...result};
	} finally {
		requestCache.clear();
	}
}
