// SPDX-License-Identifier: AGPL-3.0-or-later

import {Routes} from '@app/app/Routes';
import {UserSettingsModal} from '@app/features/app/components/dialogs/LoadableSettingsModals';
import SyncNotificationsStore, {
	getSyncNotificationActionLabel,
	navigateForSyncNotification,
	type DynamicIslandPositionPreset,
	type SyncInboxNotification,
} from '@app/features/app/state/SyncNotificationsStore';
import Authentication from '@app/features/auth/state/Authentication';
import * as VoiceStateCommands from '@app/features/devtools/commands/VoiceStateCommands';
import * as InboxCommands from '@app/features/inbox/commands/InboxCommands';
import {SyncInboxUpdatesContent} from '@app/features/messaging/components/popouts/SyncInboxUpdatesContent';
import * as Modal from '@app/features/app/components/dialogs/Modal';
import {CloudUpload} from '@app/features/messaging/upload/CloudUpload';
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
import * as ModalCommands from '@app/features/ui/commands/ModalCommands';
import {modal} from '@app/features/ui/commands/ModalCommands';
import MediaEngine from '@app/features/voice/engine/MediaEngineFacade';
import styles from '@app/features/voice/components/SyncFloatingCallPill.module.css';
import {useConnectedVoiceSession} from '@app/features/voice/hooks/useConnectedVoiceSession';
import CallState from '@app/features/voice/state/CallState';
import {ChannelTypes} from '@fluxer/constants/src/ChannelConstants';
import {
	BellIcon,
	GearSixIcon,
	GiftIcon,
	MegaphoneIcon,
	MicrophoneIcon,
	MicrophoneSlashIcon,
	PhoneDisconnectIcon,
	PhoneIncomingIcon,
	ShieldWarningIcon,
	UploadSimpleIcon,
	WarningIcon,
	XIcon,
} from '@phosphor-icons/react';
import {clsx} from 'clsx';
import {observer} from 'mobx-react-lite';
import {
	type CSSProperties,
	type KeyboardEvent as ReactKeyboardEvent,
	type PointerEvent as ReactPointerEvent,
	useCallback,
	useEffect,
	useMemo,
	useRef,
	useState,
} from 'react';

const EDGE_MARGIN_PX = 12;
const DRAG_THRESHOLD_PX = 6;
const SNAP_DISTANCE_PX = 28;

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
 * Privacy-safe short title for the collapsed pill.
 * Never exposes sensitive moderation details until expanded or opened in Inbox.
 */
function getSafeCollapsedAdminTitle(notif: SyncInboxNotification): string {
	if (notif.type === 'warning') return 'Account Notice';
	if (notif.type === 'security') return 'Security Alert';
	if (notif.type === 'gift') return 'Gift Received';
	if (notif.type === 'community_update') return 'Community Update';
	return 'SYNC Update';
}

function AdminBadgeIcon({type}: {type: SyncInboxNotification['type']}) {
	if (type === 'gift') return <GiftIcon size={14} weight="fill" aria-hidden="true" />;
	if (type === 'warning') return <WarningIcon size={14} weight="fill" aria-hidden="true" />;
	if (type === 'security') return <ShieldWarningIcon size={14} weight="fill" aria-hidden="true" />;
	if (type === 'community_update') return <MegaphoneIcon size={14} weight="fill" aria-hidden="true" />;
	return <BellIcon size={14} weight="fill" aria-hidden="true" />;
}

function getPresetPositionStyle(preset: DynamicIslandPositionPreset): CSSProperties {
	const safeTop = 'calc(var(--sync-safe-top, env(safe-area-inset-top, 0px)) + 0.6rem)';
	const safeBottom = 'calc(var(--sync-safe-bottom, env(safe-area-inset-bottom, 0px)) + 4.4rem)';
	switch (preset) {
		case 'top-left':
			return {top: safeTop, left: `${EDGE_MARGIN_PX}px`};
		case 'top-right':
			return {top: safeTop, right: `${EDGE_MARGIN_PX}px`};
		case 'bottom-left':
			return {bottom: safeBottom, left: `${EDGE_MARGIN_PX}px`};
		case 'bottom-right':
			return {bottom: safeBottom, right: `${EDGE_MARGIN_PX}px`};
		case 'bottom-center':
			return {bottom: safeBottom, left: '50%', transform: 'translateX(-50%)'};
		case 'top-center':
		default:
			return {top: safeTop, left: '50%', transform: 'translateX(-50%)'};
	}
}

