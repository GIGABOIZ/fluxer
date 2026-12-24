// SPDX-License-Identifier: AGPL-3.0-or-later

import {createChannelID, createGuildID, createUserID, type ChannelID, type GuildID, type UserID} from '@app/api/BrandedTypes';
import {Logger} from '@app/api/Logger';
import type {SyncRealtimeBus, SyncVoiceStateRecord} from '@app/SyncRealtimeBus';
import {GatewayErrorCodes} from '@fluxer/constants/src/GatewayConstants';

export const EMPTY_VOICE_TIMEOUT_MS = 60_000;
export const VOICE_EMPTY_TIMEOUT_ERROR_CODE = GatewayErrorCodes.VOICE_EMPTY_TIMEOUT;
export const VOICE_EMPTY_TIMEOUT_MESSAGE = 'You were disconnected from the voice channel after 60 seconds alone.';

interface TrackedEmptyTimer {
	channelId: string;
	userId: string;
	connectionId: string;
	deadlineAt: number;
	timer: NodeJS.Timeout;
}

export interface EmptyVoiceDisconnectParams {
	guildId?: GuildID;
	channelId: ChannelID;
	userId: UserID;
	connectionId: string;
	reason: 'empty_timeout';
}

export interface EmptyVoiceTimeoutOptions {
	timeoutMs?: number;
	disconnectUser: (params: EmptyVoiceDisconnectParams) => Promise<{success: boolean; ignored?: boolean}>;
	onTimeoutDisconnected?: (params: {
		guildId: string | null;
		channelId: string;
		userId: string;
		connectionId: string;
	}) => void;
	now?: () => number;
}

export class SyncEmptyVoiceTimeoutManager {
	private readonly timers = new Map<string, TrackedEmptyTimer>();
	private readonly disconnectingChannels = new Set<string>();
	private readonly timeoutMs: number;
	private readonly now: () => number;
	private readonly disconnectUser: EmptyVoiceTimeoutOptions['disconnectUser'];
	private readonly onTimeoutDisconnected?: EmptyVoiceTimeoutOptions['onTimeoutDisconnected'];
	private disposed = false;

	constructor(
		private readonly bus: SyncRealtimeBus,
		options: EmptyVoiceTimeoutOptions,
	) {
		this.timeoutMs = options.timeoutMs ?? EMPTY_VOICE_TIMEOUT_MS;
		this.now = options.now ?? (() => Date.now());
		this.disconnectUser = options.disconnectUser;
		this.onTimeoutDisconnected = options.onTimeoutDisconnected;
	}

	private clearChannelTimer(channelId: string): void {
		const entry = this.timers.get(channelId);
		if (!entry) return;
		clearTimeout(entry.timer);
		this.timers.delete(channelId);
	}

	private getUniqueParticipants(records: ReadonlyArray<SyncVoiceStateRecord>): Array<SyncVoiceStateRecord> {
		const byUser = new Map<string, SyncVoiceStateRecord>();
		for (const record of records) {
			const existing = byUser.get(record.userId);
			if (!existing || record.joinedAt >= existing.joinedAt) {
				byUser.set(record.userId, record);
			}
		}
		return [...byUser.values()];
	}

	reconcileChannel(channelId: string): void {
		if (this.disposed) return;

		const participants = this.bus.getChannelVoiceStates(channelId);
		const unique = this.getUniqueParticipants(participants);

		if (unique.length !== 1) {
			this.clearChannelTimer(channelId);
			if (unique.length >= 2) {
				for (const record of participants) {
					if (record.aloneDeadlineAt != null) {
						this.bus.setVoiceStateDeadline(channelId, record.userId, record.connectionId, null);
					}
				}
			}
			return;
		}

		const solo = unique[0];
		const existingTimer = this.timers.get(channelId);
		const targetDeadline =
			typeof solo.aloneDeadlineAt === 'number' && Number.isFinite(solo.aloneDeadlineAt) && solo.aloneDeadlineAt > 0
				? solo.aloneDeadlineAt
				: null;

		if (
			existingTimer &&
			existingTimer.userId === solo.userId &&
			existingTimer.connectionId === solo.connectionId &&
			(targetDeadline === null || Math.abs(existingTimer.deadlineAt - targetDeadline) < 50)
		) {
			return;
		}

		const deadlineAt = targetDeadline ?? this.now() + this.timeoutMs;
		if (targetDeadline === null) {
			this.bus.setVoiceStateDeadline(channelId, solo.userId, solo.connectionId, deadlineAt);
		}

		this.clearChannelTimer(channelId);
		const delayMs = Math.max(0, deadlineAt - this.now());
		const timer = setTimeout(() => {
			void this.handleTimeout(channelId, solo.userId, solo.connectionId);
		}, delayMs);
		timer.unref?.();

		this.timers.set(channelId, {
			channelId,
			userId: solo.userId,
			connectionId: solo.connectionId,
			deadlineAt,
			timer,
		});
	}

