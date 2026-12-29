// SPDX-License-Identifier: AGPL-3.0-or-later

import Authentication from '@app/features/auth/state/Authentication';
import type {Channel} from '@app/features/channel/models/Channel';
import Channels from '@app/features/channel/state/Channels';
import * as ChannelUtils from '@app/features/channel/utils/ChannelUtils';
import {SoundType} from '@app/features/notification/utils/SoundUtils';
import {
	dismissNativeIncomingCall,
	getDesktopWindowActive,
	hasSyncNativeDesktop,
	subscribeDesktopWindowVisibility,
	subscribeNativeCallActions,
} from '@app/features/platform/SyncNativeBridge';
import AppStorage from '@app/features/platform/state/PersistentStorage';
import Sound from '@app/features/ui/state/Sound';
import type {User} from '@app/features/user/models/User';
import Users from '@app/features/user/state/Users';
import {getUserNotificationAvatarURL} from '@app/features/user/utils/AvatarUtils';
import * as CallCommands from '@app/features/voice/commands/CallCommands';
import {
	createIncomingCallManagerSnapshot,
	resolveIncomingRingCommand,
	selectIncomingCallManagerModel,
	transitionIncomingCallManagerSnapshot,
} from '@app/features/voice/components/IncomingCallManagerStateMachine';
import {
	INCOMING_CALL_OVERLAY_HEIGHT,
	INCOMING_CALL_OVERLAY_STORAGE_KEY,
	INCOMING_CALL_OVERLAY_WIDTH,
} from '@app/features/voice/components/IncomingCallOverlayConstants';
import {useIncomingCallPortalRoot} from '@app/features/voice/components/IncomingCallPortal';
import {IncomingCallUI} from '@app/features/voice/components/IncomingCallUI';
import MediaEngine, {useMediaEngineVersion} from '@app/features/voice/engine/MediaEngineFacade';
import CallInitiator from '@app/features/voice/state/CallInitiator';
import CallState from '@app/features/voice/state/CallState';
import MockIncomingCall from '@app/features/voice/state/MockIncomingCall';
import {
	broadcastCallDismiss,
	isOutgoingCallFromAnyTab,
	notifyIncomingCallBackground,
	notifyMissedCall,
	subscribeCallNotificationTabEvents,
} from '@app/features/voice/utils/IncomingCallNotifications';
import {areOrderedStringArraysEqual} from '@app/features/voice/utils/StringArrayUtils';
import {ChannelTypes} from '@fluxer/constants/src/ChannelConstants';
import {AnimatePresence} from 'framer-motion';
import {observer} from 'mobx-react-lite';
import type React from 'react';
import {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {createPortal} from 'react-dom';

interface PopoutModel {
	channelId: string;
	initiatorUserId: string | null;
	mockChannel?: Channel;
	mockInitiator?: User;
}

interface Position {
	x: number;
	y: number;
}

interface WindowSize {
	width: number;
	height: number;
}

function clampNumber(value: number, min: number, max: number): number {
	return Math.min(Math.max(value, min), max);
}

function getWindowSize(): WindowSize {
	return {
		width: window.innerWidth,
		height: window.innerHeight,
	};
}

function getEffectiveOverlaySize(windowSize: WindowSize): {width: number; height: number; marginX: number; marginY: number} {
	const marginX = windowSize.width <= 480 ? 8 : 12;
	const marginY = windowSize.height <= 520 ? 12 : 12;
	return {
		width: Math.min(INCOMING_CALL_OVERLAY_WIDTH, Math.max(200, windowSize.width - marginX * 2)),
		height: Math.min(INCOMING_CALL_OVERLAY_HEIGHT, Math.max(220, windowSize.height - marginY * 2)),
		marginX,
		marginY,
	};
}

function getCenterPosition(windowSize: WindowSize): Position {
	const eff = getEffectiveOverlaySize(windowSize);
	return {
		x: Math.max(eff.marginX, windowSize.width / 2 - eff.width / 2),
		y: Math.max(eff.marginY, windowSize.height / 2 - eff.height / 2),
	};
}

function clampPositionToWindow(position: Position, windowSize: WindowSize): Position {
	const eff = getEffectiveOverlaySize(windowSize);
	const maxX = Math.max(eff.marginX, windowSize.width - eff.width - eff.marginX);
	const maxY = Math.max(eff.marginY, windowSize.height - eff.height - eff.marginY);
	return {
		x: clampNumber(position.x, eff.marginX, maxX),
		y: clampNumber(position.y, eff.marginY, maxY),
	};
}

function useStableStringArray(value: Array<string>): Array<string> {
	const ref = useRef(value);
	if (!areOrderedStringArraysEqual(ref.current, value)) {
		ref.current = value;
	}
	return ref.current;
}

function resolveInitiatorUserId(
	channel: Channel | null,
	ringing: Array<string>,
	currentUserId: string | null,
): string | null {
	if (channel?.type === ChannelTypes.DM && currentUserId) {
		const otherRecipient = channel.recipientIds.find((id) => id !== currentUserId);
		return otherRecipient ?? ringing[0] ?? null;
	}
	if (ringing.length > 0) {
		const nonCurrent = currentUserId ? ringing.find((id) => id !== currentUserId) : undefined;
		return nonCurrent ?? ringing[0] ?? null;
	}
	return null;
}

export const IncomingCallManager: React.FC = observer(function IncomingCallManager() {
	useMediaEngineVersion();
	const calls = CallState.getActiveCalls();
	const mockCall = MockIncomingCall.mockCall;
	const portalRoot = useIncomingCallPortalRoot();
	const currentUserId = Authentication.currentUserId;
	const [managerSnapshot, setManagerSnapshot] = useState(createIncomingCallManagerSnapshot);
	const [windowSize, setWindowSize] = useState<WindowSize>(() => getWindowSize());
	const [isWindowActive, setIsWindowActive] = useState<boolean>(() => {
		if (typeof document === 'undefined') return true;
		return !document.hidden && (typeof document.hasFocus !== 'function' || document.hasFocus());
	});
	const [basePosition, setBasePosition] = useState<Position>(() => {
		const stored = AppStorage.getJSON<Position>(INCOMING_CALL_OVERLAY_STORAGE_KEY);
		if (stored?.x != null && stored?.y != null) return stored;
		return getCenterPosition(getWindowSize());
	});
	const isInCurrentCall = useCallback(
		(channelId: string) => MediaEngine.connected && MediaEngine.channelId === channelId,
		[],
	);
	const isVoiceConnected = MediaEngine.connected;
	const isVoiceConnecting = MediaEngine.connecting;
	const handledByUserRef = useRef<Set<string>>(new Set());
	const previousRingingRef = useRef<Map<string, {channelId: string; messageId: string | null; callerName: string; iconUrl: string | null}>>(new Map());
	const {incomingCallIds, popoutModels, hasRingingCalls, backgroundNotifyModels} = useMemo(() => {
		const nextIds: Array<string> = [];
		const seenIds = new Set<string>();
		const models: Array<PopoutModel> = [];
		const bgModels: Array<{channelId: string; messageId: string | null; callerName: string; iconUrl: string | null}> = [];
		let hasRinging = false;
		for (const call of calls) {
			const isOwnOutgoing =
				CallInitiator.hasInitiated(call.channelId) ||
				isOutgoingCallFromAnyTab(call.channelId) ||
				Boolean(currentUserId && call.caller?.id === currentUserId);
			const isRingingForCurrentUser =
				Boolean(currentUserId && CallState.isUserPendingRinging(call.channelId, currentUserId)) &&
				!isInCurrentCall(call.channelId) &&
				!isOwnOutgoing;
			if (isRingingForCurrentUser) {
				hasRinging = true;
			}
			const shouldShow = isRingingForCurrentUser;
			if (!shouldShow) continue;
			const channel = Channels.getChannel(call.channelId) ?? null;
			const initiatorUserId = call.caller?.id ?? resolveInitiatorUserId(channel, call.ringing, currentUserId);
			const callerUser = initiatorUserId ? (Users.getUser(initiatorUserId) ?? null) : null;
			const callerName =
				call.caller?.name ||
				callerUser?.displayName ||
				(channel ? ChannelUtils.getDMDisplayName(channel) : '') ||
				'Someone';
			const iconUrl = callerUser
				? getUserNotificationAvatarURL({id: callerUser.id, avatar: callerUser.avatar}, 128)
				: null;
			if (seenIds.has(call.channelId)) continue;
			seenIds.add(call.channelId);
			nextIds.push(call.channelId);
			models.push({
				channelId: call.channelId,
				initiatorUserId,
			});
			bgModels.push({
				channelId: call.channelId,
				messageId: call.messageId,
				callerName,
				iconUrl,
			});
		}
		if (mockCall) {
			hasRinging = true;
			if (!seenIds.has(mockCall.channel.id)) {
				nextIds.push(mockCall.channel.id);
				models.push({
					channelId: mockCall.channel.id,
					initiatorUserId: mockCall.initiator.id,
					mockChannel: mockCall.channel,
					mockInitiator: mockCall.initiator,
				});
			}
		}
		return {
			incomingCallIds: nextIds,
			popoutModels: models,
			hasRingingCalls: hasRinging,
			backgroundNotifyModels: bgModels,
		};
	}, [calls, currentUserId, isInCurrentCall, mockCall]);
	const stableIncomingCallIds = useStableStringArray(incomingCallIds);
	useEffect(() => {
		setManagerSnapshot((snapshot) =>
			transitionIncomingCallManagerSnapshot(snapshot, {
				type: 'incomingCalls.update',
				signals: {
					incomingCallIds: stableIncomingCallIds,
					hasRingingCalls,
					isVoiceConnected,
					isVoiceConnecting,
				},
			}),
		);
	}, [hasRingingCalls, stableIncomingCallIds, isVoiceConnected, isVoiceConnecting]);
	const managerModel = selectIncomingCallManagerModel(managerSnapshot);
	useEffect(() => {
		const updateActive = () => {
			const active = !document.hidden && (typeof document.hasFocus !== 'function' || document.hasFocus());
			setIsWindowActive(active);
			if (active) {
				dismissNativeIncomingCall();
			}
		};
		if (hasSyncNativeDesktop()) {
			void getDesktopWindowActive().then((active) => {
				setIsWindowActive(active);
				if (active) dismissNativeIncomingCall();
			});
		}
		const unsubDesktop = subscribeDesktopWindowVisibility((active) => {
			setIsWindowActive(active);
			if (active) dismissNativeIncomingCall();
		});
		document.addEventListener('visibilitychange', updateActive);
		window.addEventListener('focus', updateActive);
		window.addEventListener('blur', updateActive);
		return () => {
			unsubDesktop();
			document.removeEventListener('visibilitychange', updateActive);
			window.removeEventListener('focus', updateActive);
			window.removeEventListener('blur', updateActive);
		};
	}, []);
	useEffect(() => {
		const handleResize = () => setWindowSize(getWindowSize());
		window.addEventListener('resize', handleResize);
		return () => window.removeEventListener('resize', handleResize);
	}, []);
	useEffect(() => {
		const clamped = clampPositionToWindow(basePosition, windowSize);
		if (clamped.x !== basePosition.x || clamped.y !== basePosition.y) {
			setBasePosition(clamped);
		}
	}, [basePosition, windowSize]);
	const incomingCallActive = Sound.isIncomingCallActive();
	const incomingRingEnabled = Sound.isSoundTypeEnabled(SoundType.IncomingRing);
	useEffect(() => {
		const command = resolveIncomingRingCommand({
			shouldPlayIncomingRing: managerModel.shouldPlayIncomingRing,
			ringSoundEnabled: incomingRingEnabled,
			ringActive: incomingCallActive,
		});
		if (command === 'start') {
			Sound.startIncomingRing();
		} else if (command === 'stop') {
			Sound.stopIncomingRing();
		}
	}, [managerModel.shouldPlayIncomingRing, incomingRingEnabled, incomingCallActive]);
	useEffect(() => () => Sound.stopIncomingRing(), []);
	useEffect(() => {
		return subscribeCallNotificationTabEvents((event) => {
			if (event.type === 'call-dismiss') {
				handledByUserRef.current.add(event.channelId);
				if (currentUserId) {
					CallState.clearPendingRinging(event.channelId, [currentUserId]);
				}
			}
		});
	}, [currentUserId]);
	useEffect(() => {
		const currentMap = new Map(backgroundNotifyModels.map((item) => [item.channelId, item]));
		const triggerBackgroundNotifications = () => {
			for (const item of backgroundNotifyModels) {
				void notifyIncomingCallBackground(item);
			}
		};
		triggerBackgroundNotifications();

		for (const [channelId, prevItem] of previousRingingRef.current.entries()) {
			if (currentMap.has(channelId)) continue;
			const wasHandledLocally = handledByUserRef.current.delete(channelId);
			const isConnectedToCall = isInCurrentCall(channelId);
			if (!wasHandledLocally && !isConnectedToCall) {
				broadcastCallDismiss(prevItem.channelId, prevItem.messageId);
				void notifyMissedCall(prevItem);
			} else {
				handledByUserRef.current.delete(channelId);
			}
		}
		for (const channelId of Array.from(handledByUserRef.current.values())) {
			if (!currentMap.has(channelId)) {
				handledByUserRef.current.delete(channelId);
			}
		}
		previousRingingRef.current = currentMap;

		if (backgroundNotifyModels.length === 0) {
			dismissNativeIncomingCall();
			return;
		}
		const onBackgroundChange = () => triggerBackgroundNotifications();
		document.addEventListener('visibilitychange', onBackgroundChange);
		window.addEventListener('blur', onBackgroundChange);
		window.addEventListener('focus', onBackgroundChange);
		return () => {
			document.removeEventListener('visibilitychange', onBackgroundChange);
			window.removeEventListener('blur', onBackgroundChange);
			window.removeEventListener('focus', onBackgroundChange);
		};
	}, [backgroundNotifyModels, isInCurrentCall]);
	const maxOverlayX = Math.max(0, windowSize.width - INCOMING_CALL_OVERLAY_WIDTH);
	const maxOverlayY = Math.max(0, windowSize.height - INCOMING_CALL_OVERLAY_HEIGHT);
	const clampedBasePosition = useMemo(
		() => clampPositionToWindow(basePosition, windowSize),
		[basePosition, windowSize],
	);
	const handleAccept = useCallback((channelId: string) => {
		handledByUserRef.current.add(channelId);
		if (MockIncomingCall.isMockCall(channelId)) {
			MockIncomingCall.clearMockCall();
			return;
		}
		CallCommands.joinCall(channelId);
	}, []);
	const handleReject = useCallback((channelId: string) => {
		handledByUserRef.current.add(channelId);
		if (MockIncomingCall.isMockCall(channelId)) {
			MockIncomingCall.clearMockCall();
			return;
		}
		CallCommands.rejectCall(channelId);
	}, []);
	const handleIgnore = useCallback((channelId: string) => {
		handledByUserRef.current.add(channelId);
		if (MockIncomingCall.isMockCall(channelId)) {
			MockIncomingCall.clearMockCall();
			return;
		}
		CallCommands.ignoreCall(channelId);
	}, []);
	useEffect(() => {
		return subscribeNativeCallActions((event) => {
			if (!event.callId) return;
			if (event.action === 'accept') {
				handleAccept(event.callId);
			} else if (event.action === 'decline') {
				handleReject(event.callId);
			}
		});
	}, [handleAccept, handleReject]);
	const handleDragEnd = useCallback(
		(x: number, y: number) => {
			const clamped = clampPositionToWindow({x, y}, windowSize);
			setBasePosition(clamped);
			AppStorage.setJSON(INCOMING_CALL_OVERLAY_STORAGE_KEY, clamped);
		},
		[windowSize],
	);
	const renderedCalls = useMemo(() => {
		const modelsById = new Map(popoutModels.map((m) => [m.channelId, m]));
		const activeCallId = managerModel.callQueue.find((channelId) => modelsById.has(channelId));
		if (!activeCallId) return [];
		const position = {
			x: clampNumber(clampedBasePosition.x, 0, maxOverlayX),
			y: clampNumber(clampedBasePosition.y, 0, maxOverlayY),
		};
		return [activeCallId].map((channelId) => {
			const model = modelsById.get(channelId);
			if (!model) return null;
			const channel = model.mockChannel ?? Channels.getChannel(channelId) ?? null;
			const storedInitiator =
				!model.mockInitiator && model.initiatorUserId ? (Users.getUser(model.initiatorUserId) ?? null) : null;
			const initiator = model.mockInitiator ?? storedInitiator;
			return (
				<IncomingCallUI
					key={channelId}
					channel={channel}
					initiator={initiator}
					initialX={position.x}
					initialY={position.y}
					maxX={maxOverlayX}
					maxY={maxOverlayY}
					onAccept={() => handleAccept(channelId)}
					onReject={() => handleReject(channelId)}
					onIgnore={() => handleIgnore(channelId)}
					onDragEnd={handleDragEnd}
					data-flx="voice.incoming-call-manager.rendered-calls.incoming-call-ui"
				/>
			);
		});
	}, [
		managerModel.callQueue,
		popoutModels,
		handleAccept,
		handleReject,
		handleIgnore,
		handleDragEnd,
		clampedBasePosition.x,
		clampedBasePosition.y,
		maxOverlayX,
		maxOverlayY,
	]);
	// On standalone desktop, hide the in-app frosted-glass popup while minimized/unfocused so only the yellow native popup shows.
	if (hasSyncNativeDesktop() && !isWindowActive) return null;
	if (renderedCalls.length === 0 || !portalRoot) return null;
	return createPortal(
		<AnimatePresence data-flx="voice.incoming-call-manager.animate-presence">{renderedCalls}</AnimatePresence>,
		portalRoot,
	);
});
