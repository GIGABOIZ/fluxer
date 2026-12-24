// SPDX-License-Identifier: AGPL-3.0-or-later

import type {ChannelID, GuildID, UserID} from '@app/api/BrandedTypes';
import type {GatewayDispatchEvent} from '@app/api/constants/Gateway';
import {GuildRepository} from '@app/api/guild/repositories/GuildRepository';
import type {CallCaller, CallData, GatewayVoiceStateEntry} from '@app/api/infrastructure/IGatewayService';
import {Logger} from '@app/api/Logger';
import {NoopGatewayService} from '@app/api/test/NoopGatewayService';
import {SyncEmptyVoiceTimeoutManager} from '@app/SyncEmptyVoiceTimeout';
import {buildGuildReadyPayload} from '@app/SyncGuildPayload';
import {
	serializeVoiceStateWire,
	type SyncRealtimeBus,
	type SyncVoiceStateRecord,
} from '@app/SyncRealtimeBus';
import {scheduleClearCallPush, scheduleIncomingCallPush} from '@app/SyncWebPush';

const guildRepository = new GuildRepository();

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
		});
		this.bus.setVoiceStateChangeListener((channelIds) => {
			this.emptyVoiceTimeouts.reconcileChannels(channelIds);
		});
	}

	reconcileEmptyVoiceChannel(channelId: string): void {
		this.emptyVoiceTimeouts.reconcileChannel(channelId);
	}

	reconcileAllEmptyVoiceChannels(): void {
		this.emptyVoiceTimeouts.reconcileAll();
	}

	disposeEmptyVoiceTimeouts(): void {
		this.bus.setVoiceStateChangeListener(null);
		this.emptyVoiceTimeouts.dispose();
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
		reason?: 'empty_timeout';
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
				const remainingUserIds = new Set(
					this.bus.getChannelVoiceStates(existing.channelId).map((vs) => vs.userId),
				);
				call.voice_states = call.voice_states.filter(
					(vs) => vs.user_id !== existing.userId && remainingUserIds.has(vs.user_id),
				);
				const shouldDeleteCall =
					call.voice_states.length === 0 &&
					(call.ringing.length === 0 || params.reason === 'empty_timeout');
				if (shouldDeleteCall) {
					this.bus.deleteCall(existing.channelId);
					this.bus.publishEvent({
						target: {kind: 'users', userIds: call.recipients},
						event: 'CALL_DELETE',
						data: {
							channel_id: existing.channelId,
							...(params.reason ? {reason: params.reason} : {}),
						},
					});
					scheduleClearCallPush({
						recipientIds: call.recipients,
						channelId: existing.channelId,
						messageId: call.message_id,
					});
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
		this.bus.setCall(cid, call, caller);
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
		this.bus.setCall(cid, call, caller);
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
		const existing = this.bus.deleteCall(cid);
		const channelVoiceStates = this.bus.getChannelVoiceStates(cid);
		for (const vs of channelVoiceStates) {
			this.bus.deleteVoiceState(vs.channelId, vs.userId);
		}
		const targetUsers = new Set<string>(existing?.recipients ?? []);
		for (const vs of channelVoiceStates) {
			targetUsers.add(vs.userId);
		}
		if (targetUsers.size > 0) {
			this.bus.publishEvent({
				target: {kind: 'users', userIds: [...targetUsers]},
				event: 'CALL_DELETE',
				data: {channel_id: cid},
			});
			scheduleClearCallPush({
				recipientIds: [...targetUsers],
				channelId: cid,
				messageId: existing?.message_id,
			});
		}
		this.emptyVoiceTimeouts.reconcileChannel(cid);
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
