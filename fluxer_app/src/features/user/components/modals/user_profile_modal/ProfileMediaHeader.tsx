// SPDX-License-Identifier: AGPL-3.0-or-later

import {useAnimatedImageUrl} from '@app/features/app/hooks/useAnimatedImageUrl';
import {useMergeRefs} from '@app/features/app/hooks/useMergeRefs';
import {
	getDecorationProfileFrameClass,
	resolveDecorationClass,
} from '@app/features/rewards/utils/resolveDecorationClass';
import {useEquippedDecorations} from '@app/features/rewards/SyncRewardsClient';
import {clsx} from 'clsx';
import {GifIndicator} from '@app/features/channel/components/embeds/media/GifIndicator';
import {
	getUserMenuAvatarUrl,
	getUserMenuBannerUrl,
	UserImageMenuItems,
} from '@app/features/ui/action_menu/items/UserImageMenuItems';
import * as ContextMenuCommands from '@app/features/ui/commands/ContextMenuCommands';
import {StatusAwareAvatar} from '@app/features/ui/components/StatusAwareAvatar';
import FocusRing from '@app/features/ui/focus_ring/FocusRing';
import {getAppRemScale} from '@app/features/ui/utils/AppZoomUtils';
import userProfileModalStyles from '@app/features/user/components/modals/UserProfileModal.module.css';
import {
	isKeyboardContextMenuTrigger,
	type ProfileMediaHeaderProps,
} from '@app/features/user/components/modals/user_profile_modal/UserProfileModalShared';
import {
	getBannerCutoutCx,
	PROFILE_MODAL_BANNER_AVATAR_CUTOUT,
	PROFILE_MODAL_GEOMETRY,
	PROFILE_MODAL_GEOMETRY_STYLE,
} from '@app/features/user/constants/UserProfileSurfaceGeometry';
import {useDirection} from '@base-ui/react/direction-provider';
import {msg} from '@lingui/core/macro';
import {useLingui} from '@lingui/react/macro';
import {observer} from 'mobx-react-lite';
import type React from 'react';
import {useCallback, useEffect, useMemo, useState} from 'react';

const OPEN_BANNER_OPTIONS_DESCRIPTOR = msg({
	message: 'Open banner options',
	comment: 'Button or menu action label in the user profile modal. Keep it concise. Keep the tone plain and specific.',
});
const OPEN_AVATAR_OPTIONS_DESCRIPTOR = msg({
	message: 'Open avatar options',
	comment: 'Button or menu action label in the user profile modal. Keep it concise.',
});

const PROFILE_MODAL_DEFAULT_SCALE = 1.0666667;

function getProfileModalScale(bannerWidth: number | null): number {
	return (
		(bannerWidth ?? PROFILE_MODAL_BANNER_AVATAR_CUTOUT.viewBoxWidthPx * PROFILE_MODAL_DEFAULT_SCALE) /
		PROFILE_MODAL_BANNER_AVATAR_CUTOUT.viewBoxWidthPx
	);
}

