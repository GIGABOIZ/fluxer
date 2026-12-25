// SPDX-License-Identifier: AGPL-3.0-or-later

import {createChannelID, createMessageID, createUserID, type ChannelID, type GuildID, type UserID} from '@app/api/BrandedTypes';
import {ChannelRepository} from '@app/api/channel/ChannelRepository';
import {buildBroadcastMessageData} from '@app/api/channel/services/message/MessageGatewayDispatch';
import type {GatewayDispatchEvent} from '@app/api/constants/Gateway';
import {GuildRepository} from '@app/api/guild/repositories/GuildRepository';
import type {CallCaller, CallData, GatewayVoiceStateEntry} from '@app/api/infrastructure/IGatewayService';
import {Logger} from '@app/api/Logger';
import {NoopGatewayService} from '@app/api/test/NoopGatewayService';
import {SyncEmptyVoiceTimeoutManager} from '@app/SyncEmptyVoiceTimeout';
import {buildGuildReadyPayload} from '@app/SyncGuildPayload';
import {
	CALL_RINGING_TIMEOUT_MS,
	serializeVoiceStateWire,
	type SyncRealtimeBus,
	type SyncVoiceStateRecord,
} from '@app/SyncRealtimeBus';
import {MessageTypes} from '@fluxer/constants/src/ChannelConstants';
import {scheduleClearCallPush, scheduleIncomingCallPush} from '@app/SyncWebPush';

const guildRepository = new GuildRepository();
const channelRepository = new ChannelRepository();

export class SyncGatewayService extends NoopGatewayService {
	private readonly emptyVoiceTimeouts: SyncEmptyVoiceTimeoutManager;

	constructor(private readonly bus: SyncRealtimeBus) {
		super();
		this.emptyVoiceTimeouts = new SyncEmptyVoiceTimeoutManager(bus, {
			disconnectUser: (params) =>
				this.disconnectVoiceUserIfInChannel({
					guildId: params.guildId,
					channelId: params.channelId,
					userId: params.userId,
					connectionId: params.connectionId,
					reason: params.reason,
				}),
			expireUnansweredCall: (params) => this.expireUnansweredCall(params),
		});
		this.bus.setVoiceStateChangeListener((channelIds) => {
			this.emptyVoiceTimeouts.reconcileChannels(channelIds);
		});
		this.bus.setCallChangeListener((channelIds) => {
			this.emptyVoiceTimeouts.reconcileCalls(channelIds);
		});
	}

	reconcileEmptyVoiceChannel(channelId: string): void {
		this.emptyVoiceTimeouts.reconcileChannel(channelId);
	}

	reconcileCallRinging(channelId: string): void {
		this.emptyVoiceTimeouts.reconcileCallRinging(channelId);
	}

	reconcileAllEmptyVoiceChannels(): void {
		this.emptyVoiceTimeouts.reconcileAll();
	}

	disposeEmptyVoiceTimeouts(): void {
		this.bus.setVoiceStateChangeListener(null);
		this.bus.setCallChangeListener(null);
		this.emptyVoiceTimeouts.dispose();
	}

	private async persistEndedCallMessage(params: {
		channelId: string;
		messageId?: string;
		participants: ReadonlyArray<string>;
		recipientIds: ReadonlyArray<string>;
		endedAt?: Date;
	}): Promise<void> {
		if (!params.messageId) return;
		try {
			const channelId = createChannelID(BigInt(params.channelId));
			const messageId = createMessageID(BigInt(params.messageId));
			const [message, channel] = await Promise.all([
				channelRepository.messages.getMessage(channelId, messageId),
				channelRepository.channelData.findUnique(channelId),
			]);
			if (!message || !channel || message.type !== MessageTypes.CALL) {
				return;
			}
			const participantIds = new Set<UserID>();
			for (const id of params.participants) {
				try {
					participantIds.add(createUserID(BigInt(id)));
				} catch {
					// Skip invalid IDs
				}
			}
			const updated = await channelRepository.messages.upsertMessage({
				...message.toRow(),
				call: {
					participant_ids: participantIds,
					ended_timestamp: params.endedAt ?? new Date(),
				},
			});
			if (!updated) return;
			const response = await buildBroadcastMessageData({channel, message: updated});
			const targets = [...new Set(params.recipientIds)];
			if (targets.length > 0) {
				this.bus.publishEvent({
					target: {kind: 'users', userIds: targets},
					event: 'MESSAGE_UPDATE',
					data: response,
				});
			}
		} catch (error) {
			Logger.warn({error, channelId: params.channelId}, '[SYNC GatewayService] Failed to persist ended call message');
		}
	}

