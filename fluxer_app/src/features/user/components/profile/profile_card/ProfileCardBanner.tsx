// SPDX-License-Identifier: AGPL-3.0-or-later

import {useAnimatedImageUrl} from '@app/features/app/hooks/useAnimatedImageUrl';
import {GifIndicator} from '@app/features/channel/components/embeds/media/GifIndicator';
import {remFromPx} from '@app/features/theme/layout/RemFromPx';
import {StatusAwareAvatar} from '@app/features/ui/components/StatusAwareAvatar';
import FocusRing from '@app/features/ui/focus_ring/FocusRing';
import styles from '@app/features/user/components/profile/profile_card/ProfileCardBanner.module.css';
import {
	getBannerCutoutCx,
	PROFILE_POPOUT_BANNER_AVATAR_CUTOUT,
	PROFILE_POPOUT_GEOMETRY,
} from '@app/features/user/constants/UserProfileSurfaceGeometry';
import type {User} from '@app/features/user/models/User';
import {useDirection} from '@base-ui/react/direction-provider';
import {observer} from 'mobx-react-lite';
import React, {useCallback, useEffect, useMemo, useState} from 'react';

interface ProfileCardBannerProps {
	bannerUrl: string | null;
	hoverBannerUrl?: string | null;
	bannerColor: string;
	user: User;
	avatarUrl: string | null;
	hoverAvatarUrl: string | null;
	disablePresence?: boolean;
	isClickable?: boolean;
	onAvatarClick?: () => void;
	onAvatarContextMenu?: (event: React.MouseEvent) => void;
	onBannerContextMenu?: (event: React.MouseEvent) => void;
}

export const ProfileCardBanner: React.FC<ProfileCardBannerProps> = observer(
	({
		bannerUrl,
		hoverBannerUrl,
		bannerColor,
		user,
		avatarUrl,
		hoverAvatarUrl,
		disablePresence = false,
		isClickable = true,
		onAvatarClick,
		onAvatarContextMenu,
		onBannerContextMenu,
	}) => {
		const bannerHeight = PROFILE_POPOUT_GEOMETRY.bannerHeightPx;
		const direction = useDirection();
		const headerStyle = useMemo<React.CSSProperties>(
			() => ({height: remFromPx(PROFILE_POPOUT_GEOMETRY.headerHeightPx)}),
			[],
		);
		const bannerWrapperStyle = useMemo<React.CSSProperties>(
			() => ({minHeight: remFromPx(bannerHeight)}),
			[bannerHeight],
		);
		const {
			hoverRef: bannerHoverRef,
			imageUrl: activeBannerUrl,
			showGifIndicator,
		} = useAnimatedImageUrl({
			staticUrl: bannerUrl,
			animatedUrl: hoverBannerUrl,
			kind: 'banner',
		});
		const [failedBannerUrl, setFailedBannerUrl] = useState<string | null>(null);
		const [loadedBannerUrl, setLoadedBannerUrl] = useState<string | null>(null);
		useEffect(() => {
			setFailedBannerUrl(null);
		}, [bannerUrl, hoverBannerUrl]);
		const resolvedBannerImgUrl =
			activeBannerUrl && activeBannerUrl !== failedBannerUrl
				? activeBannerUrl
				: bannerUrl && bannerUrl !== failedBannerUrl
					? bannerUrl
					: null;
		const isBannerLoaded = Boolean(resolvedBannerImgUrl && loadedBannerUrl === resolvedBannerImgUrl);
		const handleBannerImgRef = useCallback(
			(node: HTMLImageElement | null) => {
				if (node && resolvedBannerImgUrl && node.complete && node.naturalWidth > 0) {
					setLoadedBannerUrl(resolvedBannerImgUrl);
				}
			},
			[resolvedBannerImgUrl],
		);
		const cutoutCx = getBannerCutoutCx(PROFILE_POPOUT_BANNER_AVATAR_CUTOUT, direction);
		const cutoutCy = PROFILE_POPOUT_BANNER_AVATAR_CUTOUT.cy;
		const cutoutR = PROFILE_POPOUT_BANNER_AVATAR_CUTOUT.r;
		const bannerMaskImage = useMemo(() => {
			const cxPct = ((cutoutCx / PROFILE_POPOUT_BANNER_AVATAR_CUTOUT.viewBoxWidthPx) * 100).toFixed(4);
			const cyPct = ((cutoutCy / PROFILE_POPOUT_BANNER_AVATAR_CUTOUT.viewBoxHeightPx) * 100).toFixed(4);
			return `radial-gradient(circle ${cutoutR}px at ${cxPct}% ${cyPct}%, transparent 0, transparent ${cutoutR - 0.5}px, #000 ${cutoutR}px)`;
		}, [cutoutCx, cutoutCy, cutoutR]);
		const bannerStyle = useMemo<React.CSSProperties>(
			() => ({
				height: remFromPx(bannerHeight),
				backgroundColor: bannerColor,
				maskImage: bannerMaskImage,
				WebkitMaskImage: bannerMaskImage,
				maskRepeat: 'no-repeat',
				WebkitMaskRepeat: 'no-repeat',
			}),
			[bannerHeight, bannerColor, bannerMaskImage],
		);
		return (
			<header
				className={styles.headerSection}
				style={headerStyle}
				data-flx="user.profile.profile-card.profile-card-banner.header-section"
			>
				<div
					ref={bannerHoverRef}
					role="group"
					className={styles.bannerWrapper}
					style={bannerWrapperStyle}
					onContextMenu={onBannerContextMenu}
					data-flx="user.profile.profile-card.profile-card-banner.banner-wrapper.banner-context-menu"
				>
					<div
						className={styles.banner}
						style={bannerStyle}
						data-flx="user.profile.profile-card.profile-card-banner.banner"
					>
						{resolvedBannerImgUrl && (
							<img
								ref={handleBannerImgRef}
								key={resolvedBannerImgUrl}
								src={resolvedBannerImgUrl}
								alt=""
								aria-hidden="true"
								draggable={false}
								loading="eager"
								decoding="sync"
								onLoad={() => setLoadedBannerUrl(resolvedBannerImgUrl)}
								onError={() => setFailedBannerUrl(resolvedBannerImgUrl)}
								style={{
									width: '100%',
									height: '100%',
									objectFit: 'cover',
									objectPosition: 'center',
									display: 'block',
									opacity: isBannerLoaded ? 1 : 0,
									transition: 'opacity 140ms ease-out',
								}}
							/>
						)}
					</div>
					{showGifIndicator && <GifIndicator data-flx="user.profile.profile-card.profile-card-banner.gif-indicator" />}
				</div>
				<FocusRing offset={-2} data-flx="user.profile.profile-card.profile-card-banner.focus-ring">
					<button
						type="button"
						onClick={onAvatarClick}
						onContextMenu={onAvatarContextMenu}
						className={styles.avatarButton}
						data-flx="user.profile.profile-card.profile-card-banner.avatar-button.avatar-click"
					>
						<StatusAwareAvatar
							size={80}
							user={user}
							avatarUrl={avatarUrl}
							hoverAvatarUrl={hoverAvatarUrl}
							disablePresence={disablePresence}
							isClickable={isClickable}
							forceAnimate
							forceAnimateIgnoringSettings
							data-flx="user.profile.profile-card.profile-card-banner.status-aware-avatar"
						/>
					</button>
				</FocusRing>
			</header>
		);
	},
);
