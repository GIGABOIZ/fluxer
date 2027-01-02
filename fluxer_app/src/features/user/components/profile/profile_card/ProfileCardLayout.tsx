// SPDX-License-Identifier: AGPL-3.0-or-later

import {
	getDecorationCardBgClass,
	resolveDecorationClass,
} from '@app/features/rewards/utils/resolveDecorationClass';
import {useEquippedDecorations} from '@app/features/rewards/SyncRewardsClient';
import styles from '@app/features/user/components/profile/profile_card/ProfileCardLayout.module.css';
import {Trans} from '@lingui/react/macro';
import {clsx} from 'clsx';
import {observer} from 'mobx-react-lite';
import type React from 'react';
import {useMemo} from 'react';

interface ProfileCardLayoutProps {
	borderColor: string;
	userId?: string | null;
	/** Optional live preview override (`undefined` = use equipped from backend, `null` = preview none). */
	previewBackgroundCssKey?: string | null;
	showPreviewLabel?: boolean;
	hoverRef?: (instance: HTMLDivElement | null) => void;
	className?: string;
	style?: React.CSSProperties;
	children: React.ReactNode;
}

export const ProfileCardLayout: React.FC<ProfileCardLayoutProps> = observer(
	({
		borderColor,
		userId,
		previewBackgroundCssKey,
		showPreviewLabel = false,
		hoverRef,
		className,
		style,
		children,
	}) => {
		const equipped = useEquippedDecorations(previewBackgroundCssKey === undefined ? userId : null);
		const bgCssKey =
			previewBackgroundCssKey !== undefined ? previewBackgroundCssKey : (equipped?.background?.css_key ?? null);
		const bgClass = bgCssKey ? resolveDecorationClass(bgCssKey) : '';
		const cardStyle = useMemo<React.CSSProperties>(
			() => ({...style, borderColor, position: 'relative'}),
			[borderColor, style],
		);
		return (
			<div data-flx="user.profile.profile-card.profile-card-layout.div">
				{showPreviewLabel && (
					<div className={styles.previewLabel} data-flx="user.profile.profile-card.profile-card-layout.preview-label">
						<Trans>Profile preview</Trans>
					</div>
				)}
				<div
					ref={hoverRef}
					className={clsx(styles.profileCard, className)}
					style={cardStyle}
					data-flx="user.profile.profile-card.profile-card-layout.profile-card"
				>
					{bgClass && (
						<div
							aria-hidden="true"
							data-sync-deco="true"
							className={clsx(getDecorationCardBgClass(), bgClass)}
						/>
					)}
					<div style={{position: 'relative', zIndex: 1, display: 'flex', flexDirection: 'column', gap: 'inherit'}}>
						{children}
					</div>
				</div>
			</div>
		);
	},
);
