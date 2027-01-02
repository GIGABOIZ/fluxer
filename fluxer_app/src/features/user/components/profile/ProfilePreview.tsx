// SPDX-License-Identifier: AGPL-3.0-or-later

import {CustomStatusDisplay} from '@app/features/app/components/shared/custom_status_display/CustomStatusDisplay';
import {fetchAccountLikes} from '@app/features/auth/utils/SyncAccountRecoveryClient';
import {usePresenceCustomStatus} from '@app/features/presence/hooks/usePresenceCustomStatus';
import Guilds from '@app/features/guild/state/Guilds';
import type {GuildMember} from '@app/features/member/models/GuildMember';
import {Button} from '@app/features/ui/button/Button';
import * as ModalCommands from '@app/features/ui/commands/ModalCommands';
import {modal} from '@app/features/ui/commands/ModalCommands';
import FocusRing from '@app/features/ui/focus_ring/FocusRing';
import {Tooltip} from '@app/features/ui/tooltip/Tooltip';
import {UserProfileModal} from '@app/features/user/components/modals/UserProfileModal';
import {UserProfileBadges} from '@app/features/user/components/popouts/UserProfileBadges';
import {
	UserProfileMembershipInfo,
	UserProfilePreviewBio,
	UserProfileTimezoneInfo,
} from '@app/features/user/components/popouts/UserProfileShared';
import {ProfileConnectedAccounts} from '@app/features/user/components/profile/ProfileConnectedAccounts';
import styles from '@app/features/user/components/profile/ProfilePreview.module.css';
import {ProfileCardBanner} from '@app/features/user/components/profile/profile_card/ProfileCardBanner';
import {ProfileCardLayout} from '@app/features/user/components/profile/profile_card/ProfileCardLayout';
import {ProfileCardUserInfo} from '@app/features/user/components/profile/profile_card/ProfileCardUserInfo';
import {useProfileCardDisplayState} from '@app/features/user/components/profile/useProfileCardDisplayState';
import {useAutoplayExpandedProfileAnimations} from '@app/features/user/hooks/useAutoplayExpandedProfileAnimations';
import {useOwnProfileBadges} from '@app/features/user/hooks/useOwnProfileBadges';
import type {Profile} from '@app/features/user/models/Profile';
import type {User} from '@app/features/user/models/User';
import type {CustomStatus} from '@app/features/user/state/CustomStatus';
import * as NicknameUtils from '@app/features/user/utils/NicknameUtils';
import type {ProfilePreviewOverrides} from '@app/features/user/utils/ProfileDisplayUtils';
import {createMockProfile} from '@app/features/user/utils/ProfileUtils';
import {YOU_CAN_T_MESSAGE_YOURSELF_DESCRIPTOR} from '@app/features/user/utils/UserMessageDescriptors';
import type {ProfileBadgeResponse} from '@fluxer/schema/src/domains/user/ProfileBadgeSchemas';
import type {UserProfile} from '@fluxer/schema/src/domains/user/UserResponseSchemas';
import {msg} from '@lingui/core/macro';
import {Trans, useLingui} from '@lingui/react/macro';
import {ChatTeardropIcon} from '@phosphor-icons/react';
import {observer} from 'mobx-react-lite';
import type React from 'react';
import {useCallback, useEffect, useMemo, useState} from 'react';

const PROFILE_PREVIEW_PRESS_ENTER_TO_OPEN_FULL_PREVIEW_DESCRIPTOR = msg({
	message: 'Profile preview (press Enter to open full preview)',
	comment: 'Label in the user settings profile preview.',
});

function formatCompactCount(count: number): string {
	if (count >= 1_000_000) {
		const m = count / 1_000_000;
		return `${Number.isInteger(m) ? m : m.toFixed(1).replace(/\.0$/, '')}M`;
	}
	if (count >= 1_000) {
		const k = count / 1_000;
		return `${Number.isInteger(k) ? k : k.toFixed(1).replace(/\.0$/, '')}k`;
	}
	return String(count);
}

function formatShortAge(createdAt: Date): string {
	const days = Math.max(0, Math.floor((Date.now() - createdAt.getTime()) / 86_400_000));
	if (days >= 365) return `${Math.floor(days / 365)}y`;
	if (days >= 30) return `${Math.floor(days / 30)}mo`;
	if (days >= 1) return `${days}d`;
	return 'New';
}

