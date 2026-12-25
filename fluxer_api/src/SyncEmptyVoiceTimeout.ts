// SPDX-License-Identifier: AGPL-3.0-or-later

import {createChannelID, createGuildID, createUserID, type ChannelID, type GuildID, type UserID} from '@app/api/BrandedTypes';
import {Logger} from '@app/api/Logger';
import {CALL_RINGING_TIMEOUT_MS, type SyncRealtimeBus, type SyncVoiceStateRecord} from '@app/SyncRealtimeBus';
import {GatewayErrorCodes} from '@fluxer/constants/src/GatewayConstants';

export const EMPTY_VOICE_TIMEOUT_MS = 60_000;
export const RINGING_TIMEOUT_MS = CALL_RINGING_TIMEOUT_MS;
export const STALE_HEARTBEAT_SWEEP_INTERVAL_MS = 30_000;
export const VOICE_EMPTY_TIMEOUT_ERROR_CODE = GatewayErrorCodes.VOICE_EMPTY_TIMEOUT;
export const VOICE_EMPTY_TIMEOUT_MESSAGE = 'You were disconnected from the voice channel after 60 seconds alone.';

interface TrackedEmptyTimer {
	channelId: string;
	userId: string;
	connectionId: string;
	deadlineAt: number;
	timer: NodeJS.Timeout;
}

interface TrackedRingingTimer {
	channelId: string;
	messageId: string | undefined;
	deadlineAt: number;
	timer: NodeJS.Timeout;
}

export interface EmptyVoiceDisconnectParams {
	guildId?: GuildID;
	channelId: ChannelID;
	userId: UserID;
	connectionId: string;
	reason: 'empty_timeout' | 'stale_disconnect' | 'missed';
}

export interface EmptyVoiceTimeoutOptions {
	timeoutMs?: number;
	ringingTimeoutMs?: number;
	sweepIntervalMs?: number;
	disconnectUser: (params: EmptyVoiceDisconnectParams) => Promise<{success: boolean; ignored?: boolean}>;
	expireUnansweredCall?: (params: {channelId: ChannelID; messageId?: string}) => Promise<boolean>;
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
	private readonly ringingTimers = new Map<string, TrackedRingingTimer>();
	private readonly disconnectingChannels = new Set<string>();
	private readonly expiringCalls = new Set<string>();
	private readonly timeoutMs: number;
	private readonly ringingTimeoutMs: number;
	private readonly now: () => number;
	private readonly disconnectUser: EmptyVoiceTimeoutOptions['disconnectUser'];
	private readonly expireUnansweredCall?: EmptyVoiceTimeoutOptions['expireUnansweredCall'];
	private readonly onTimeoutDisconnected?: EmptyVoiceTimeoutOptions['onTimeoutDisconnected'];
	private sweepTimer: NodeJS.Timeout | null = null;
	private sweeping = false;
	private disposed = false;

	constructor(
		private readonly bus: SyncRealtimeBus,
		options: EmptyVoiceTimeoutOptions,
	) {
		this.timeoutMs = options.timeoutMs ?? EMPTY_VOICE_TIMEOUT_MS;
		this.ringingTimeoutMs = options.ringingTimeoutMs ?? RINGING_TIMEOUT_MS;
		this.now = options.now ?? (() => Date.now());
		this.disconnectUser = options.disconnectUser;
		this.expireUnansweredCall = options.expireUnansweredCall;
		this.onTimeoutDisconnected = options.onTimeoutDisconnected;

		const sweepMs = options.sweepIntervalMs ?? STALE_HEARTBEAT_SWEEP_INTERVAL_MS;
		if (sweepMs > 0) {
			this.sweepTimer = setInterval(() => {
				void this.sweepStaleParticipants();
			}, sweepMs);
			this.sweepTimer.unref?.();
		}
	}

	private clearChannelTimer(channelId: string): void {
		const entry = this.timers.get(channelId);
		if (!entry) return;
		clearTimeout(entry.timer);
		this.timers.delete(channelId);
	}

