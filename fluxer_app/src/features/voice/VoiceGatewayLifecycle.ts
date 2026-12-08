// SPDX-License-Identifier: AGPL-3.0-or-later

import type {GatewayErrorData} from '@app/features/gateway/transport/GatewaySocket';
import type {GuildReadyData} from '@app/features/gateway/types/GatewayGuildTypes';
import voiceEngineV2AppVoiceStateAdapter from '@app/features/voice/engine/v2/VoiceEngineV2AppVoiceStateAdapter';

interface VoiceGatewayLifecycleHost {
	handleGatewayError(error: GatewayErrorData): void;
	cleanup(): void;
}

let activeLifecycleHost: VoiceGatewayLifecycleHost | null = null;

export function registerVoiceGatewayLifecycleHost(host: VoiceGatewayLifecycleHost): void {
	activeLifecycleHost = host;
}

export function seedVoiceStatesFromReady(guilds: Array<GuildReadyData>): void {
	voiceEngineV2AppVoiceStateAdapter.handleGatewayReady(guilds);
}

export function reportGatewayErrorToVoice(error: GatewayErrorData): void {
	activeLifecycleHost?.handleGatewayError(error);
}

export function teardownVoiceForFatalGatewayCrash(): void {
	if (activeLifecycleHost) {
		activeLifecycleHost.cleanup();
		return;
	}
	voiceEngineV2AppVoiceStateAdapter.clearAllVoiceStates();
}
