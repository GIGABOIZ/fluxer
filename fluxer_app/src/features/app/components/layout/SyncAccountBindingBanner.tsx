// SPDX-License-Identifier: AGPL-3.0-or-later

import {Routes} from '@app/app/Routes';
import {UserSettingsModal} from '@app/features/app/components/dialogs/LoadableSettingsModals';
import styles from '@app/features/app/components/layout/SyncAccountBindingBanner.module.css';
import Authentication from '@app/features/auth/state/Authentication';
import {
	dismissBindingReminder,
	fetchBindingReminderState,
} from '@app/features/auth/utils/SyncAccountRecoveryClient';
import * as RouterUtils from '@app/features/navigation/utils/RouterUtils';
import SessionManager from '@app/features/platform/state/AuthSession';
import * as ModalCommands from '@app/features/ui/commands/ModalCommands';
import {modal} from '@app/features/ui/commands/ModalCommands';
import {LinkedDevicesManagementModal} from '@app/features/user/components/modals/tabs/DevicesTab';
import {
	BellIcon,
	CheckIcon,
	GiftIcon,
	MegaphoneIcon,
	ShieldCheckIcon,
	ShieldWarningIcon,
	WarningIcon,
	XIcon,
} from '@phosphor-icons/react';
import {clsx} from 'clsx';
import {observer} from 'mobx-react-lite';
import {type PointerEvent, useCallback, useEffect, useMemo, useRef, useState} from 'react';

interface SyncInboxNotification {
	id: string;
	type: 'gift' | 'warning' | 'community_update' | 'security' | 'system';
	title: string;
	body: string;
	itemId?: string | null;
	submissionId?: string | null;
	actionUrl?: string | null;
	read: boolean;
	createdAt: string;
}

const POLL_INTERVAL_MS = 25_000;
const SWIPE_DISMISS_THRESHOLD_PX = 88;
const EXIT_ANIM_MS = 180;

const checkedUserIds = new Set<string>();
let handledOAuthReturn = false;

function formatRelativeTime(iso: string): string {
	const ts = Date.parse(iso);
	if (!Number.isFinite(ts)) return '';
	const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
	if (diffSec < 45) return 'Just now';
	if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
	if (diffSec < 86_400) return `${Math.floor(diffSec / 3600)}h ago`;
	if (diffSec < 604_800) return `${Math.floor(diffSec / 86_400)}d ago`;
	return new Date(ts).toLocaleDateString();
}

function getActionLabel(notif: SyncInboxNotification): string | null {
	const url = notif.actionUrl ?? '';
	if (url === 'sync://settings/devices' || notif.type === 'security') return 'Review devices';
	if (url === 'sync://communities' || notif.type === 'community_update') return 'View Communities';
	if (url === 'sync://settings/profile' || notif.type === 'gift') return 'Open profile';
	if (url === 'sync://settings/connections') return 'Connections';
	if (url === 'sync://settings/account') return 'Account settings';
	return null;
}

function NotificationIcon({type}: {type: SyncInboxNotification['type']}) {
	if (type === 'gift') {
		return (
			<span className={clsx(styles.iconWrap, styles.iconGift)} aria-hidden="true">
				<GiftIcon size={16} weight="fill" />
			</span>
		);
	}
	if (type === 'warning') {
		return (
			<span className={clsx(styles.iconWrap, styles.iconWarning)} aria-hidden="true">
				<WarningIcon size={16} weight="fill" />
			</span>
		);
	}
	if (type === 'security') {
		return (
			<span className={clsx(styles.iconWrap, styles.iconSecurity)} aria-hidden="true">
				<ShieldWarningIcon size={16} weight="fill" />
			</span>
		);
	}
	if (type === 'community_update') {
		return (
			<span className={clsx(styles.iconWrap, styles.iconCommunity)} aria-hidden="true">
				<MegaphoneIcon size={16} weight="fill" />
			</span>
		);
	}
	return (
		<span className={styles.iconWrap} aria-hidden="true">
			<BellIcon size={16} weight="fill" />
		</span>
	);
}