/**
 * Upgraded SYNC Dynamic Island floating activity hub (reuses existing SyncFloatingCallPill — no duplicate component).
 * Supports real activities: incoming calls, active voice/DM calls, real file uploads,
 * temporary admin/system updates (Inbox stays the source of truth), and unread indicators.
 * Syncs position, appearance, timing, and activity toggles to the user's SYNC account.
 */
export const SyncFloatingCallPill = observer(() => {
	const userId = Authentication.isAuthenticated ? Authentication.currentUserId : null;
	const {prefs} = SyncNotificationsStore;
	const {channel, guild, isConnected} = useConnectedVoiceSession();
	const voiceState = MediaEngine.getCurrentUserVoiceState();
	const isMuted = Boolean(voiceState?.self_mute || voiceState?.mute || voiceState?.self_deaf);
	const isSpeaking = Boolean((voiceState as {speaking?: boolean} | null)?.speaking);

	const [expanded, setExpanded] = useState(false);
	const [elapsedSeconds, setElapsedSeconds] = useState(0);
	const [uploadSummary, setUploadSummary] = useState(() => CloudUpload.getActiveUploadsSummary());
	const [viewport, setViewport] = useState(() => ({
		w: typeof window !== 'undefined' ? window.innerWidth : 1280,
		h: typeof window !== 'undefined' ? window.innerHeight : 720,
	}));
	const [dragging, setDragging] = useState(false);
	const [dragCoords, setDragCoords] = useState<{x: number; y: number} | null>(null);
	const [activeTempNotif, setActiveTempNotif] = useState<SyncInboxNotification | null>(null);

	const rootRef = useRef<HTMLElement | null>(null);
	const callStartedAtRef = useRef<number | null>(null);
	const activeCallIdRef = useRef<string | null>(null);
	const dragOriginRef = useRef<{pointerId: number; startX: number; startY: number; rectLeft: number; rectTop: number; moved: boolean} | null>(null);
	const suppressClickRef = useRef(false);
	const autoCollapseTimerRef = useRef<number | null>(null);
	const tempNotifTimerRef = useRef<number | null>(null);

	// Ensure shared notifications & synced prefs store runs while authenticated
	useEffect(() => {
		if (userId) {
			SyncNotificationsStore.startForUser(userId);
		}
	}, [userId]);

	// Subscribe to real CloudUpload progress events (zero polling)
	useEffect(() => {
		return CloudUpload.subscribeActiveUploads(() => {
			setUploadSummary(CloudUpload.getActiveUploadsSummary());
		});
	}, []);

	// Track viewport & visualViewport (for mobile keyboard-open offsets) for safe edge clamping
	const [keyboardInset, setKeyboardInset] = useState(0);
	useEffect(() => {
		if (typeof window === 'undefined') return;
		const vv = window.visualViewport;
		const onResize = () => {
			const w = vv ? Math.round(vv.width) : window.innerWidth;
			const h = vv ? Math.round(vv.height) : window.innerHeight;
			setViewport({w, h});
			const kb = vv ? Math.max(0, Math.round(window.innerHeight - vv.height - vv.offsetTop)) : 0;
			setKeyboardInset(kb);
		};
		onResize();
		window.addEventListener('resize', onResize, {passive: true});
		vv?.addEventListener('resize', onResize, {passive: true});
		vv?.addEventListener('scroll', onResize, {passive: true});
		return () => {
			window.removeEventListener('resize', onResize);
			vv?.removeEventListener('resize', onResize);
			vv?.removeEventListener('scroll', onResize);
		};
	}, []);

	// Detect real incoming ringing calls from CallState (reactive inside observer())
	let incomingCall: ReturnType<typeof CallState.getActiveCalls>[number] | null = null;
	if (userId && prefs.activities.incomingCalls) {
		for (const call of CallState.getActiveCalls()) {
			if (CallState.isUserPendingRinging(call.channelId, userId)) {
				incomingCall = call;
				break;
			}
		}
	}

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

	// Live call timer & native Android/Windows bridge sync
	useEffect(() => {
		if (!isConnected || !channel) {
			if (activeCallIdRef.current) {
				syncNativeCallEnd(activeCallIdRef.current);
				activeCallIdRef.current = null;
			}
			callStartedAtRef.current = null;
			setElapsedSeconds(0);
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

	// Pull eligible unseen admin/system notification temporarily into Dynamic Island
	const candidateTempNotif = SyncNotificationsStore.nextIslandNotification;
	useEffect(() => {
		if (!candidateTempNotif) return;
		if (activeTempNotif?.id === candidateTempNotif.id) return;
		SyncNotificationsStore.markIslandSeen(candidateTempNotif.id);
		setActiveTempNotif(candidateTempNotif);
	}, [candidateTempNotif, activeTempNotif?.id]);

	// Auto-expire temporary notification after configured duration (unless user expanded it)
	useEffect(() => {
		if (tempNotifTimerRef.current !== null) {
			window.clearTimeout(tempNotifTimerRef.current);
			tempNotifTimerRef.current = null;
		}
		if (!activeTempNotif || expanded) return;
		tempNotifTimerRef.current = window.setTimeout(() => {
			setActiveTempNotif(null);
			tempNotifTimerRef.current = null;
		}, Math.max(3, prefs.tempDurationSeconds) * 1000);
		return () => {
			if (tempNotifTimerRef.current !== null) {
				window.clearTimeout(tempNotifTimerRef.current);
				tempNotifTimerRef.current = null;
			}
		};
	}, [activeTempNotif, expanded, prefs.tempDurationSeconds]);

	// Auto-collapse expanded pill after configured inactivity delay
	useEffect(() => {
		if (autoCollapseTimerRef.current !== null) {
			window.clearTimeout(autoCollapseTimerRef.current);
			autoCollapseTimerRef.current = null;
		}
		if (!expanded || prefs.autoCollapseSeconds <= 0) return;
		autoCollapseTimerRef.current = window.setTimeout(() => {
			setExpanded(false);
			autoCollapseTimerRef.current = null;
		}, prefs.autoCollapseSeconds * 1000);
		return () => {
			if (autoCollapseTimerRef.current !== null) {
				window.clearTimeout(autoCollapseTimerRef.current);
				autoCollapseTimerRef.current = null;
			}
		};
	}, [expanded, prefs.autoCollapseSeconds]);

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

	const handleOpenSettings = useCallback(() => {
		syncHaptic('light');
		setExpanded(false);
		ModalCommands.push(
			modal(
				() => <UserSettingsModal initialTab="dynamic_island" data-flx="voice.dynamic-island.settings-modal" />,
				'user-settings',
			),
		);
	}, []);

	const handleOpenInboxUpdates = useCallback(() => {
		syncHaptic('light');
		setExpanded(false);
		InboxCommands.setTab('syncUpdates');
		ModalCommands.push(
			modal(
				() => (
					<Modal.Root size="medium" centered data-flx="voice.dynamic-island.inbox-updates-modal">
						<Modal.Header title="Official SYNC Updates" />
						<Modal.Content>
							<SyncInboxUpdatesContent />
						</Modal.Content>
					</Modal.Root>
				),
			),
		);
	}, []);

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

	// Determine active activity by real priority
	const showActiveCall =
		Boolean(prefs.activities.calls && isConnected && channel && Navigation.channelId !== channel.id);
	const showIncomingCall = Boolean(incomingCall && !showActiveCall);
	const showUpload = Boolean(prefs.activities.uploads && uploadSummary);
	const showTempAdmin = Boolean(prefs.activities.adminUpdates && activeTempNotif);
	const unreadCount = SyncNotificationsStore.unreadCount;
	const showUnread = Boolean(prefs.activities.unreads && unreadCount > 0);

	const mode: 'incoming' | 'call' | 'upload' | 'admin' | 'unread' | null = showIncomingCall
		? 'incoming'
		: showActiveCall
			? 'call'
			: showUpload
				? 'upload'
				: showTempAdmin
					? 'admin'
					: showUnread
						? 'unread'
						: null;

	// Drag-and-drop with edge snapping & viewport clamping
	const clampCoords = useCallback(
		(rawX: number, rawY: number) => {
			const el = rootRef.current;
			const rectW = el?.offsetWidth || 240;
			const rectH = el?.offsetHeight || 44;
			const maxX = Math.max(EDGE_MARGIN_PX, viewport.w - rectW - EDGE_MARGIN_PX);
			const maxY = Math.max(EDGE_MARGIN_PX, viewport.h - rectH - EDGE_MARGIN_PX);
			return {
				x: Math.max(EDGE_MARGIN_PX, Math.min(maxX, rawX)),
				y: Math.max(EDGE_MARGIN_PX, Math.min(maxY, rawY)),
			};
		},
		[viewport.w, viewport.h],
	);

	const onPointerDown = useCallback((e: ReactPointerEvent<HTMLButtonElement>) => {
		if (e.button !== 0 && e.pointerType === 'mouse') return;
		const el = rootRef.current;
		if (!el) return;
		const rect = el.getBoundingClientRect();
		dragOriginRef.current = {
			pointerId: e.pointerId,
			startX: e.clientX,
			startY: e.clientY,
			rectLeft: rect.left,
			rectTop: rect.top,
			moved: false,
		};
		try {
			e.currentTarget.setPointerCapture(e.pointerId);
		} catch {
			// Ignore synthetic event errors
		}
	}, []);

	const onPointerMove = useCallback(
		(e: ReactPointerEvent<HTMLButtonElement>) => {
			const origin = dragOriginRef.current;
			if (!origin || origin.pointerId !== e.pointerId) return;
			const dx = e.clientX - origin.startX;
			const dy = e.clientY - origin.startY;
			if (!origin.moved && Math.hypot(dx, dy) < DRAG_THRESHOLD_PX) return;
			if (!origin.moved) {
				origin.moved = true;
				setDragging(true);
			}
			setDragCoords(clampCoords(origin.rectLeft + dx, origin.rectTop + dy));
		},
		[clampCoords],
	);

	const finishDrag = useCallback(
		(e: ReactPointerEvent<HTMLButtonElement>) => {
			const origin = dragOriginRef.current;
			if (!origin || origin.pointerId !== e.pointerId) return;
			dragOriginRef.current = null;
			if (!origin.moved) return;

			suppressClickRef.current = true;
			window.setTimeout(() => {
				suppressClickRef.current = false;
			}, 40);
			setDragging(false);

			const el = rootRef.current;
			const rectW = el?.offsetWidth || 240;
			const rectH = el?.offsetHeight || 44;
			const rawX = origin.rectLeft + (e.clientX - origin.startX);
			const rawY = origin.rectTop + (e.clientY - origin.startY);
			let {x, y} = clampCoords(rawX, rawY);

			// Soft snap to nearest edge or horizontal center
			const centerDist = Math.abs(x + rectW / 2 - viewport.w / 2);
			if (centerDist <= SNAP_DISTANCE_PX) x = (viewport.w - rectW) / 2;
			else if (x <= EDGE_MARGIN_PX + SNAP_DISTANCE_PX) x = EDGE_MARGIN_PX;
			else if (x >= viewport.w - rectW - EDGE_MARGIN_PX - SNAP_DISTANCE_PX) x = viewport.w - rectW - EDGE_MARGIN_PX;

			if (y <= EDGE_MARGIN_PX + SNAP_DISTANCE_PX) y = EDGE_MARGIN_PX;
			else if (y >= viewport.h - rectH - EDGE_MARGIN_PX - SNAP_DISTANCE_PX) y = viewport.h - rectH - EDGE_MARGIN_PX;

			setDragCoords(null);
			const normX = (x + rectW / 2) / Math.max(1, viewport.w);
			const normY = (y + rectH / 2) / Math.max(1, viewport.h);
			void SyncNotificationsStore.updatePreferences({
				positionPreset: 'custom',
				customX: normX,
				customY: normY,
			});
		},
		[clampCoords, viewport.w, viewport.h],
	);

	const onSummaryKeyDown = useCallback(
		(e: ReactKeyboardEvent<HTMLButtonElement>) => {
			if (!e.shiftKey) return;
			const step = 0.04;
			let curX = prefs.positionPreset === 'custom' && prefs.customX !== null ? prefs.customX : 0.5;
			let curY = prefs.positionPreset === 'custom' && prefs.customY !== null ? prefs.customY : 0.05;
			if (e.key === 'ArrowLeft') curX -= step;
			else if (e.key === 'ArrowRight') curX += step;
			else if (e.key === 'ArrowUp') curY -= step;
			else if (e.key === 'ArrowDown') curY += step;
			else return;
			e.preventDefault();
			void SyncNotificationsStore.updatePreferences({
				positionPreset: 'custom',
				customX: Math.max(0.05, Math.min(0.95, curX)),
				customY: Math.max(0.03, Math.min(0.92, curY)),
			});
		},
		[prefs.positionPreset, prefs.customX, prefs.customY],
	);

	if (!prefs.enabled || !mode) {
		return null;
	}

	const isNarrowMobile = viewport.w <= 640;
	const elWidth = rootRef.current?.offsetWidth || (expanded ? Math.min(viewport.w - 20, 352) : 240);
	const elHeight = rootRef.current?.offsetHeight || 44;
	const safeBottomPresetStyle =
		keyboardInset > 0
			? `calc(${keyboardInset}px + var(--sync-safe-bottom, env(safe-area-inset-bottom, 0px)) + 0.75rem)`
			: undefined;

	const positionStyle: CSSProperties = dragCoords
		? {left: `${dragCoords.x}px`, top: `${dragCoords.y}px`, scale: '1.02'}
		: prefs.positionPreset === 'custom' && prefs.customX !== null && prefs.customY !== null
			? isNarrowMobile && expanded
				? {
						left: '50%',
						transform: 'translateX(-50%)',
						top: `${Math.max(
							EDGE_MARGIN_PX,
							Math.min(viewport.h - elHeight - EDGE_MARGIN_PX, Math.round(prefs.customY * viewport.h - elHeight / 2)),
						)}px`,
					}
				: {
						left: `${Math.max(
							EDGE_MARGIN_PX,
							Math.min(viewport.w - elWidth - EDGE_MARGIN_PX, Math.round(prefs.customX * viewport.w - elWidth / 2)),
						)}px`,
						top: `${Math.max(
							EDGE_MARGIN_PX,
							Math.min(viewport.h - elHeight - EDGE_MARGIN_PX, Math.round(prefs.customY * viewport.h - elHeight / 2)),
						)}px`,
					}
			: {
					...getPresetPositionStyle(prefs.positionPreset),
					...(safeBottomPresetStyle && prefs.positionPreset.startsWith('bottom')
						? {bottom: safeBottomPresetStyle}
						: {}),
				};

	const animClass =
		prefs.animationIntensity === 'off'
			? styles.animOff
			: prefs.animationIntensity === 'subtle'
				? styles.animSubtle
				: styles.animSmooth;

	return (
		<aside
			ref={rootRef}
			style={positionStyle}
			className={clsx(
				styles.root,
				animClass,
				dragging && styles.rootDragging,
				expanded && styles.rootExpanded,
				!expanded && prefs.collapsedStyle === 'compact' && styles.rootCompact,
				!expanded && prefs.collapsedStyle === 'minimal' && styles.rootMinimal,
			)}
			aria-label="SYNC Dynamic Island"
			data-flx="voice.sync-floating-call-pill"
		>
			<button
				type="button"
				className={styles.summary}
				aria-expanded={expanded}
				title="Click to expand · Drag to move · Shift+Arrows to reposition"
				onPointerDown={onPointerDown}
				onPointerMove={onPointerMove}
				onPointerUp={finishDrag}
				onPointerCancel={finishDrag}
				onKeyDown={onSummaryKeyDown}
				onClick={() => {
					if (suppressClickRef.current) return;
					syncHaptic('light');
					setExpanded((prev) => !prev);
				}}
			>
				{mode === 'call' && (
					<>
						<span className={clsx(styles.badge, styles.badgeCall)} aria-hidden="true">
							{initials}
						</span>
						<span className={styles.meta}>
							{prefs.collapsedStyle !== 'minimal' && <span className={styles.title}>{callLabel}</span>}
							<span className={styles.subtitle}>
								<span>{formatElapsed(elapsedSeconds)}</span>
								{prefs.collapsedStyle === 'pill' && (
									<span>{isMuted ? 'Muted' : isSpeaking ? 'Speaking' : 'In Call'}</span>
								)}
							</span>
						</span>
						<span className={clsx(styles.wave, isSpeaking && !isMuted && styles.waveSpeaking)} aria-hidden="true">
							<span />
							<span />
							<span />
						</span>
					</>
				)}

				{mode === 'incoming' && incomingCall && (
					<>
						<span className={clsx(styles.badge, styles.badgeIncoming)} aria-hidden="true">
							<PhoneIncomingIcon size={14} weight="fill" />
						</span>
						<span className={styles.meta}>
							<span className={styles.title}>Incoming call</span>
							{prefs.collapsedStyle !== 'minimal' && (
								<span className={styles.subtitle}>Tap to jump to call</span>
							)}
						</span>
					</>
				)}

				{mode === 'upload' && uploadSummary && (
					<>
						<span className={clsx(styles.badge, styles.badgeUpload)} aria-hidden="true">
							<UploadSimpleIcon size={14} weight="bold" />
						</span>
						<span className={styles.meta}>
							<span className={styles.title}>
								{uploadSummary.count > 1 ? `Uploading ${uploadSummary.count} files` : uploadSummary.filename}
							</span>
							<span className={styles.subtitle}>
								{uploadSummary.progress !== null ? `${uploadSummary.progress}%` : 'Uploading…'}
							</span>
						</span>
					</>
				)}

				{mode === 'admin' && activeTempNotif && (
					<>
						<span
							className={clsx(
								styles.badge,
								activeTempNotif.type === 'gift'
									? styles.badgeGift
									: activeTempNotif.type === 'warning'
										? styles.badgeWarning
										: activeTempNotif.type === 'security'
											? styles.badgeSecurity
											: styles.badgeCommunity,
							)}
							aria-hidden="true"
						>
							<AdminBadgeIcon type={activeTempNotif.type} />
						</span>
						<span className={styles.meta}>
							{/* Privacy rule: collapsed pill never exposes sensitive moderation details */}
							<span className={styles.title}>{getSafeCollapsedAdminTitle(activeTempNotif)}</span>
							{prefs.collapsedStyle === 'pill' && (
								<span className={styles.subtitle}>Expand to view</span>
							)}
						</span>
					</>
				)}

				{mode === 'unread' && (
					<>
						<span className={styles.badge} aria-hidden="true">
							<BellIcon size={14} weight="fill" />
						</span>
						<span className={styles.meta}>
							<span className={styles.title}>
								{prefs.collapsedStyle === 'minimal' ? `${unreadCount} new` : 'SYNC Updates'}
							</span>
							{prefs.collapsedStyle !== 'minimal' && (
								<span className={styles.subtitle}>{unreadCount} unread in Inbox</span>
							)}
						</span>
						<span className={styles.miniBadge}>{unreadCount}</span>
					</>
				)}
			</button>

			{expanded && (
				<div className={styles.expandedPanel}>
					{mode === 'call' && (
						<div className={styles.actionsRow}>
							<button
								type="button"
								className={clsx(styles.actionBtn, isMuted && styles.actionBtnMuted)}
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
							<button
								type="button"
								className={clsx(styles.actionBtn, styles.iconActionBtn)}
								aria-label="Dynamic Island settings"
								onClick={handleOpenSettings}
							>
								<GearSixIcon size={14} weight="bold" />
							</button>
						</div>
					)}

					{mode === 'incoming' && incomingCall && (
						<div className={styles.actionsRow}>
							<button
								type="button"
								className={clsx(styles.actionBtn, styles.actionBtnPrimary)}
								onClick={() => {
									setExpanded(false);
									RouterUtils.transitionTo(Routes.dmChannel(incomingCall.channelId));
								}}
							>
								<PhoneIncomingIcon size={14} weight="bold" />
								<span>Open Call</span>
							</button>
							<button
								type="button"
								className={clsx(styles.actionBtn, styles.iconActionBtn)}
								aria-label="Dynamic Island settings"
								onClick={handleOpenSettings}
							>
								<GearSixIcon size={14} weight="bold" />
							</button>
						</div>
					)}

					{mode === 'upload' && uploadSummary && (
						<>
							<div className={styles.progressTrack} role="progressbar" aria-valuenow={uploadSummary.progress ?? undefined}>
								{uploadSummary.progress !== null ? (
									<div className={styles.progressFill} style={{width: `${uploadSummary.progress}%`}} />
								) : (
									<div className={styles.progressIndeterminate} />
								)}
							</div>
							<p className={styles.detailText}>
								{uploadSummary.filename}
								{uploadSummary.count > 1 ? ` and ${uploadSummary.count - 1} more` : ''}
							</p>
						</>
					)}

					{mode === 'admin' && activeTempNotif && (
						<>
							<p className={styles.detailText}>
								<strong>{activeTempNotif.title}</strong> — {activeTempNotif.body}
							</p>
							<div className={styles.actionsRow}>
								{getSyncNotificationActionLabel(activeTempNotif) && (
									<button
										type="button"
										className={clsx(styles.actionBtn, styles.actionBtnPrimary)}
										onClick={() => {
											const n = activeTempNotif;
											setActiveTempNotif(null);
											setExpanded(false);
											void SyncNotificationsStore.markRead(n.id);
											navigateForSyncNotification(n);
										}}
									>
										{getSyncNotificationActionLabel(activeTempNotif)}
									</button>
								)}
								<button
									type="button"
									className={styles.actionBtn}
									onClick={() => {
										const id = activeTempNotif.id;
										setActiveTempNotif(null);
										setExpanded(false);
										void SyncNotificationsStore.markRead(id);
									}}
								>
									Mark read
								</button>
								<button
									type="button"
									className={clsx(styles.actionBtn, styles.iconActionBtn)}
									aria-label="Dismiss update"
									onClick={() => {
										setActiveTempNotif(null);
										setExpanded(false);
									}}
								>
									<XIcon size={14} weight="bold" />
								</button>
							</div>
						</>
					)}

					{mode === 'unread' && (
						<div className={styles.actionsRow}>
							<button
								type="button"
								className={clsx(styles.actionBtn, styles.actionBtnPrimary)}
								onClick={() => {
									void SyncNotificationsStore.refreshNotifications();
									handleOpenInboxUpdates();
								}}
							>
								<span>View Updates ({unreadCount})</span>
							</button>
							<button
								type="button"
								className={styles.actionBtn}
								onClick={() => {
									setExpanded(false);
									void SyncNotificationsStore.markRead();
								}}
							>
								Mark read
							</button>
							<button
								type="button"
								className={clsx(styles.actionBtn, styles.iconActionBtn)}
								aria-label="Dynamic Island settings"
								onClick={handleOpenSettings}
							>
								<GearSixIcon size={14} weight="bold" />
							</button>
						</div>
					)}
				</div>
			)}
		</aside>
	);
});
