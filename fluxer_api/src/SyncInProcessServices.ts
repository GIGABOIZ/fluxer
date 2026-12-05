// SPDX-License-Identifier: AGPL-3.0-or-later

import type {UserID} from '@app/api/BrandedTypes';
import type {GifProviderMeta, IGifProvider} from '@app/api/gif/IGifProvider';
import {buildKlipyShareUrl, extractKlipySlugFromUrl} from '@app/api/gif/NatsGifProvider';
import type {
	AppAttestAgeAccepted,
	AppAttestChallengeIssued,
	AppAttestOutcome,
	IUsersServiceClient,
} from '@app/api/infrastructure/UsersServiceClient';
import {getUserRepository} from '@app/api/middleware/ServiceSingletons';
import {mapUserToPartialResponse} from '@app/api/user/UserMappers';
import {FeatureTemporarilyDisabledError} from '@fluxer/errors/src/domains/core/FeatureTemporarilyDisabledError';
import type {GifCategoryTagResponse, GifResponse} from '@fluxer/schema/src/domains/gif/GifSchemas';
import type {UserPartialResponse} from '@fluxer/schema/src/domains/user/UserResponseSchemas';

/**
 * In-process UsersServiceClient backed directly by UserRepository,
 * replacing the NATS microservice RPC in single-runtime Vercel deployments.
 */
export class SyncUsersServiceClient implements IUsersServiceClient {
	async getUserPartialResponses(userIds: Array<UserID>): Promise<Map<UserID, UserPartialResponse>> {
		const userRepository = getUserRepository();
		const result = new Map<UserID, UserPartialResponse>();
		const uniqueIds = [...new Set(userIds)];
		const users = await Promise.all(uniqueIds.map((userId) => userRepository.findUnique(userId)));
		for (let i = 0; i < uniqueIds.length; i++) {
			const user = users[i];
			if (user) {
				result.set(uniqueIds[i], mapUserToPartialResponse(user));
			}
		}
		return result;
	}

	async invalidateUserCache(_userId: UserID): Promise<void> {}

	async appAttestCreateChallenge(): Promise<AppAttestOutcome<AppAttestChallengeIssued>> {
		return {ok: false, code: 'not_configured'};
	}

	async appAttestRegisterKey(): Promise<AppAttestOutcome<true>> {
		return {ok: false, code: 'not_configured'};
	}

	async appAttestSubmitAge(): Promise<AppAttestOutcome<AppAttestAgeAccepted>> {
		return {ok: false, code: 'not_configured'};
	}
}

/**
 * Graceful in-process GIF provider when NATS microservice bus is absent.
 */
export class SyncNoopGifProvider implements IGifProvider {
	readonly meta: GifProviderMeta = {
		name: 'klipy',
		displayName: 'Klipy',
		attributionRequired: false,
	};

	async requireAvailable(): Promise<IGifProvider> {
		throw new FeatureTemporarilyDisabledError();
	}

	async isAvailable(): Promise<boolean> {
		return false;
	}

	async search(): Promise<Array<GifResponse>> {
		return [];
	}

	async registerShare(): Promise<void> {}

	async getFeatured(): Promise<{gifs: Array<GifResponse>; categories: Array<GifCategoryTagResponse>}> {
		return {gifs: [], categories: []};
	}

	async getTrendingGifs(): Promise<Array<GifResponse>> {
		return [];
	}

	async suggest(): Promise<Array<string>> {
		return [];
	}

	async resolveByUrl(): Promise<GifResponse | null> {
		return null;
	}

	buildShareUrl(slug: string): string {
		return buildKlipyShareUrl(slug);
	}

	extractSlugFromUrl(url: string): string | null {
		return extractKlipySlugFromUrl(url);
	}
}