function getCardToneClass(type: SyncInboxNotification['type'], drawer = false): string {
	if (type === 'warning') return drawer ? styles.drawerItemWarning : styles.notifCardWarning;
	if (type === 'security') return drawer ? styles.drawerItemSecurity : styles.notifCardSecurity;
	if (type === 'gift') return drawer ? styles.drawerItemGift : styles.notifCardGift;
	return '';
}

/**
 * Native SYNC notification dock (gifts, moderation warnings, community updates, security alerts)
 * + one-time account recovery reminder + OAuth/OpenID return handler.
 * Uses SYNC's native design system tokens instead of the Admin Portal theme.
 */
export const SyncAccountBindingBanner = observer(() => {
	const userId = Authentication.isAuthenticated ? Authentication.currentUserId : null;
	const [visible, setVisible] = useState(false);
	const [dismissingReminder, setDismissingReminder] = useState(false);

	const [notifications, setNotifications] = useState<Array<SyncInboxNotification>>([]);
	const [toastHiddenIds, setToastHiddenIds] = useState<Set<string>>(() => new Set());
	const [exitingToastId, setExitingToastId] = useState<string | null>(null);
	const [drawerOpen, setDrawerOpen] = useState(false);
	const [dragOffsetX, setDragOffsetX] = useState(0);
	const dragStartXRef = useRef<number | null>(null);
	const dragPointerIdRef = useRef<number | null>(null);
	const fetchInFlightRef = useRef(false);

	const fetchNotifications = useCallback(async (signal?: AbortSignal) => {
		const token = SessionManager.token;
		if (!userId || !token || fetchInFlightRef.current) return;
		fetchInFlightRef.current = true;
		try {
			const res = await fetch('/api/v1/sync/notifications/me', {
				method: 'GET',
				headers: {Authorization: token, Accept: 'application/json'},
				signal,
			});
			if (!res.ok) return;
			const data = (await res.json()) as {notifications?: Array<SyncInboxNotification>};
			if (Array.isArray(data.notifications)) {
				setNotifications(data.notifications);
			}
		} catch {
			// Ignore transient poll errors / aborts
		} finally {
			fetchInFlightRef.current = false;
		}
	}, [userId]);

	// Reset local notification state when account switches
	useEffect(() => {
		setNotifications([]);
		setToastHiddenIds(new Set());
		setExitingToastId(null);
		setDrawerOpen(false);
		setDragOffsetX(0);
	}, [userId]);

	// Initial fetch + periodic visibility-aware real-time refresh
	useEffect(() => {
		if (!userId || !SessionManager.token) return;
		const controller = new AbortController();
		void fetchNotifications(controller.signal);

		const onFocusOrVisible = () => {
			if (document.visibilityState === 'visible') {
				void fetchNotifications();
			}
		};
		const timer = window.setInterval(() => {
			if (document.visibilityState === 'visible') {
				void fetchNotifications();
			}
		}, POLL_INTERVAL_MS);

		window.addEventListener('focus', onFocusOrVisible);
		document.addEventListener('visibilitychange', onFocusOrVisible);
		return () => {
			controller.abort();
			window.clearInterval(timer);
			window.removeEventListener('focus', onFocusOrVisible);
			document.removeEventListener('visibilitychange', onFocusOrVisible);
		};
	}, [userId, fetchNotifications]);

	useEffect(() => {
		if (!userId || handledOAuthReturn || typeof window === 'undefined') return;
		const url = new URL(window.location.href);
		if (url.searchParams.get('sync_settings') === 'connections') {
			handledOAuthReturn = true;
			ModalCommands.push(
				modal(
					() => (
						<UserSettingsModal
							initialTab="linked_accounts"
							data-flx="app.sync-integrations-return.user-settings-modal"
						/>
					),
					'user-settings',
				),
			);
		}
	}, [userId]);

	useEffect(() => {
		if (!userId || checkedUserIds.has(userId)) {
			setVisible(false);
			return;
		}
		checkedUserIds.add(userId);
		let cancelled = false;
		void fetchBindingReminderState().then((res) => {
			if (cancelled || !res.ok) return;
			if (res.data.eligible) setVisible(true);
		});
		return () => {
			cancelled = true;
		};
	}, [userId]);

	const markRead = useCallback(async (notificationId?: string) => {
		const token = SessionManager.token;
		if (!token) return;
		setNotifications((prev) =>
			prev.map((n) => (!notificationId || n.id === notificationId ? {...n, read: true} : n)),
		);
		await fetch('/api/v1/sync/notifications/read', {
			method: 'POST',
			headers: {Authorization: token, 'Content-Type': 'application/json'},
			body: JSON.stringify(notificationId ? {notification_id: notificationId} : {}),
		}).catch(() => undefined);
	}, []);

	const dismissNotification = useCallback(async (notificationId: string) => {
		const token = SessionManager.token;
		setNotifications((prev) => prev.filter((n) => n.id !== notificationId));
		setToastHiddenIds((prev) => {
			const next = new Set(prev);
			next.add(notificationId);
			return next;
		});
		if (!token) return;
		await fetch('/api/v1/sync/notifications/dismiss', {
			method: 'POST',
			headers: {Authorization: token, 'Content-Type': 'application/json'},
			body: JSON.stringify({notification_id: notificationId}),
		}).catch(() => undefined);
	}, []);

	const navigateForNotification = useCallback(
		(notif: SyncInboxNotification) => {
			void markRead(notif.id);
			setDrawerOpen(false);
			setToastHiddenIds((prev) => {
				const next = new Set(prev);
				next.add(notif.id);
				return next;
			});
			const url = notif.actionUrl ?? '';
			if (url === 'sync://settings/devices' || notif.type === 'security') {
				ModalCommands.push(
					modal(() => <LinkedDevicesManagementModal data-flx="app.sync-notif.devices-modal" />),
				);
				return;
			}
			if (url === 'sync://communities' || notif.type === 'community_update') {
				RouterUtils.transitionTo(Routes.DISCOVER);
				return;
			}
			if (url === 'sync://settings/connections') {
				ModalCommands.push(
					modal(
						() => <UserSettingsModal initialTab="linked_accounts" data-flx="app.sync-notif.connections-modal" />,
						'user-settings',
					),
				);
				return;
			}
			if (url === 'sync://settings/account') {
				ModalCommands.push(
					modal(
						() => (
							<UserSettingsModal
								initialTab="account_security"
								initialSubtab="security"
								data-flx="app.sync-notif.account-modal"
							/>
						),
						'user-settings',
					),
				);
				return;
			}
			if (url === 'sync://settings/profile' || notif.type === 'gift') {
				ModalCommands.push(
					modal(
						() => <UserSettingsModal initialTab="my_profile" data-flx="app.sync-notif.profile-modal" />,
						'user-settings',
					),
				);
			}
		},
		[markRead],
	);

	const animateDismissToast = useCallback(
		(notifId: string) => {
			setExitingToastId(notifId);
			window.setTimeout(() => {
				setExitingToastId(null);
				setDragOffsetX(0);
				void dismissNotification(notifId);
			}, EXIT_ANIM_MS);
		},
		[dismissNotification],
	);

	const onToastPointerDown = useCallback((e: PointerEvent<HTMLElement>) => {
		if ((e.target as HTMLElement).closest('button')) return;
		dragStartXRef.current = e.clientX;
		dragPointerIdRef.current = e.pointerId;
		try {
			e.currentTarget.setPointerCapture(e.pointerId);
		} catch {
			// Ignore capture errors on synthetic events
		}
	}, []);

	const onToastPointerMove = useCallback((e: PointerEvent<HTMLElement>) => {
		if (dragStartXRef.current === null || dragPointerIdRef.current !== e.pointerId) return;
		const delta = Math.max(-140, Math.min(200, e.clientX - dragStartXRef.current));
		setDragOffsetX(delta);
	}, []);

	const finishToastDrag = useCallback(
		(notifId: string, e: PointerEvent<HTMLElement>) => {
			if (dragStartXRef.current === null || dragPointerIdRef.current !== e.pointerId) return;
			const delta = e.clientX - dragStartXRef.current;
			dragStartXRef.current = null;
			dragPointerIdRef.current = null;
			if (Math.abs(delta) >= SWIPE_DISMISS_THRESHOLD_PX) {
				animateDismissToast(notifId);
			} else {
				setDragOffsetX(0);
			}
		},
		[animateDismissToast],
	);

	const handleBindAccount = useCallback(() => {
		setVisible(false);
		ModalCommands.push(
			modal(
				() => (
					<UserSettingsModal
						initialTab="account_security"
						initialSubtab="security"
						data-flx="app.sync-account-binding-banner.user-settings-modal"
					/>
				),
				'user-settings',
			),
		);
	}, []);

	const handleDismissReminder = useCallback(async () => {
		setDismissingReminder(true);
		try {
			await dismissBindingReminder();
		} finally {
			setDismissingReminder(false);
			setVisible(false);
		}
	}, []);

	const unreadCount = useMemo(() => notifications.filter((n) => !n.read).length, [notifications]);
	const activeToast = useMemo(
		() => (!drawerOpen ? notifications.find((n) => !n.read && !toastHiddenIds.has(n.id)) ?? null : null),
		[drawerOpen, notifications, toastHiddenIds],
	);

	if (!userId) return null;
	if (!visible && notifications.length === 0) return null;

	const dragOpacity = dragOffsetX === 0 ? 1 : Math.max(0.35, 1 - Math.abs(dragOffsetX) / 220);

	return (
		<div className={styles.dock} data-flx="app.sync-notification-dock">
			{drawerOpen && (
				<section className={styles.historyDrawer} role="region" aria-label="SYNC Notifications">
					<div className={styles.drawerHeader}>
						<h3 className={styles.drawerTitle}>
							Notifications {unreadCount > 0 ? `(${unreadCount})` : ''}
						</h3>
						<div className={styles.drawerActions}>
							{unreadCount > 0 && (
								<button
									type="button"
									className={styles.secondaryBtn}
									onClick={() => void markRead()}
								>
									Mark all read
								</button>
							)}
							<button
								type="button"
								className={styles.closeBtn}
								aria-label="Close notifications"
								onClick={() => setDrawerOpen(false)}
							>
								<XIcon size={15} weight="bold" />
							</button>
						</div>
					</div>
					<div className={styles.drawerList}>
						{notifications.length === 0 ? (
							<div className={styles.drawerEmpty}>You&apos;re all caught up.</div>
						) : (
							notifications.map((n) => {
								const actionLabel = getActionLabel(n);
								return (
									<article
										key={n.id}
										className={clsx(
											styles.drawerItem,
											!n.read && styles.drawerItemUnread,
											!n.read && getCardToneClass(n.type, true),
										)}
									>
										<div className={styles.head}>
											<NotificationIcon type={n.type} />
											<div className={styles.titleGroup}>
												<div className={styles.titleRow}>
													{!n.read && <span className={styles.unreadDot} aria-label="Unread" />}
													<h4 className={styles.title}>{n.title}</h4>
												</div>
												<span className={styles.timestamp} title={new Date(n.createdAt).toLocaleString()}>
													{formatRelativeTime(n.createdAt)}
												</span>
											</div>
											<button
												type="button"
												className={styles.closeBtn}
												aria-label={`Dismiss ${n.title}`}
												onClick={() => void dismissNotification(n.id)}
											>
												<XIcon size={14} weight="bold" />
											</button>
										</div>
										<p className={styles.body}>{n.body}</p>
										<div className={styles.actions}>
											{actionLabel && (
												<button
													type="button"
													className={styles.primaryBtn}
													onClick={() => navigateForNotification(n)}
												>
													{actionLabel}
												</button>
											)}
											{!n.read && (
												<button
													type="button"
													className={styles.secondaryBtn}
													onClick={() => void markRead(n.id)}
												>
													<CheckIcon size={12} weight="bold" aria-hidden="true" /> Mark read
												</button>
											)}
										</div>
									</article>
								);
							})
						)}
					</div>
				</section>
			)}

			{activeToast && (
				<aside
					className={clsx(
						styles.notifCard,
						styles.notifCardUnread,
						getCardToneClass(activeToast.type, false),
						exitingToastId === activeToast.id && styles.notifCardExiting,
					)}
					style={
						dragOffsetX !== 0
							? {
									transform: `translate3d(${dragOffsetX}px, 0, 0)`,
									opacity: dragOpacity,
									transition: 'none',
								}
							: undefined
					}
					role="status"
					aria-live="polite"
					aria-label={activeToast.title}
					data-flx="app.sync-inbox-notification"
					onPointerDown={onToastPointerDown}
					onPointerMove={onToastPointerMove}
					onPointerUp={(e) => finishToastDrag(activeToast.id, e)}
					onPointerCancel={(e) => finishToastDrag(activeToast.id, e)}
				>
					<div className={styles.head}>
						<NotificationIcon type={activeToast.type} />
						<div className={styles.titleGroup}>
							<div className={styles.titleRow}>
								<span className={styles.unreadDot} aria-label="Unread" />
								<h3 className={styles.title}>{activeToast.title}</h3>
							</div>
							<span className={styles.timestamp} title={new Date(activeToast.createdAt).toLocaleString()}>
								{formatRelativeTime(activeToast.createdAt)}
							</span>
						</div>
						<button
							type="button"
							className={styles.closeBtn}
							aria-label="Dismiss notification"
							onClick={() => animateDismissToast(activeToast.id)}
						>
							<XIcon size={14} weight="bold" />
						</button>
					</div>
					<p className={styles.body}>{activeToast.body}</p>
					<div className={styles.actions}>
						{getActionLabel(activeToast) && (
							<button
								type="button"
								className={styles.primaryBtn}
								onClick={() => navigateForNotification(activeToast)}
							>
								{getActionLabel(activeToast)}
							</button>
						)}
						<button
							type="button"
							className={styles.secondaryBtn}
							onClick={() => void markRead(activeToast.id)}
						>
							Mark read
						</button>
						<span className={styles.swipeHint} aria-hidden="true">
							Swipe to dismiss
						</span>
					</div>
				</aside>
			)}

			{visible && (
				<aside
					className={styles.reminderCard}
					role="region"
					aria-label="Secure Your SYNC Account"
					data-flx="app.sync-account-binding-banner"
				>
					<div className={styles.head}>
						<span className={clsx(styles.iconWrap, styles.iconCommunity)} aria-hidden="true">
							<ShieldCheckIcon size={16} weight="fill" />
						</span>
						<div className={styles.titleGroup}>
							<h3 className={styles.title}>Secure your SYNC account</h3>
						</div>
					</div>
					<p className={styles.body}>
						Bind Google, Microsoft, or GitHub to recover your account if you forget your password and lose your recovery kit.
					</p>
					<div className={styles.actions}>
						<button
							type="button"
							className={styles.primaryBtn}
							onClick={handleBindAccount}
							data-flx="app.sync-account-binding-banner.bind-button"
						>
							Bind account
						</button>
						<button
							type="button"
							className={styles.secondaryBtn}
							disabled={dismissingReminder}
							onClick={() => void handleDismissReminder()}
							data-flx="app.sync-account-binding-banner.dismiss-button"
						>
							Dismiss
						</button>
					</div>
				</aside>
			)}

			{notifications.length > 0 && (
				<button
					type="button"
					className={styles.historyPill}
					aria-expanded={drawerOpen}
					onClick={() => {
						setDrawerOpen((o) => !o);
						if (!drawerOpen) void fetchNotifications();
					}}
					data-flx="app.sync-notification-history-toggle"
				>
					<BellIcon size={15} weight={unreadCount > 0 ? 'fill' : 'regular'} aria-hidden="true" />
					<span>Updates</span>
					{unreadCount > 0 && <span className={styles.unreadBadge}>{unreadCount}</span>}
				</button>
			)}
		</div>
	);
});
