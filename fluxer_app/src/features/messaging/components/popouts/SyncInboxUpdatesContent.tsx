// SPDX-License-Identifier: AGPL-3.0-or-later

import SyncNotificationsStore, {
	getSyncNotificationActionLabel,
	navigateForSyncNotification,
	type SyncInboxNotification,
} from '@app/features/app/state/SyncNotificationsStore';
import Authentication from '@app/features/auth/state/Authentication';
import styles from '@app/features/messaging/components/popouts/SyncInboxUpdatesContent.module.css';
import {
	BellIcon,
	CheckIcon,
	GiftIcon,
	MegaphoneIcon,
	ShieldWarningIcon,
	WarningIcon,
	XIcon,
} from '@phosphor-icons/react';
import {clsx} from 'clsx';
import {observer} from 'mobx-react-lite';
import {useEffect} from 'react';

function formatRelative(iso: string): string {
	const ts = Date.parse(iso);
	if (!Number.isFinite(ts)) return '';
	const diff = Math.max(0, Math.floor((Date.now() - ts) / 1000));
	if (diff < 45) return 'Just now';
	if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
	if (diff < 86_400) return `${Math.floor(diff / 3600)}h ago`;
	if (diff < 604_800) return `${Math.floor(diff / 86_400)}d ago`;
	return new Date(ts).toLocaleDateString();
}

function UpdateIcon({type}: {type: SyncInboxNotification['type']}) {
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

/**
 * Persistent Official SYNC Updates panel mounted inside the existing InboxPopout.
 * Shares SyncNotificationsStore with Dynamic Island — zero duplicate polling.
 */
export const SyncInboxUpdatesContent = observer(() => {
	const userId = Authentication.isAuthenticated ? Authentication.currentUserId : null;
	const {notifications, unreadCount, notificationsLoaded} = SyncNotificationsStore;

	useEffect(() => {
		if (userId) {
			SyncNotificationsStore.startForUser(userId);
			void SyncNotificationsStore.refreshNotifications();
		}
	}, [userId]);

	return (
		<div className={styles.root} data-flx="messaging.sync-inbox-updates">
			<div className={styles.header}>
				<div className={styles.headerTitleGroup}>
					<h3 className={styles.headerTitle}>Official SYNC Updates</h3>
					{unreadCount > 0 && <span className={styles.countBadge}>{unreadCount}</span>}
				</div>
				<div className={styles.headerActions}>
					{unreadCount > 0 && (
						<button
							type="button"
							className={styles.btnSecondary}
							onClick={() => void SyncNotificationsStore.markRead()}
						>
							<CheckIcon size={12} weight="bold" aria-hidden="true" /> Mark all read
						</button>
					)}
				</div>
			</div>

			<div className={styles.list}>
				{!notificationsLoaded && notifications.length === 0 ? (
					<div className={styles.empty}>Loading updates…</div>
				) : notifications.length === 0 ? (
					<div className={styles.empty}>
						<BellIcon size={24} aria-hidden="true" />
						<span>No official SYNC updates yet.</span>
					</div>
				) : (
					notifications.map((n) => {
						const actionLabel = getSyncNotificationActionLabel(n);
						const toneClass =
							n.type === 'warning'
								? styles.itemWarning
								: n.type === 'security'
									? styles.itemSecurity
									: n.type === 'gift'
										? styles.itemGift
										: '';
						return (
							<article
								key={n.id}
								className={clsx(styles.item, !n.read && styles.itemUnread, !n.read && toneClass)}
							>
								<div className={styles.itemHead}>
									<UpdateIcon type={n.type} />
									<div className={styles.meta}>
										<div className={styles.titleRow}>
											<h4 className={styles.title}>{n.title}</h4>
											<span className={styles.officialTag}>OFFICIAL SYNC</span>
										</div>
										<span className={styles.time} title={new Date(n.createdAt).toLocaleString()}>
											{formatRelative(n.createdAt)}
										</span>
									</div>
									<button
										type="button"
										className={styles.dismissBtn}
										aria-label={`Dismiss ${n.title}`}
										onClick={() => void SyncNotificationsStore.dismiss(n.id)}
									>
										<XIcon size={14} weight="bold" />
									</button>
								</div>
								<p className={styles.body}>{n.body}</p>
								<div className={styles.actions}>
									{actionLabel && (
										<button
											type="button"
											className={styles.btnPrimary}
											onClick={() => {
												void SyncNotificationsStore.markRead(n.id);
												navigateForSyncNotification(n);
											}}
										>
											{actionLabel}
										</button>
									)}
									{!n.read && (
										<button
											type="button"
											className={styles.btnSecondary}
											onClick={() => void SyncNotificationsStore.markRead(n.id)}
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
		</div>
	);
});