	reconcileChannels(channelIds: Iterable<string>): void {
		if (this.disposed) return;
		const seen = new Set<string>();
		for (const channelId of channelIds) {
			if (seen.has(channelId)) continue;
			seen.add(channelId);
			this.reconcileChannel(channelId);
		}
	}

	reconcileAll(): void {
		if (this.disposed) return;
		const channelIds = new Set<string>(this.timers.keys());
		for (const vs of this.bus.getAllVoiceStates()) {
			channelIds.add(vs.channelId);
		}
		this.reconcileChannels(channelIds);
	}

	private async handleTimeout(channelId: string, userId: string, connectionId: string): Promise<void> {
		const activeEntry = this.timers.get(channelId);
		if (activeEntry && activeEntry.userId === userId && activeEntry.connectionId === connectionId) {
			this.timers.delete(channelId);
		}
		if (this.disposed || this.disconnectingChannels.has(channelId)) return;
		this.disconnectingChannels.add(channelId);
		try {
			await this.runHandleTimeout(channelId, userId, connectionId);
		} finally {
			this.disconnectingChannels.delete(channelId);
		}
	}

	private async runHandleTimeout(channelId: string, userId: string, connectionId: string): Promise<void> {

		try {
			await this.bus.syncFromRemote(true);
		} catch (error) {
			Logger.warn({error, channelId, userId}, '[SYNC EmptyVoiceTimeout] Failed to sync remote state before disconnect');
		}
		if (this.disposed) return;

		const participants = this.bus.getChannelVoiceStates(channelId);
		const unique = this.getUniqueParticipants(participants);
		if (unique.length !== 1) {
			this.clearChannelTimer(channelId);
			if (unique.length >= 2) {
				for (const record of participants) {
					if (record.aloneDeadlineAt != null) {
						this.bus.setVoiceStateDeadline(channelId, record.userId, record.connectionId, null);
					}
				}
			}
			return;
		}

		const current = unique[0];
		if (current.userId !== userId || current.connectionId !== connectionId) {
			this.reconcileChannel(channelId);
			return;
		}

		if (
			typeof current.aloneDeadlineAt !== 'number' ||
			!Number.isFinite(current.aloneDeadlineAt) ||
			current.aloneDeadlineAt <= 0
		) {
			return;
		}

		const remainingMs = current.aloneDeadlineAt - this.now();
		if (remainingMs > 200) {
			this.reconcileChannel(channelId);
			return;
		}

		let parsedChannelId: ChannelID;
		let parsedUserId: UserID;
		let parsedGuildId: GuildID | undefined;
		try {
			parsedChannelId = createChannelID(BigInt(channelId));
			parsedUserId = createUserID(BigInt(userId));
			parsedGuildId = current.guildId ? createGuildID(BigInt(current.guildId)) : undefined;
		} catch {
			return;
		}

		const result = await this.disconnectUser({
			guildId: parsedGuildId,
			channelId: parsedChannelId,
			userId: parsedUserId,
			connectionId,
			reason: 'empty_timeout',
		});

		if (!result.success) {
			return;
		}

		Logger.info(
			{channelId, userId, connectionId, guildId: current.guildId},
			'[SYNC EmptyVoiceTimeout] Disconnected lone participant after timeout',
		);

		this.bus.publishEvent({
			target: {kind: 'user', userId},
			event: '__SYNC_GATEWAY_ERROR__',
			data: {
				code: VOICE_EMPTY_TIMEOUT_ERROR_CODE,
				message: VOICE_EMPTY_TIMEOUT_MESSAGE,
				channel_id: channelId,
				connection_id: connectionId,
			},
		});

		this.onTimeoutDisconnected?.({
			guildId: current.guildId,
			channelId,
			userId,
			connectionId,
		});
	}

	getTrackedChannelCount(): number {
		return this.timers.size;
	}

	hasTimer(channelId: string): boolean {
		return this.timers.has(channelId);
	}

	clearAll(): void {
		for (const entry of this.timers.values()) {
			clearTimeout(entry.timer);
		}
		this.timers.clear();
		this.disconnectingChannels.clear();
	}

	dispose(): void {
		this.disposed = true;
		this.clearAll();
	}
}
