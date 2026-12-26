// SPDX-License-Identifier: AGPL-3.0-or-later

import {
	INTEGRATION_BRAND_COLORS,
	IntegrationBrandIcon,
} from '@app/features/connection/components/IntegrationBrandIcons';
import {
	fetchPublicIntegrationsCached,
	type IntegrationConnectionItem,
} from '@app/features/connection/utils/SyncIntegrationsClient';
import StreamerMode from '@app/features/streamer_mode/state/StreamerMode';
import {VerifiedConnectionIcon} from '@app/features/ui/components/icons/VerifiedConnectionIcon';
import styles from '@app/features/user/components/profile/ProfileConnectedAccounts.module.css';
import {ArrowSquareOutIcon} from '@phosphor-icons/react';
import {observer} from 'mobx-react-lite';
import type React from 'react';
import {useEffect, useState} from 'react';

interface ProfileConnectedAccountsProps {
	userId: string;
	variant?: 'chips' | 'cards';
	showHeading?: boolean;
	onLoadedCount?: (count: number) => void;
}

export const ProfileConnectedAccounts: React.FC<ProfileConnectedAccountsProps> = observer(
	({userId, variant = 'chips', showHeading = true, onLoadedCount}) => {
		const [items, setItems] = useState<Array<IntegrationConnectionItem>>([]);
		const hide = StreamerMode.shouldHidePersonalInformation;

		useEffect(() => {
			if (hide || !userId) {
				setItems([]);
				onLoadedCount?.(0);
				return;
			}
			let cancelled = false;
			void fetchPublicIntegrationsCached(userId).then((connections) => {
				if (cancelled) return;
				setItems(connections);
				onLoadedCount?.(connections.length);
			});
			return () => {
				cancelled = true;
			};
		}, [userId, hide, onLoadedCount]);

		if (hide || items.length === 0) return null;

		if (variant === 'cards') {
			return (
				<div className={styles.wrapper}>
					{showHeading && <h4 className={styles.heading}>Connected Accounts</h4>}
					<div className={styles.cardsGrid}>
						{items.map((item) => {
							const colors = INTEGRATION_BRAND_COLORS[item.provider];
							const inner = (
								<>
									<span className={styles.cardIcon} style={{backgroundColor: colors.bg, color: colors.fg}}>
										<IntegrationBrandIcon provider={item.provider} size={15} />
									</span>
									<span className={styles.cardText}>
										<span className={styles.cardNameRow}>
											<span className={styles.cardName}>{item.display_name}</span>
											{item.verified && <VerifiedConnectionIcon size={13} />}
										</span>
										<span className={styles.cardProvider}>{item.provider_name}</span>
									</span>
									{item.profile_url && <ArrowSquareOutIcon size={13} weight="bold" className={styles.cardArrow} />}
								</>
							);
							if (item.profile_url) {
								return (
									<a
										key={item.connection_id}
										href={item.profile_url}
										target="_blank"
										rel="noopener noreferrer"
										className={styles.card}
										onClick={(e) => e.stopPropagation()}
									>
										{inner}
									</a>
								);
							}
							return (
								<div key={item.connection_id} className={styles.card}>
									{inner}
								</div>
							);
						})}
					</div>
				</div>
			);
		}

		return (
			<div className={styles.wrapper}>
				{showHeading && <h4 className={styles.heading}>Connected</h4>}
				<div className={styles.chips}>
					{items.map((item) => {
						const colors = INTEGRATION_BRAND_COLORS[item.provider];
						const inner = (
							<>
								<span className={styles.chipIcon} style={{backgroundColor: colors.bg, color: colors.fg}}>
									<IntegrationBrandIcon provider={item.provider} size={11} />
								</span>
								<span className={styles.chipName}>{item.display_name}</span>
								{item.verified && <VerifiedConnectionIcon size={11} />}
							</>
						);
						if (item.profile_url) {
							return (
								<a
									key={item.connection_id}
									href={item.profile_url}
									target="_blank"
									rel="noopener noreferrer"
									className={styles.chip}
									title={`${item.provider_name}: ${item.display_name}`}
									onClick={(e) => e.stopPropagation()}
								>
									{inner}
								</a>
							);
						}
						return (
							<span
								key={item.connection_id}
								className={styles.chip}
								title={`${item.provider_name}: ${item.display_name}`}
							>
								{inner}
							</span>
						);
					})}
				</div>
			</div>
		);
	},
);
