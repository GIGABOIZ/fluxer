// SPDX-License-Identifier: AGPL-3.0-or-later

import {Routes} from '@app/app/Routes';
import * as RouterUtils from '@app/features/navigation/utils/RouterUtils';
import {UraniumIcon} from '@app/features/uranium/components/UraniumIcon';
import styles from '@app/features/uranium/components/UraniumHomeWidget.module.css';
import UraniumStore from '@app/features/uranium/state/UraniumStore';
import {observer} from 'mobx-react-lite';
import type React from 'react';
import {useEffect} from 'react';

export const UraniumHomeWidget: React.FC = observer(() => {
	useEffect(() => {
		if (!UraniumStore.loadedWallet) {
			void UraniumStore.fetchWallet();
		}
	}, []);

	const latestTx = UraniumStore.transactions[0] ?? null;

	const openUraniumTab = (tab: 'earn' | 'marketplace') => {
		UraniumStore.setActiveTab(tab);
		RouterUtils.transitionTo(Routes.URANIUM);
	};

	return (
		<div className={styles.card} aria-label="Uranium wallet">
			<div className={styles.topRow}>
				<div className={styles.balanceGroup}>
					<UraniumIcon size={24} />
					<div className={styles.balanceText}>
						<span className={styles.balanceLabel}>Uranium</span>
						<span className={styles.balanceValue}>
							{UraniumStore.wallet.balance.toLocaleString()}
							<span className={styles.unit}>U</span>
						</span>
					</div>
				</div>
			</div>
			<div className={styles.actions}>
				<button type="button" className={styles.actionPrimary} onClick={() => openUraniumTab('earn')}>
					Earn U
				</button>
				<button type="button" className={styles.actionSecondary} onClick={() => openUraniumTab('marketplace')}>
					Marketplace
				</button>
			</div>
			{latestTx && (
				<div className={styles.recentTx} title={latestTx.reason}>
					<span className={styles.recentReason}>{latestTx.reason}</span>
					<span className={latestTx.amount >= 0 ? styles.txPos : styles.txNeg}>
						{latestTx.amount >= 0 ? `+${latestTx.amount}` : latestTx.amount} U
					</span>
				</div>
			)}
		</div>
	);
});