	async expireUnansweredCall(params: {channelId: ChannelID; messageId?: string}): Promise<boolean> {
		await this.bus.syncFromRemote(true);
		const cid = params.channelId.toString();
		const call = this.bus.getCall(cid);
		if (!call || call.ringing.length === 0) {
			return false;
		}
		if (params.messageId && call.message_id !== params.messageId) {
			return false;
		}
		const liveStates = this.bus.getChannelVoiceStates(cid);
		const liveUsers = new Set(liveStates.map((vs) => vs.userId));
		if (liveUsers.size >= 2) {
			const meta = this.bus.getCallMeta(cid);
			if (meta) {
				this.bus.setCallMeta(cid, {...meta, ringingDeadlineAt: null});
			}
			return false;
		}

		const meta = this.bus.getCallMeta(cid);
		const participants = [...new Set([...(meta?.participants ?? []), ...liveUsers])];
		this.bus.deleteCall(cid);
		for (const vs of liveStates) {
			this.bus.deleteVoiceState(vs.channelId, vs.userId);
			this.bus.publishEvent({
				target: {kind: 'users', userIds: call.recipients},
				event: 'VOICE_STATE_UPDATE',
				data: {...serializeVoiceStateWire(vs), channel_id: null, reason: 'missed'},
			});
		}
		this.bus.publishEvent({
			target: {kind: 'users', userIds: call.recipients},
			event: 'CALL_DELETE',
			data: {channel_id: cid, reason: 'missed'},
		});
		scheduleClearCallPush({
			recipientIds: call.recipients,
			channelId: cid,
			messageId: call.message_id,
		});
		await this.persistEndedCallMessage({
			channelId: cid,
			messageId: call.message_id,
			participants,
			recipientIds: call.recipients,
		});
		this.emptyVoiceTimeouts.reconcileChannel(cid);
		await this.flushRealtimeWritesNow();
		return true;
	}

	override async hasGuildMember(params: {guildId: GuildID; userId: UserID}): Promise<boolean> {
		const member = await guildRepository.getMember(params.guildId, params.userId);
		if (member) {
			return true;
		}
		const guild = await guildRepository.findUnique(params.guildId);
		return guild?.ownerId.toString() === params.userId.toString();
	}

	override async getUserPermissionsBatch(params: {
		guildIds: Array<GuildID>;
		userId: UserID;
		channelId?: ChannelID;
	}): Promise<Map<GuildID, bigint>> {
		const entries = await Promise.all(
			params.guildIds.map(async (guildId) => [
				guildId,
				await this.getUserPermissions({guildId, userId: params.userId, channelId: params.channelId}),
			] as const),
		);
		return new Map(entries);
	}

	override async dispatchGuild(params: {
		guildId: GuildID;
		event: GatewayDispatchEvent;
		data: unknown;
	}): Promise<void> {
		this.bus.publishEvent({
			target: {kind: 'guild', guildId: params.guildId.toString()},
			event: params.event,
			data: params.data,
		});
	}

	override async dispatchGuildMany(params: {
		guildId: GuildID;
		events: Array<{event: GatewayDispatchEvent; data: unknown}>;
	}): Promise<void> {
		for (const item of params.events) {
			await this.dispatchGuild({guildId: params.guildId, event: item.event, data: item.data});
		}
	}

	override async dispatchPresence(params: {
		userId: UserID;
		event: GatewayDispatchEvent;
		data: unknown;
	}): Promise<void> {
		this.bus.publishEvent({
			target: {kind: 'user', userId: params.userId.toString()},
			event: params.event,
			data: params.data,
		});
	}

	override async terminateSession(params: {userId: UserID; sessionIdHashes: Array<string>}): Promise<void> {
		this.bus.publishEvent({
			target: {kind: 'user', userId: params.userId.toString()},
			event: '__SYNC_TERMINATE_SESSION__',
			data: {userId: params.userId.toString(), sessionIdHashes: params.sessionIdHashes},
			persist: false,
		});
	}

	override async terminateAllSessionsForUser(params: {userId: UserID}): Promise<void> {
		this.bus.publishEvent({
			target: {kind: 'user', userId: params.userId.toString()},
			event: '__SYNC_TERMINATE_SESSION__',
			data: {userId: params.userId.toString()},
			persist: false,
		});
	}

