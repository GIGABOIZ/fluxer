// SPDX-License-Identifier: AGPL-3.0-or-later

import type {VoiceState} from '@app/features/gateway/types/GatewayVoiceTypes';
import {loadLazyModule} from '@app/features/platform/utils/LazyModuleLoader';
import type {VoiceServerUpdateData} from '@app/features/voice/engine/v2/VoiceEngineV2AppConnectionHostAdapter';
import voiceEngineV2AppVoiceStateAdapter from '@app/features/voice/engine/v2/VoiceEngineV2AppVoiceStateAdapter';

export interface VoiceGatewayEventHost {
	handleChannelDelete: (channelId: string) => void;
	handleGuildDelete: (guildId: string) => void;
	handleGatewayVoiceStateUpdate: (guildId: string | null, voiceState: VoiceState) => void;
	handleVoiceServerUpdate: (raw: VoiceServerUpdateData) => void;
	refreshMicrophonePublishSettingsForChannel: (channelId: string) => Promise<void>;
}

let voiceGatewayEventHost: VoiceGatewayEventHost | null = null;

/**
 * Registers the loaded media engine host to handle voice gateway events.
 */
export function registerVoiceGatewayEventHost(host: VoiceGatewayEventHost): void {
	voiceGatewayEventHost = host;
}

export function dispatchVoiceGatewayChannelDelete(channelId: string): void {
	voiceGatewayEventHost?.handleChannelDelete(channelId);
}

export function dispatchVoiceGatewayGuildDelete(guildId: string): void {
	if (voiceGatewayEventHost) {
		voiceGatewayEventHost.handleGuildDelete(guildId);
		return;
	}
	voiceEngineV2AppVoiceStateAdapter.handleGuildDelete(guildId);
}

export function dispatchVoiceGatewayVoiceStateUpdate(guildId: string | null, voiceState: VoiceState): void {
	if (voiceGatewayEventHost) {
		voiceGatewayEventHost.handleGatewayVoiceStateUpdate(guildId, voiceState);
		return;
	}
	voiceEngineV2AppVoiceStateAdapter.handleGatewayVoiceStateUpdate(guildId, voiceState);
}

export function dispatchVoiceGatewayVoiceServerUpdate(raw: VoiceServerUpdateData): void {
	if (voiceGatewayEventHost) {
		voiceGatewayEventHost.handleVoiceServerUpdate(raw);
		return;
	}
	void loadLazyModule(
		() => import(/* webpackChunkName: "voice-media-engine" */ '@app/features/voice/engine/MediaEngineFacade'),
	).then(({default: mediaEngine}) => {
		mediaEngine.handleVoiceServerUpdate(raw);
	});
}

export function dispatchVoiceGatewayChannelBitrateUpdate(channelId: string): void {
	if (!voiceGatewayEventHost) {
		return;
	}
	void voiceGatewayEventHost.refreshMicrophonePublishSettingsForChannel(channelId);
}
