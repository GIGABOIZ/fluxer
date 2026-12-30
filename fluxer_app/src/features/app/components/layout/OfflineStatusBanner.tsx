// SPDX-License-Identifier: AGPL-3.0-or-later

import styles from '@app/features/app/components/layout/OfflineStatusBanner.module.css';
import {openOfflineVideoPlayerModal} from '@app/features/channel/components/embeds/media/OfflineVideoPlayerModal';
import OfflineManager from '@app/features/platform/state/OfflineManager';
import {ArrowClockwiseIcon, FilmStripIcon, WifiSlashIcon} from '@phosphor-icons/react';
import {clsx} from 'clsx';
import {observer} from 'mobx-react-lite';
import type React from 'react';

export const OfflineStatusBanner: React.FC = observer(() => {
	const {isOffline, isReconnecting} = OfflineManager;
	if (!isOffline && !isReconnecting) {
		return null;
	}
	return (
		<div
			className={clsx(styles.banner, isOffline ? styles.bannerOffline : styles.bannerReconnecting)}
			role="status"
			aria-live="polite"
			data-flx="app.offline-status-banner"
		>
			<div className={styles.message}>
				{isOffline ? (
					<WifiSlashIcon size={16} weight="bold" style={{color: '#f59e0b', flexShrink: 0}} />
				) : (
					<ArrowClockwiseIcon size={16} weight="bold" style={{color: 'var(--brand-primary)', flexShrink: 0}} />
				)}
				<span className={styles.text}>
					{isOffline
						? "You're offline — showing previously synced cached messages"
						: 'Connection restored — syncing latest messages…'}
				</span>
			</div>
			<div className={styles.actions}>
				<button type="button" className={styles.actionBtn} onClick={openOfflineVideoPlayerModal}>
					<FilmStripIcon size={13} weight="bold" />
					Play Local Video
				</button>
				{isOffline && (
					<button
						type="button"
						className={styles.actionBtn}
						onClick={() => {
							void OfflineManager.checkConnectivityNow();
						}}
					>
						<ArrowClockwiseIcon size={13} weight="bold" />
						Retry
					</button>
				)}
			</div>
		</div>
	);
});