	override async hasActivePresence(userId: UserID): Promise<boolean> {
		const uid = userId.toString();
		return this.bus.hasLocalSubscriber(uid) || this.bus.getPresence(uid) !== null;
	}

	private async flushRealtimeWritesNow(): Promise<void> {
		try {
			await this.bus.flushPendingWrites();
		} catch (error) {
			Logger.warn({error}, '[SYNC GatewayService] Failed to flush realtime writes');
		}
	}

	override async getVoiceStatesForChannel(params: {
		guildId?: GuildID;
		channelId: ChannelID;
	}): Promise<{voiceStates: Array<GatewayVoiceStateEntry>}> {
		await this.bus.syncFromRemote(true);
		const records = this.bus.getChannelVoiceStates(params.channelId.toString());
		return {
			voiceStates: records.map((record) => ({
				connectionId: record.connectionId,
				userId: record.userId,
				channelId: record.channelId,
			})),
		};
	}

	override async getVoiceState(params: {guildId: GuildID; userId: UserID}): Promise<{
		channel_id: string | null;
	} | null> {
		await this.bus.syncFromRemote(true);
		const active = this.bus.getUserActiveVoiceState(params.userId.toString(), params.guildId.toString());
		return active ? {channel_id: active.channelId} : null;
	}

	override async updateMemberVoice(params: {
		guildId: GuildID;
		userId: UserID;
		mute: boolean;
		deaf: boolean;
	}): Promise<{success: boolean}> {
		await this.bus.syncFromRemote(true);
		const record = this.bus.getUserActiveVoiceState(params.userId.toString(), params.guildId.toString());
		if (!record) {
			return {success: false};
		}
		const updated: SyncVoiceStateRecord = {
			...record,
			mute: params.mute,
			deaf: params.deaf,
		};
		this.bus.setVoiceState(updated);
		this.bus.publishEvent({
			target: {kind: 'guild', guildId: params.guildId.toString()},
			event: 'VOICE_STATE_UPDATE',
			data: serializeVoiceStateWire(updated),
		});
		await this.flushRealtimeWritesNow();
		return {success: true};
	}