	private clearRingingTimer(channelId: string): void {
		const entry = this.ringingTimers.get(channelId);
		if (!entry) return;
		clearTimeout(entry.timer);
		this.ringingTimers.delete(channelId);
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

	reconcileCallRinging(channelId: string): void {
		if (this.disposed || !this.expireUnansweredCall) return;

		const call = this.bus.getCall(channelId);
		if (!call || call.ringing.length === 0) {
			this.clearRingingTimer(channelId);
			return;
		}

		const liveParticipants = this.getUniqueParticipants(this.bus.getChannelVoiceStates(channelId));
		if (liveParticipants.length >= 2) {
			this.clearRingingTimer(channelId);
			const meta = this.bus.getCallMeta(channelId);
			if (meta && meta.ringingDeadlineAt !== null) {
				this.bus.setCallMeta(channelId, {...meta, ringingDeadlineAt: null});
			}
			return;
		}

		const meta = this.bus.getCallMeta(channelId);
		const targetDeadline =
			meta && typeof meta.ringingDeadlineAt === 'number' && Number.isFinite(meta.ringingDeadlineAt) && meta.ringingDeadlineAt > 0
				? meta.ringingDeadlineAt
				: this.now() + this.ringingTimeoutMs;

		if (!meta || meta.ringingDeadlineAt === null) {
			this.bus.setCallMeta(channelId, {
				createdAt: meta?.createdAt ?? this.now(),
				ringingDeadlineAt: targetDeadline,
				participants: meta?.participants ?? call.voice_states.map((vs) => vs.user_id),
			});
		}

		const existing = this.ringingTimers.get(channelId);
		if (
			existing &&
			existing.messageId === call.message_id &&
			Math.abs(existing.deadlineAt - targetDeadline) < 50
		) {
			return;
		}

		this.clearRingingTimer(channelId);
		const delayMs = Math.max(0, targetDeadline - this.now());
		const timer = setTimeout(() => {
			void this.handleRingingTimeout(channelId, call.message_id);
		}, delayMs);
		timer.unref?.();

		this.ringingTimers.set(channelId, {
			channelId,
			messageId: call.message_id,
			deadlineAt: targetDeadline,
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

	reconcileCalls(channelIds: Iterable<string>): void {
		if (this.disposed) return;
		const seen = new Set<string>();
		for (const channelId of channelIds) {
			if (seen.has(channelId)) continue;
			seen.add(channelId);
			this.reconcileCallRinging(channelId);
		}
	}

	reconcileAll(): void {
		if (this.disposed) return;
		const channelIds = new Set<string>(this.timers.keys());
		for (const vs of this.bus.getAllVoiceStates()) {
			channelIds.add(vs.channelId);
		}
		this.reconcileChannels(channelIds);

		const callIds = new Set<string>(this.ringingTimers.keys());
		for (const call of this.bus.getAllCalls()) {
			callIds.add(call.channel_id);
		}
		this.reconcileCalls(callIds);
	}

	async sweepStaleParticipants(): Promise<void> {
		if (this.disposed || this.sweeping) return;
		this.sweeping = true;
		try {
			const stale = this.bus.getStaleVoiceStates(this.now());
			for (const vs of stale) {
				let parsedChannelId: ChannelID;
				let parsedUserId: UserID;
				let parsedGuildId: GuildID | undefined;
				try {
					parsedChannelId = createChannelID(BigInt(vs.channelId));
					parsedUserId = createUserID(BigInt(vs.userId));
					parsedGuildId = vs.guildId ? createGuildID(BigInt(vs.guildId)) : undefined;
				} catch {
					continue;
				}
				await this.disconnectUser({
					guildId: parsedGuildId,
					channelId: parsedChannelId,
					userId: parsedUserId,
					connectionId: vs.connectionId,
					reason: 'stale_disconnect',
				});
			}
			this.reconcileAll();
		} catch (error) {
			Logger.warn({error}, '[SYNC EmptyVoiceTimeout] Failed during stale participant sweep');
		} finally {
			this.sweeping = false;
		}
	}

	private async handleRingingTimeout(channelId: string, messageId: string | undefined): Promise<void> {
		const activeEntry = this.ringingTimers.get(channelId);
		if (activeEntry && activeEntry.messageId === messageId) {
			this.ringingTimers.delete(channelId);
		}
		if (this.disposed || !this.expireUnansweredCall || this.expiringCalls.has(channelId)) return;
		this.expiringCalls.add(channelId);
		try {
			await this.runHandleRingingTimeout(channelId, messageId);
		} finally {
			this.expiringCalls.delete(channelId);
		}
	}

	private async runHandleRingingTimeout(channelId: string, messageId: string | undefined): Promise<void> {
		try {
			await this.bus.syncFromRemote(true);
		} catch (error) {
			Logger.warn({error, channelId}, '[SYNC EmptyVoiceTimeout] Failed to sync remote state before expiring ring');
		}
		if (this.disposed || !this.expireUnansweredCall) return;

		const call = this.bus.getCall(channelId);
		if (!call || call.ringing.length === 0) return;
		if (messageId && call.message_id !== messageId) {
			this.reconcileCallRinging(channelId);
			return;
		}

		const meta = this.bus.getCallMeta(channelId);
		if (meta?.ringingDeadlineAt && meta.ringingDeadlineAt - this.now() > 200) {
			this.reconcileCallRinging(channelId);
			return;
		}

		const liveParticipants = this.getUniqueParticipants(this.bus.getChannelVoiceStates(channelId));
		if (liveParticipants.length >= 2) {
			if (meta) {
				this.bus.setCallMeta(channelId, {...meta, ringingDeadlineAt: null});
			}
			return;
		}

		let parsedChannelId: ChannelID;
		try {
			parsedChannelId = createChannelID(BigInt(channelId));
		} catch {
			return;
		}

		await this.expireUnansweredCall({channelId: parsedChannelId, messageId: call.message_id});
		this.clearChannelTimer(channelId);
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

	getTrackedRingingCount(): number {
		return this.ringingTimers.size;
	}

	clearChannel(channelId: string): void {
		this.clearChannelTimer(channelId);
		this.clearRingingTimer(channelId);
	}

	hasTimer(channelId: string): boolean {
		return this.timers.has(channelId);
	}

	hasRingingTimer(channelId: string): boolean {
		return this.ringingTimers.has(channelId);
	}

	clearAll(): void {
		for (const entry of this.timers.values()) {
			clearTimeout(entry.timer);
		}
		this.timers.clear();
		for (const entry of this.ringingTimers.values()) {
			clearTimeout(entry.timer);
		}
		this.ringingTimers.clear();
		this.disconnectingChannels.clear();
		this.expiringCalls.clear();
	}

	dispose(): void {
		this.disposed = true;
		if (this.sweepTimer) {
			clearInterval(this.sweepTimer);
			this.sweepTimer = null;
		}
		this.clearAll();
	}
}
