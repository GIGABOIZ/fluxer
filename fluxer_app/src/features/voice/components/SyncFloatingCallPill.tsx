// SPDX-License-Identifier: AGPL-3.0-or-later

import {Routes} from '@app/app/Routes';
import Navigation from '@app/features/navigation/state/Navigation';
import * as RouterUtils from '@app/features/navigation/utils/RouterUtils';
import {
	subscribeNativeCallActions,
	syncHaptic,
	syncNativeCallEnd,
	syncNativeCallMute,
	syncNativeCallStart,
	syncNativeSpeakingChange,
} from '@app/features/platform/SyncNativeBridge';
import * as VoiceStateCommands from '@app/features/devtools/commands/VoiceStateCommands';
import styles from '@app/features/voice/components/SyncFloatingCallPill.module.css';
import {useConnectedVoiceSession} from '@app/features/voice/hooks/useConnectedVoiceSession';
import MediaEngine from '@app/features/voice/engine/MediaEngineFacade';
import {ChannelTypes} from '@fluxer/constants/src/ChannelConstants';
import {MicrophoneIcon, MicrophoneSlashIcon, PhoneDisconnectIcon, PhoneIncomingIcon} from '@phosphor-icons/react';
import {clsx} from 'clsx';
import {observer} from 'mobx-react-lite';
import {useCallback, useEffect, useMemo, useRef, useState} from 'react';