	override async disconnectVoiceUserIfInChannel(params: {
		guildId?: GuildID;
		channelId: ChannelID;
		userId: UserID;
		connectionId?: string;
		reason?: 'ended' | 'disconnect' | 'empty_timeout' | 'stale_disconnect' | 'missed';
	}): Promise<{success: boolean; ignored?: boolean}> {
		await this.bus.syncFromRemote(true);
		const channelIdStr = params.channelId.toString();
		const userIdStr = params.userId.toString();
		const existing = this.bus.getVoiceStateByChannelUser(channelIdStr, userIdStr);
		if (!existing) {
			return {success: false, ignored: true};
		}
		if (params.connectionId && existing.connectionId !== params.connectionId) {
			return {success: false, ignored: true};
		}
		if (params.reason === 'empty_timeout') {
			const uniqueUsers = new Set(this.bus.getChannelVoiceStates(channelIdStr).map((vs) => vs.userId));
			if (uniqueUsers.size !== 1 || !uniqueUsers.has(userIdStr)) {
				this.emptyVoiceTimeouts.reconcileChannel(channelIdStr);
				return {success: false, ignored: true};
			}
		}
		this.bus.deleteVoiceState(existing.channelId, existing.userId);
		const disconnectedPayload = {
			...serializeVoiceStateWire(existing),
			channel_id: null,
			...(params.reason ? {reason: params.reason} : {}),
		};
		if (existing.guildId) {
			this.bus.publishEvent({
				target: {kind: 'guild', guildId: existing.guildId},
				event: 'VOICE_STATE_UPDATE',
				data: disconnectedPayload,
			});
		} else {
			const call = this.bus.getCall(existing.channelId);
			if (call) {
				const remainingStates = this.bus.getChannelVoiceStates(existing.channelId);
				call.voice_states = remainingStates.map((vs) => ({
					user_id: vs.userId,
					session_id: vs.sessionId,
					self_mute: vs.selfMute,
					self_deaf: vs.selfDeaf,
					self_video: vs.selfVideo,
					...(vs.viewerStreamKeys ? {viewer_stream_keys: vs.viewerStreamKeys} : {}),
				}));
				// Explicit end call / clean disconnect / empty timeout / zero ringing => terminate immediately.
				// Only retain a ringing-only invitation if the caller crashed abruptly (stale_disconnect) without ending.
				const shouldDeleteCall =
					remainingStates.length === 0 &&
					(call.ringing.length === 0 || params.reason !== 'stale_disconnect');
				if (shouldDeleteCall) {
					const meta = this.bus.getCallMeta(existing.channelId);
					const participants = [
						...new Set([
							...(meta?.participants ?? []),
							userIdStr,
							...remainingStates.map((vs) => vs.userId),
						]),
					];
					const targetUsers = new Set<string>(call.recipients);
					targetUsers.add(userIdStr);
					for (const vs of remainingStates) {
						targetUsers.add(vs.userId);
						this.bus.deleteVoiceState(vs.channelId, vs.userId);
						this.bus.publishEvent({
							target: {kind: 'users', userIds: [...targetUsers]},
							event: 'VOICE_STATE_UPDATE',
							data: {
								...serializeVoiceStateWire(vs),
								channel_id: null,
								reason: params.reason ?? 'ended',
							},
						});
					}
					this.bus.deleteCall(existing.channelId);
					this.emptyVoiceTimeouts.clearChannel(existing.channelId);
					this.bus.publishEvent({
						target: {kind: 'users', userIds: [...targetUsers]},
						event: 'CALL_DELETE',
						data: {
							channel_id: existing.channelId,
							reason: params.reason ?? 'ended',
						},
					});
					scheduleClearCallPush({
						recipientIds: [...targetUsers],
						channelId: existing.channelId,
						messageId: call.message_id,
					});
					await this.persistEndedCallMessage({
						channelId: existing.channelId,
						messageId: call.message_id,
						participants,
						recipientIds: [...targetUsers],
					});
					await this.flushRealtimeWritesNow();
					return {success: true};
				} else {
					this.bus.setCall(existing.channelId, call);
					this.bus.publishEvent({
						target: {kind: 'users', userIds: call.recipients},
						event: 'CALL_UPDATE',
						data: call,
					});
					scheduleClearCallPush({
						recipientIds: [userIdStr],
						channelId: existing.channelId,
						messageId: call.message_id,
					});
				}
			}
		}
		this.emptyVoiceTimeouts.reconcileChannel(existing.channelId);
		await this.flushRealtimeWritesNow();
		return {success: true};
	}

	override async moveMember(params: {
		guildId: GuildID;
		moderatorId: UserID;
		userId: UserID;
		channelId: ChannelID | null;
		connectionId: string | null;
	}): Promise<{success?: boolean; error?: string}> {
		await this.bus.syncFromRemote(true);
		const existing = this.bus.getUserActiveVoiceState(params.userId.toString(), params.guildId.toString());
		if (!existing) {
			return {success: false};
		}
		this.bus.deleteVoiceState(existing.channelId, existing.userId);
		if (params.channelId === null) {
			this.bus.publishEvent({
				target: {kind: 'guild', guildId: params.guildId.toString()},
				event: 'VOICE_STATE_UPDATE',
				data: {...serializeVoiceStateWire(existing), channel_id: null},
			});
			await this.flushRealtimeWritesNow();
			return {success: true};
		}
		const moved: SyncVoiceStateRecord = {
			...existing,
			channelId: params.channelId.toString(),
			joinedAt: Date.now(),
		};
		this.bus.setVoiceState(moved);
		this.bus.publishEvent({
			target: {kind: 'guild', guildId: params.guildId.toString()},
			event: 'VOICE_STATE_UPDATE',
			data: serializeVoiceStateWire(moved),
		});
		this.emptyVoiceTimeouts.reconcileChannels([existing.channelId, moved.channelId]);
		await this.flushRealtimeWritesNow();
		return {success: true};
	}

	override async getCall(channelId: ChannelID): Promise<CallData | null> {
		await this.bus.syncFromRemote(true);
		return this.bus.getCall(channelId.toString());
	}