export const ProfileMediaHeader: React.FC<ProfileMediaHeaderProps> = observer(
	({
		user,
		profile,
		profileContext,
		previewOverrides,
		bannerColor,
		bannerUrl,
		hoverBannerUrl,
		avatarUrl,
		hoverAvatarUrl,
		renderActionButtons,
	}) => {
		const {i18n} = useLingui();
		const direction = useDirection();
		const equipped = useEquippedDecorations(user.id);
		const effectClass = equipped?.effect ? resolveDecorationClass(equipped.effect.css_key) : undefined;
		const frameClass = equipped?.frame ? resolveDecorationClass(equipped.frame.css_key) : undefined;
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
		const [bannerRetryCount, setBannerRetryCount] = useState(0);
		useEffect(() => {
			setFailedBannerUrl(null);
			setBannerRetryCount(0);
		}, [bannerUrl, hoverBannerUrl]);
		const baseBannerImgUrl =
			activeBannerUrl && activeBannerUrl !== failedBannerUrl
				? activeBannerUrl
				: bannerUrl && bannerUrl !== failedBannerUrl
					? bannerUrl
					: activeBannerUrl ?? bannerUrl ?? null;
		const resolvedBannerImgUrl = useMemo(() => {
			if (!baseBannerImgUrl) return null;
			if (bannerRetryCount === 0 || baseBannerImgUrl.startsWith('data:') || baseBannerImgUrl.startsWith('blob:')) {
				return baseBannerImgUrl;
			}
			const sep = baseBannerImgUrl.includes('?') ? '&' : '?';
			return `${baseBannerImgUrl}${sep}sync_retry=${bannerRetryCount}`;
		}, [baseBannerImgUrl, bannerRetryCount]);
		const [bannerElement, setBannerElement] = useState<HTMLDivElement | null>(null);
		const [bannerWidth, setBannerWidth] = useState<number | null>(null);
		const handleBannerImgError = useCallback(() => {
			if (!baseBannerImgUrl) return;
			if (activeBannerUrl && baseBannerImgUrl === activeBannerUrl && bannerUrl && bannerUrl !== activeBannerUrl) {
				setFailedBannerUrl(activeBannerUrl);
				return;
			}
			if (bannerRetryCount < 2 && !baseBannerImgUrl.startsWith('data:') && !baseBannerImgUrl.startsWith('blob:')) {
				const retryForUrl = baseBannerImgUrl;
				window.setTimeout(() => {
					setBannerRetryCount((count) => (count < 2 && retryForUrl === baseBannerImgUrl ? count + 1 : count));
				}, bannerRetryCount === 0 ? 350 : 1000);
			}
		}, [activeBannerUrl, bannerRetryCount, bannerUrl, baseBannerImgUrl]);
		const avatarScale = getProfileModalScale(bannerWidth);
		const cutoutCxPct = (
			(getBannerCutoutCx(PROFILE_MODAL_BANNER_AVATAR_CUTOUT, direction) /
				PROFILE_MODAL_BANNER_AVATAR_CUTOUT.viewBoxWidthPx) *
			100
		).toFixed(4);
		const cutoutCyPct = (
			(PROFILE_MODAL_BANNER_AVATAR_CUTOUT.cy / PROFILE_MODAL_BANNER_AVATAR_CUTOUT.viewBoxHeightPx) *
			100
		).toFixed(4);
		const cutoutRadiusPx =
			PROFILE_MODAL_BANNER_AVATAR_CUTOUT.r *
			(bannerWidth && bannerWidth > 0
				? bannerWidth / PROFILE_MODAL_BANNER_AVATAR_CUTOUT.viewBoxWidthPx
				: PROFILE_MODAL_DEFAULT_SCALE);
		const bannerMaskImage = `radial-gradient(circle ${cutoutRadiusPx.toFixed(2)}px at ${cutoutCxPct}% ${cutoutCyPct}%, transparent 0, transparent ${(cutoutRadiusPx - 0.5).toFixed(2)}px, #000 ${cutoutRadiusPx.toFixed(2)}px)`;
		const setMeasuredBannerElement = useCallback((node: HTMLDivElement | null) => {
			setBannerElement(node);
			if (!node) return;
			setBannerWidth(node.getBoundingClientRect().width);
		}, []);
		const mergedBannerRef = useMergeRefs<HTMLDivElement>([bannerHoverRef, setMeasuredBannerElement]);
		useEffect(() => {
			if (!bannerElement) return;
			const ownerWindow = bannerElement.ownerDocument.defaultView ?? window;
			const measure = () => setBannerWidth(bannerElement.getBoundingClientRect().width);
			measure();
			if (typeof ownerWindow.ResizeObserver === 'undefined') return;
			const resizeObserver = new ownerWindow.ResizeObserver((entries) => {
				const entry = entries[0];
				setBannerWidth(entry?.contentRect.width ?? bannerElement.getBoundingClientRect().width);
			});
			resizeObserver.observe(bannerElement);
			return () => resizeObserver.disconnect();
		}, [bannerElement]);
		const avatarSize = PROFILE_MODAL_GEOMETRY.avatarSizePx * avatarScale;
		const avatarContainerStyle = useMemo<React.CSSProperties>(
			() => ({
				top: PROFILE_MODAL_GEOMETRY.avatarTopPx * avatarScale,
				left: PROFILE_MODAL_GEOMETRY.avatarLeftPx * avatarScale,
				borderWidth: PROFILE_MODAL_GEOMETRY.avatarBorderPx * avatarScale,
			}),
			[avatarScale],
		);
		const menuUrlOptions = {user, profile, profileContext, previewOverrides};
		const hasAvatarMenu = Boolean(getUserMenuAvatarUrl(menuUrlOptions));
		const hasBannerMenu = Boolean(getUserMenuBannerUrl(menuUrlOptions));
		const renderAvatarMenu = useCallback(
			({onClose}: {onClose: () => void}) => (
				<UserImageMenuItems
					user={user}
					profile={profile}
					profileContext={profileContext}
					previewOverrides={previewOverrides}
					onClose={onClose}
					variant="avatar"
					data-flx="user.user-profile-modal.render-avatar-menu.user-image-menu-items"
				/>
			),
			[user, profile, profileContext, previewOverrides],
		);
		const renderBannerMenu = useCallback(
			({onClose}: {onClose: () => void}) => (
				<UserImageMenuItems
					user={user}
					profile={profile}
					profileContext={profileContext}
					previewOverrides={previewOverrides}
					onClose={onClose}
					variant="banner"
					data-flx="user.user-profile-modal.render-banner-menu.user-image-menu-items"
				/>
			),
			[user, profile, profileContext, previewOverrides],
		);
		const handleImageContextMenu = useCallback(
			(
				event: React.MouseEvent<HTMLElement>,
				hasMenu: boolean,
				renderMenu: (props: {onClose: () => void}) => React.ReactNode,
			) => {
				if (!hasMenu) return;
				ContextMenuCommands.openFromEvent(event, renderMenu);
			},
			[],
		);
		const handleImageKeyDown = useCallback(
			(
				event: React.KeyboardEvent<HTMLElement>,
				hasMenu: boolean,
				renderMenu: (props: {onClose: () => void}) => React.ReactNode,
			) => {
				if (!hasMenu || !isKeyboardContextMenuTrigger(event)) return;
				event.preventDefault();
				event.stopPropagation();
				ContextMenuCommands.openForElement(event.currentTarget, renderMenu);
			},
			[],
		);
		const bannerContent = (
			<div
				className={userProfileModalStyles.bannerImage}
				style={{
					position: 'absolute',
					inset: 0,
					backgroundColor: bannerColor,
					maskImage: bannerMaskImage,
					WebkitMaskImage: bannerMaskImage,
					maskRepeat: 'no-repeat',
					WebkitMaskRepeat: 'no-repeat',
				}}
				data-flx="user.user-profile-modal.profile-media-header.div"
			>
				{resolvedBannerImgUrl && (
					<img
						key={resolvedBannerImgUrl}
						src={resolvedBannerImgUrl}
						alt=""
						aria-hidden="true"
						draggable={false}
						loading="eager"
						decoding="async"
						onError={handleBannerImgError}
						style={{
							width: '100%',
							height: '100%',
							objectFit: 'cover',
							objectPosition: 'center',
							display: 'block',
							opacity: 1,
						}}
					/>
				)}
			</div>
		);
		const avatarContent = (
			<StatusAwareAvatar
				size={avatarSize / getAppRemScale()}
				user={user}
				avatarUrl={avatarUrl}
				hoverAvatarUrl={hoverAvatarUrl}
				disableDecorationFrame
				forceAnimate
				forceAnimateIgnoringSettings
				data-flx="user.user-profile-modal.profile-media-header.status-aware-avatar"
			/>
		);
		return (
			<header style={PROFILE_MODAL_GEOMETRY_STYLE} data-flx="user.user-profile-modal.profile-media-header.header">
				<FocusRing enabled={hasBannerMenu} data-flx="user.user-profile-modal.profile-media-header.focus-ring">
					{/* biome-ignore lint/a11y/noStaticElementInteractions: the banner only takes role="button"/tabIndex when an image menu exists, and the element stays mounted either way so the banner image is never refetched. */}
					{/* biome-ignore lint/a11y/useAriaPropsSupportedByRole: aria-label is set only alongside role="button". */}
					<div
						ref={mergedBannerRef}
						className={userProfileModalStyles.bannerContainer}
						onContextMenu={
							hasBannerMenu ? (event) => handleImageContextMenu(event, hasBannerMenu, renderBannerMenu) : undefined
						}
						onKeyDown={
							hasBannerMenu ? (event) => handleImageKeyDown(event, hasBannerMenu, renderBannerMenu) : undefined
						}
						role={hasBannerMenu ? 'button' : undefined}
						tabIndex={hasBannerMenu ? 0 : undefined}
						aria-label={hasBannerMenu ? i18n._(OPEN_BANNER_OPTIONS_DESCRIPTOR) : undefined}
						data-flx="user.user-profile-modal.profile-media-header.button.image-key-down"
					>
						{bannerContent}
						{effectClass && (
							<div
								aria-hidden="true"
								data-sync-deco="true"
								className={effectClass}
								style={{
									position: 'absolute',
									inset: 0,
									pointerEvents: 'none',
									zIndex: 1,
									maskImage: bannerMaskImage,
									WebkitMaskImage: bannerMaskImage,
									maskRepeat: 'no-repeat',
									WebkitMaskRepeat: 'no-repeat',
								}}
							/>
						)}
						{showGifIndicator && <GifIndicator data-flx="user.user-profile-modal.profile-media-header.gif-indicator" />}
					</div>
				</FocusRing>
				<div
					className={userProfileModalStyles.headerContainer}
					data-flx="user.user-profile-modal.profile-media-header.div--3"
				>
					<FocusRing
						enabled={hasAvatarMenu}
						ringClassName={userProfileModalStyles.avatarFocusRing}
						data-flx="user.user-profile-modal.profile-media-header.focus-ring--2"
					>
						{/* biome-ignore lint/a11y/noStaticElementInteractions: the avatar frame only takes role="button"/tabIndex when an image menu exists, and the element stays mounted either way so the avatar is never refetched. */}
						{/* biome-ignore lint/a11y/useAriaPropsSupportedByRole: aria-label is set only alongside role="button". */}
						<div
							data-sync-deco={frameClass ? 'true' : undefined}
							className={clsx(
								userProfileModalStyles.avatarContainer,
								frameClass && getDecorationProfileFrameClass(),
								frameClass,
							)}
							style={avatarContainerStyle}
							onContextMenu={
								hasAvatarMenu ? (event) => handleImageContextMenu(event, hasAvatarMenu, renderAvatarMenu) : undefined
							}
							onKeyDown={
								hasAvatarMenu ? (event) => handleImageKeyDown(event, hasAvatarMenu, renderAvatarMenu) : undefined
							}
							role={hasAvatarMenu ? 'button' : undefined}
							tabIndex={hasAvatarMenu ? 0 : undefined}
							aria-label={hasAvatarMenu ? i18n._(OPEN_AVATAR_OPTIONS_DESCRIPTOR) : undefined}
							data-flx="user.user-profile-modal.profile-media-header.button.image-key-down--2"
						>
							{avatarContent}
						</div>
					</FocusRing>
					<div
						className={userProfileModalStyles.actionButtonsContainer}
						data-flx="user.user-profile-modal.profile-media-header.div--5"
					>
						{renderActionButtons()}
					</div>
				</div>
			</header>
		);
	},
);