function formatElapsed(seconds: number): string {
	const mins = Math.floor(seconds / 60);
	const secs = seconds % 60;
	const hrs = Math.floor(mins / 60);
	if (hrs > 0) {
		return `${hrs}:${String(mins % 60).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
	}
	return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

/**
 * Dynamic Island-style active-call floating pill for SYNC (Web, Windows Desktop & Android APK).
 * - Visible whenever the user is connected to a voice/DM call and viewing another channel/screen.
 * - Synchronizes active call, mute, speaking, and hang-up state to Android SyncCallForegroundService
 *   and Windows Electron tray/throttling controls.
 */
export const SyncFloatingCallPill = observer(() => {
	const {channel, guild, isConnected} = useConnectedVoiceSession();
	const voiceState = MediaEngine.getCurrentUserVoiceState();
	const isMuted = Boolean(voiceState?.self_mute || voiceState?.mute || voiceState?.self_deaf);
	const isSpeaking = Boolean((voiceState as {speaking?: boolean} | null)?.speaking);
	const [expanded, setExpanded] = useState(false);
	const [elapsedSeconds, setElapsedSeconds] = useState(0);
	const callStartedAtRef = useRef<number | null>(null);
	const activeCallIdRef = useRef<string | null>(null);

	const callLabel = useMemo<string>(() => {
		if (!channel) return 'SYNC Call';
		if (channel.type === ChannelTypes.DM || channel.type === ChannelTypes.GROUP_DM) {
			return channel.name?.trim() || 'Direct Call';
		}
		const chanName = channel.name?.trim() || 'Voice';
		return guild?.name ? `${guild.name} · ${chanName}` : chanName;
	}, [channel, guild]);

	const initials = useMemo(() => {
		const clean = callLabel.replace(/[^A-Za-z0-9]/g, '');
		return (clean.slice(0, 2) || 'SY').toUpperCase();
	}, [callLabel]);

	// Track live call duration & push lifecycle events to native Android / Windows bridges
	useEffect(() => {
		if (!isConnected || !channel) {
			if (activeCallIdRef.current) {
				syncNativeCallEnd(activeCallIdRef.current);
				activeCallIdRef.current = null;
			}
			callStartedAtRef.current = null;
			setElapsedSeconds(0);
			setExpanded(false);
			return;
		}
		const callId = channel.id;
		if (activeCallIdRef.current !== callId) {
			activeCallIdRef.current = callId;
			callStartedAtRef.current = Date.now();
			setElapsedSeconds(0);
			syncNativeCallStart({
				callId,
				callerName: callLabel,
				isVideo: Boolean(voiceState?.self_video),
				muted: isMuted,
			});
		}
		const tick = window.setInterval(() => {
			if (callStartedAtRef.current != null) {
				setElapsedSeconds(Math.max(0, Math.floor((Date.now() - callStartedAtRef.current) / 1000)));
			}
		}, 1000);
		return () => window.clearInterval(tick);
	}, [isConnected, channel?.id, callLabel]);

	useEffect(() => {
		if (!isConnected) return;
		syncNativeCallMute(isMuted, callLabel);
	}, [isConnected, isMuted, callLabel]);

	useEffect(() => {
		if (!isConnected) return;
		syncNativeSpeakingChange(isSpeaking, callLabel);
	}, [isConnected, isSpeaking, callLabel]);

	const handleReturnToCall = useCallback(() => {
		if (!channel) return;
		syncHaptic('light');
		setExpanded(false);
		const target =
			guild && channel.guildId ? Routes.guildChannel(guild.id, channel.id) : Routes.dmChannel(channel.id);
		RouterUtils.transitionTo(target);
	}, [channel, guild]);

	const handleToggleMute = useCallback(() => {
		syncHaptic('light');
		VoiceStateCommands.toggleSelfMute(null);
	}, []);

	const handleEndCall = useCallback(() => {
		syncHaptic('medium');
		setExpanded(false);
		void MediaEngine.disconnectFromVoiceChannel('user');
		syncNativeCallEnd(channel?.id);
	}, [channel?.id]);

	// Listen for native Android/Windows notification button actions
	useEffect(() => {
		return subscribeNativeCallActions((event) => {
			if (event.action === 'mute') {
				VoiceStateCommands.toggleSelfMute(null);
			} else if (event.action === 'end') {
				void MediaEngine.disconnectFromVoiceChannel('user');
			} else if (event.action === 'return' || event.action === 'accept') {
				handleReturnToCall();
			}
		});
	}, [handleReturnToCall]);

	if (!isConnected || !channel) {
		return null;
	}

	// Hide pill when the user is already inside that exact call channel
	if (Navigation.channelId === channel.id) {
		return null;
	}

	return (
		<aside
			className={clsx(styles.root, expanded && styles.rootExpanded)}
			aria-label="Active SYNC call"
			data-flx="voice.sync-floating-call-pill"
		>
			<button
				type="button"
				className={styles.summary}
				aria-expanded={expanded}
				onClick={() => {
					syncHaptic('light');
					setExpanded((prev) => !prev);
				}}
			>
				<span className={styles.badge} aria-hidden="true">
					{initials}
				</span>
				<span className={styles.meta}>
					<span className={styles.title}>{callLabel}</span>
					<span className={styles.subtitle}>
						<span>{formatElapsed(elapsedSeconds)}</span>
						<span>{isMuted ? 'Muted' : isSpeaking ? 'Speaking' : 'In Call'}</span>
					</span>
				</span>
				<span className={clsx(styles.wave, isSpeaking && !isMuted && styles.waveSpeaking)} aria-hidden="true">
					<span />
					<span />
					<span />
				</span>
			</button>
			{expanded && (
				<div className={styles.actions}>
					<button
						type="button"
						className={clsx(styles.actionBtn, isMuted && styles.actionBtnActive)}
						onClick={handleToggleMute}
					>
						{isMuted ? <MicrophoneSlashIcon size={14} weight="bold" /> : <MicrophoneIcon size={14} weight="bold" />}
						<span>{isMuted ? 'Unmute' : 'Mute'}</span>
					</button>
					<button type="button" className={styles.actionBtn} onClick={handleReturnToCall}>
						<PhoneIncomingIcon size={14} weight="bold" />
						<span>Return</span>
					</button>
					<button type="button" className={clsx(styles.actionBtn, styles.actionBtnEnd)} onClick={handleEndCall}>
						<PhoneDisconnectIcon size={14} weight="bold" />
						<span>End</span>
					</button>
				</div>
			)}
		</aside>
	);
});

