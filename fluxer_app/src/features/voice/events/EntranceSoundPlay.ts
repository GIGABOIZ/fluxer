// SPDX-License-Identifier: AGPL-3.0-or-later

import type {GatewayHandlerContext} from '@app/features/gateway/events/EventRouter';
import {Logger} from '@app/features/platform/utils/AppLogger';
import {loadLazyModule} from '@app/features/platform/utils/LazyModuleLoader';
import {waitForVoiceJoinChimeSequence} from '@app/features/voice/engine/VoiceSelfJoinChime';
import VoiceActiveRoom from '@app/features/voice/state/VoiceActiveRoom';

const logger = new Logger('EntranceSoundPlay');

interface EntranceSoundPlayPayload {
	user_id: string;
	channel_id: string;
	guild_id?: string | null;
	sound_id: string;
	hash: string;
	url: string;
	duration_ms: number;
	content_type: string;
}

export function handleEntranceSoundPlay(data: EntranceSoundPlayPayload, _context: GatewayHandlerContext): void {
	if (!VoiceActiveRoom.connected) return;
	if (VoiceActiveRoom.channelId !== data.channel_id) {
		logger.debug('Ignoring entrance sound for a channel we are not in', {
			eventChannelId: data.channel_id,
			localChannelId: VoiceActiveRoom.channelId,
		});
		return;
	}
	void waitForVoiceJoinChimeSequence({
		userId: data.user_id,
		channelId: data.channel_id,
	}).then((result) => {
		if (result === 'expired-before-start') return;
		if (!VoiceActiveRoom.connected || VoiceActiveRoom.channelId !== data.channel_id) {
			return;
		}
		return loadLazyModule(() => import('@app/features/voice/engine/EntranceSoundPlaybackEngine')).then(
			({default: EntranceSoundPlaybackEngine}) =>
				EntranceSoundPlaybackEngine.play({
					userId: data.user_id,
					hash: data.hash,
					url: data.url,
					durationMs: data.duration_ms,
				}),
		);
	});
}