interface ProfilePreviewProps {
	user: User;
	previewAvatarUrl?: string | null;
	previewBannerUrl?: string | null;
	hasClearedAvatar?: boolean;
	hasClearedBanner?: boolean;
	previewBio?: string | null;
	previewPronouns?: string | null;
	previewAccentColor?: number | null;
	previewTimezoneOffset?: number | null;
	previewGlobalName?: string | null;
	previewNick?: string | null;
	guildId?: string | null;
	guildMember?: GuildMember | null;
	guildMemberProfile?: UserProfile | null;
	previewProfileBadges?: ReadonlyArray<ProfileBadgeResponse>;
	ignoreGuildAvatarInPreview?: boolean;
	ignoreGuildBannerInPreview?: boolean;
	showMembershipInfo?: boolean;
	showMessageButton?: boolean;
	showPreviewLabel?: boolean;
	previewCustomStatus?: CustomStatus | null;
	onAvatarClick?: () => void;
}

export const ProfilePreview: React.FC<ProfilePreviewProps> = observer(
	({
		user,
		previewAvatarUrl,
		previewBannerUrl,
		hasClearedAvatar,
		hasClearedBanner,
		previewBio,
		previewPronouns,
		previewAccentColor,
		previewTimezoneOffset,
		previewGlobalName,
		previewNick,
		guildId,
		guildMember,
		guildMemberProfile,
		previewProfileBadges,
		ignoreGuildAvatarInPreview,
		ignoreGuildBannerInPreview,
		showMembershipInfo = true,
		showMessageButton = true,
		showPreviewLabel = true,
		previewCustomStatus,
		onAvatarClick,
	}) => {
		const {i18n} = useLingui();
		const [likesCount, setLikesCount] = useState<number | null>(null);
		const [connectionsCount, setConnectionsCount] = useState<number>(0);

		useEffect(() => {
			let cancelled = false;
			setLikesCount(null);
			void fetchAccountLikes(user.id).then((summary) => {
				if (!cancelled && summary) setLikesCount(summary.count);
			});
			return () => {
				cancelled = true;
			};
		}, [user.id]);

		const previewOverrides = useMemo<ProfilePreviewOverrides>(
			() => ({
				previewAvatarUrl,
				previewBannerUrl,
				hasClearedAvatar,
				hasClearedBanner,
				ignoreGuildAvatar: ignoreGuildAvatarInPreview,
				ignoreGuildBanner: ignoreGuildBannerInPreview,
			}),
			[
				previewAvatarUrl,
				previewBannerUrl,
				hasClearedAvatar,
				hasClearedBanner,
				ignoreGuildAvatarInPreview,
				ignoreGuildBannerInPreview,
			],
		);
		const isCommunityProfile = Boolean(guildId && guildMemberProfile);
		const cachedProfileBadges = useOwnProfileBadges(user.id);
		const profileBadges = previewProfileBadges ?? cachedProfileBadges;
		const previewUser = useMemo(() => {
			const globalName = previewGlobalName !== undefined ? previewGlobalName : user.globalName;
			if (isCommunityProfile) {
				return user.withUpdates({global_name: globalName});
			}
			const bio = previewBio !== undefined ? previewBio : user.bio;
			const pronouns = previewPronouns !== undefined ? previewPronouns : user.pronouns;
			return user.withUpdates({bio, pronouns, global_name: globalName});
		}, [user, previewBio, previewPronouns, previewGlobalName, isCommunityProfile]);
		const mockProfile = useMemo(() => {
			if (isCommunityProfile && guildId && guildMemberProfile) {
				const globalProfile = createMockProfile(previewUser, {
					previewTimezoneOffset,
					profileBadges,
				});
				return globalProfile.withGuildId(guildId).withUpdates({
					guild_member: guildMember?.toJSON(),
					guild_member_profile: {
						bio: previewBio !== undefined ? previewBio : guildMemberProfile.bio,
						banner: previewBannerUrl || guildMemberProfile.banner,
						pronouns: previewPronouns !== undefined ? previewPronouns : guildMemberProfile.pronouns,
						accent_color: previewAccentColor !== undefined ? previewAccentColor : guildMemberProfile.accent_color,
					},
				});
			}
			return createMockProfile(previewUser, {
				previewBannerUrl,
				hasClearedBanner,
				previewBio,
				previewPronouns,
				previewAccentColor,
				previewTimezoneOffset,
				profileBadges,
			});
		}, [
			previewUser,
			previewBannerUrl,
			hasClearedBanner,
			previewBio,
			previewPronouns,
			previewAccentColor,
			previewTimezoneOffset,
			profileBadges,
			guildId,
			guildMember,
			guildMemberProfile,
			isCommunityProfile,
		]);
		const shouldAutoplayProfileAnimations = useAutoplayExpandedProfileAnimations();
		const {
			avatarUrl: finalAvatarUrl,
			hoverAvatarUrl: finalHoverAvatarUrl,
			bannerUrl: finalBannerUrl,
			hoverBannerUrl: finalHoverBannerUrl,
			accentColor,
		} = useProfileCardDisplayState({
			user,
			profile: mockProfile,
			guildId,
			guildMember,
			guildMemberProfile: mockProfile.getGuildMemberProfile() ?? guildMemberProfile,
			previewOverrides,
			accentUser: previewUser,
		});
		const openMockProfile = useCallback(() => {
			ModalCommands.push(
				modal(() => (
					<UserProfileModal
						userId={user.id}
						guildId={guildId || undefined}
						disableEditProfile={true}
						previewOverrides={{
							previewAvatarUrl,
							previewBannerUrl,
							previewAccentColor,
							hasClearedAvatar,
							hasClearedBanner,
							ignoreGuildAvatar: ignoreGuildAvatarInPreview,
							ignoreGuildBanner: ignoreGuildBannerInPreview,
						}}
						previewUser={previewUser}
						previewProfile={mockProfile}
						data-flx="user.profile.profile-preview.open-mock-profile.user-profile-modal"
					/>
				)),
			);
		}, [
			user.id,
			guildId,
			previewAvatarUrl,
			previewBannerUrl,
			previewAccentColor,
			hasClearedAvatar,
			hasClearedBanner,
			ignoreGuildAvatarInPreview,
			ignoreGuildBannerInPreview,
			previewUser,
			mockProfile,
		]);
		const pronouns = previewPronouns !== undefined ? previewPronouns : user.pronouns;
		const displayName =
			previewNick || (guildId ? NicknameUtils.getNickname(previewUser, guildId) : previewUser.displayName);
		const selectedGuild = guildId ? Guilds.getGuild(guildId) : null;
		const hasPreviewStatus = previewCustomStatus !== undefined;
		const liveCustomStatus = usePresenceCustomStatus({userId: user.id, enabled: !hasPreviewStatus});
		const effectiveCustomStatus = hasPreviewStatus ? previewCustomStatus : liveCustomStatus;
		const hasMetaSection = Boolean(mockProfile.timezoneOffset != null || showMembershipInfo);
		const hasBothMeta = Boolean(mockProfile.timezoneOffset != null && showMembershipInfo);
		const badgeCount = mockProfile.profileBadges.length;
		const accountAgeShort = formatShortAge(user.createdAt);

		const handlePreviewKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
			if (event.key === 'Enter' || event.key === ' ') {
				event.preventDefault();
				openMockProfile();
			}
		};

		return (
			<FocusRing offset={-2} data-flx="user.profile.profile-preview.focus-ring">
				<div
					className={styles.previewInteractive}
					role="group"
					aria-label={i18n._(PROFILE_PREVIEW_PRESS_ENTER_TO_OPEN_FULL_PREVIEW_DESCRIPTOR)}
					onKeyDown={handlePreviewKeyDown}
					data-flx="user.profile.profile-preview.preview-interactive.preview-key-down"
				>
					<ProfileCardLayout
						borderColor={accentColor}
						userId={user.id}
						showPreviewLabel={showPreviewLabel}
						className={styles.previewCard}
						data-flx="user.profile.profile-preview.profile-card-layout"
					>
						<ProfileCardBanner
							bannerUrl={finalBannerUrl}
							hoverBannerUrl={finalHoverBannerUrl}
							bannerColor={accentColor}
							user={user}
							avatarUrl={finalAvatarUrl}
							hoverAvatarUrl={finalHoverAvatarUrl}
							isClickable={true}
							onAvatarClick={onAvatarClick ?? openMockProfile}
							data-flx="user.profile.profile-preview.profile-card-banner"
						/>
						<UserProfileBadges
							badges={mockProfile.profileBadges}
							data-flx="user.profile.profile-preview.user-profile-badges"
						/>

						<div className={styles.bodySection}>
							<div className={styles.identityBlock}>
								<ProfileCardUserInfo
									displayName={displayName}
									user={previewUser}
									pronouns={pronouns}
									showUsername={true}
									isClickable={true}
									onDisplayNameClick={openMockProfile}
									onUsernameClick={openMockProfile}
									data-flx="user.profile.profile-preview.profile-card-user-info"
								/>
								{effectiveCustomStatus && (
									<div
										className={styles.profileCustomStatus}
										data-flx="user.profile.profile-preview.profile-custom-status"
									>
										<CustomStatusDisplay
											customStatus={effectiveCustomStatus}
											className={styles.profileCustomStatusText}
											allowJumboEmoji
											maxLines={2}
											alwaysAnimate={shouldAutoplayProfileAnimations}
											data-flx="user.profile.profile-preview.profile-custom-status-text"
										/>
									</div>
								)}
							</div>

							{/* Compact real-data stats strip */}
							<div className={styles.statsStrip} aria-label="Profile statistics">
								<div className={styles.statPill}>
									<span className={styles.statValue}>{accountAgeShort}</span>
									<span className={styles.statLabel}>Joined</span>
								</div>
								<div className={styles.statPill}>
									<span className={styles.statValue}>{badgeCount}</span>
									<span className={styles.statLabel}>Badges</span>
								</div>
								<div className={styles.statPill}>
									<span className={`${styles.statValue} ${styles.statValueAccent}`}>
										{likesCount === null ? '—' : formatCompactCount(likesCount)}
									</span>
									<span className={styles.statLabel}>Likes</span>
								</div>
								{connectionsCount > 0 && (
									<div className={styles.statPill}>
										<span className={styles.statValue}>{connectionsCount}</span>
										<span className={styles.statLabel}>Linked</span>
									</div>
								)}
							</div>

							<div className={styles.sectionDivider} aria-hidden="true" />

							<UserProfilePreviewBio
								profile={mockProfile}
								onShowMore={openMockProfile}
								showHeading={true}
								showEmptyState={true}
								data-flx="user.profile.profile-preview.user-profile-preview-bio"
							/>

							{hasMetaSection && (
								<>
									<div className={styles.sectionDivider} aria-hidden="true" />
									<div className={styles.metaSurface}>
										<UserProfileTimezoneInfo
											profile={mockProfile}
											data-flx="user.profile.profile-preview.user-profile-timezone-info"
										/>
										{hasBothMeta && <div className={styles.metaDivider} aria-hidden="true" />}
										{showMembershipInfo && (
											<UserProfileMembershipInfo
												profile={{...mockProfile, guild: selectedGuild, guildMember} as Profile}
												user={previewUser}
												data-flx="user.profile.profile-preview.user-profile-membership-info"
											/>
										)}
									</div>
								</>
							)}

							{connectionsCount > 0 && <div className={styles.sectionDivider} aria-hidden="true" />}
							<ProfileConnectedAccounts
								userId={user.id}
								variant="chips"
								showHeading={true}
								onLoadedCount={setConnectionsCount}
							/>
						</div>

						{showMessageButton && (
							<div className={styles.footerRow}>
								<Tooltip
									text={i18n._(YOU_CAN_T_MESSAGE_YOURSELF_DESCRIPTOR)}
									maxWidth="xl"
									data-flx="user.profile.profile-preview.tooltip"
								>
									<div
										className={styles.messageButtonWrapper}
										data-flx="user.profile.profile-preview.message-button-wrapper"
									>
										<Button
											small={true}
											fitContainer={true}
											leftIcon={
												<ChatTeardropIcon
													className={styles.messageIcon}
													data-flx="user.profile.profile-preview.message-icon"
												/>
											}
											disabled={true}
											data-flx="user.profile.profile-preview.button"
										>
											<Trans context="message-action">Message</Trans>
										</Button>
									</div>
								</Tooltip>
								<button type="button" className={styles.expandHint} onClick={openMockProfile}>
									Full
								</button>
							</div>
						)}
					</ProfileCardLayout>
				</div>
			</FocusRing>
		);
	},
);