	override async createCall(
		channelId: ChannelID,
		messageId: string,
		region: string,
		ringing: Array<string>,
		recipients: Array<string>,
		caller?: CallCaller,
	): Promise<CallData> {
		await this.bus.syncFromRemote(true);
		const cid = channelId.toString();
		const voiceStates = this.bus.getChannelVoiceStates(cid).map((vs) => ({
			user_id: vs.userId,
			session_id: vs.sessionId,
			self_mute: vs.selfMute,
			self_deaf: vs.selfDeaf,
			self_video: vs.selfVideo,
			...(vs.viewerStreamKeys ? {viewer_stream_keys: vs.viewerStreamKeys} : {}),
		}));
		const call: CallData = {
			channel_id: cid,
			message_id: messageId,
			region,
			ringing: [...ringing],
			recipients: [...recipients],
			voice_states: voiceStates,
		};
		const now = Date.now();
		this.bus.setCall(cid, call, caller, {
			createdAt: now,
			ringingDeadlineAt: ringing.length > 0 ? now + CALL_RINGING_TIMEOUT_MS : null,
			participants: [...new Set([
				...(caller?.id ? [caller.id] : []),
				...voiceStates.map((vs) => vs.user_id),
			])],
		});
		this.bus.publishEvent({
			target: {kind: 'users', userIds: call.recipients},
			event: 'CALL_CREATE',
			data: {
				channel_id: call.channel_id,
				message_id: call.message_id,
				region: call.region,
				ringing: call.ringing,
				voice_states: call.voice_states,
				...(caller ? {caller} : {}),
			},
		});
		scheduleIncomingCallPush({
			recipientIds: call.ringing.filter((id) => id !== caller?.id),
			channelId: cid,
			messageId: call.message_id,
			caller,
		});
		this.emptyVoiceTimeouts.reconcileCallRinging(cid);
		await this.flushRealtimeWritesNow();
		return call;
	}

	override async updateCallRegion(channelId: ChannelID, region: string | null): Promise<boolean> {
		await this.bus.syncFromRemote(true);
		const cid = channelId.toString();
		const call = this.bus.getCall(cid);
		if (!call) return false;
		call.region = region ?? 'automatic';
		this.bus.setCall(cid, call);
		this.bus.publishEvent({
			target: {kind: 'users', userIds: call.recipients},
			event: 'CALL_UPDATE',
			data: {
				channel_id: call.channel_id,
				message_id: call.message_id,
				region: call.region,
				ringing: call.ringing,
				voice_states: call.voice_states,
			},
		});
		await this.flushRealtimeWritesNow();
		return true;
	}

	override async ringCallRecipients(
		channelId: ChannelID,
		recipients: Array<string>,
		caller?: CallCaller,
	): Promise<boolean> {
		await this.bus.syncFromRemote(true);
		const cid = channelId.toString();
		const call = this.bus.getCall(cid);
		if (!call) return false;
		const nextRinging = new Set(call.ringing);
		for (const recipientId of recipients) {
			if (call.recipients.includes(recipientId)) {
				nextRinging.add(recipientId);
			}
		}
		call.ringing = [...nextRinging];
		const existingMeta = this.bus.getCallMeta(cid);
		const now = Date.now();
		this.bus.setCall(cid, call, caller, {
			createdAt: existingMeta?.createdAt ?? now,
			ringingDeadlineAt: call.ringing.length > 0 ? now + CALL_RINGING_TIMEOUT_MS : null,
			participants: existingMeta?.participants ?? call.voice_states.map((vs) => vs.user_id),
		});
		this.emptyVoiceTimeouts.reconcileCallRinging(cid);
		this.bus.publishEvent({
			target: {kind: 'users', userIds: call.recipients},
			event: 'CALL_UPDATE',
			data: {
				channel_id: call.channel_id,
				message_id: call.message_id,
				region: call.region,
				ringing: call.ringing,
				voice_states: call.voice_states,
				...(caller ? {caller} : {}),
			},
		});
		scheduleIncomingCallPush({
			recipientIds: recipients.filter((id) => id !== caller?.id),
			channelId: cid,
			messageId: call.message_id,
			caller,
		});
		await this.flushRealtimeWritesNow();
		return true;
	}

	override async stopRingingCallRecipients(channelId: ChannelID, recipients: Array<string>): Promise<boolean> {
		await this.bus.syncFromRemote(true);
		const cid = channelId.toString();
		const call = this.bus.getCall(cid);
		if (!call) return false;
		const stopSet = new Set(recipients);
		call.ringing = recipients.length === 0 ? [] : call.ringing.filter((id) => !stopSet.has(id));
		const liveStates = this.bus.getChannelVoiceStates(cid);
		if (call.ringing.length === 0 && liveStates.length === 0) {
			await this.endCall(channelId);
			return true;
		}
		const existingMeta = this.bus.getCallMeta(cid);
		this.bus.setCall(cid, call, undefined, {
			createdAt: existingMeta?.createdAt ?? Date.now(),
			ringingDeadlineAt: call.ringing.length > 0 ? (existingMeta?.ringingDeadlineAt ?? Date.now() + CALL_RINGING_TIMEOUT_MS) : null,
			participants: existingMeta?.participants ?? call.voice_states.map((vs) => vs.user_id),
		});
		this.emptyVoiceTimeouts.reconcileCallRinging(cid);
		this.bus.publishEvent({
			target: {kind: 'users', userIds: call.recipients},
			event: 'CALL_UPDATE',
			data: {
				channel_id: call.channel_id,
				message_id: call.message_id,
				region: call.region,
				ringing: call.ringing,
				voice_states: call.voice_states,
			},
		});
		scheduleClearCallPush({
			recipientIds: recipients.length > 0 ? recipients : call.recipients,
			channelId: cid,
			messageId: call.message_id,
		});
		await this.flushRealtimeWritesNow();
		return true;
	}

	async endCall(channelId: ChannelID): Promise<void> {
		await this.bus.syncFromRemote(true);
		const cid = channelId.toString();
		this.emptyVoiceTimeouts.clearChannel(cid);
		const existingMeta = this.bus.getCallMeta(cid);
		const existing = this.bus.deleteCall(cid);
		const channelVoiceStates = this.bus.getChannelVoiceStates(cid);
		const targetUsers = new Set<string>(existing?.recipients ?? []);
		for (const vs of channelVoiceStates) {
			targetUsers.add(vs.userId);
		}
		for (const vs of channelVoiceStates) {
			this.bus.deleteVoiceState(vs.channelId, vs.userId);
			if (targetUsers.size > 0) {
				this.bus.publishEvent({
					target: {kind: 'users', userIds: [...targetUsers]},
					event: 'VOICE_STATE_UPDATE',
					data: {
						...serializeVoiceStateWire(vs),
						channel_id: null,
						reason: 'ended',
					},
				});
			}
		}
		if (targetUsers.size > 0) {
			this.bus.publishEvent({
				target: {kind: 'users', userIds: [...targetUsers]},
				event: 'CALL_DELETE',
				data: {channel_id: cid, reason: 'ended'},
			});
			scheduleClearCallPush({
				recipientIds: [...targetUsers],
				channelId: cid,
				messageId: existing?.message_id,
			});
		}
		if (existing?.message_id) {
			const participants = [
				...new Set([...(existingMeta?.participants ?? []), ...channelVoiceStates.map((vs) => vs.userId)]),
			];
			await this.persistEndedCallMessage({
				channelId: cid,
				messageId: existing.message_id,
				participants,
				recipientIds: [...targetUsers],
			});
		}
		this.emptyVoiceTimeouts.clearChannel(cid);
		await this.flushRealtimeWritesNow();
	}

	override async joinGuild(params: {userId: UserID; guildId: GuildID}): Promise<void> {
		await super.joinGuild(params);
		try {
			const payload = await buildGuildReadyPayload({
				guildId: params.guildId,
				userId: params.userId,
				gatewayService: this,
				bus: this.bus,
			});
			if (payload) {
				this.bus.publishEvent({
					target: {kind: 'user', userId: params.userId.toString()},
					event: 'GUILD_CREATE',
					data: payload,
				});
			}
		} catch {
			// Best-effort real-time GUILD_CREATE push; guild list will refresh cleanly on reconnect
		}
	}

	override async leaveGuild(params: {userId: UserID; guildId: GuildID}): Promise<void> {
		await super.leaveGuild(params);
		await this.bus.syncFromRemote(true);
		const existingVoice = this.bus.getUserActiveVoiceState(params.userId.toString(), params.guildId.toString());
		if (existingVoice) {
			this.bus.deleteVoiceState(existingVoice.channelId, existingVoice.userId);
			this.bus.publishEvent({
				target: {kind: 'guild', guildId: params.guildId.toString()},
				event: 'VOICE_STATE_UPDATE',
				data: {...serializeVoiceStateWire(existingVoice), channel_id: null},
			});
			await this.flushRealtimeWritesNow();
		}
		this.bus.publishEvent({
			target: {kind: 'user', userId: params.userId.toString()},
			event: 'GUILD_DELETE',
			data: {id: params.guildId.toString()},
		});
	}
}
