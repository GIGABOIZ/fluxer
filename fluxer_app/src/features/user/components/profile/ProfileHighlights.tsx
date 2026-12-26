// SPDX-License-Identifier: AGPL-3.0-or-later

import {getStatusTypeLabel} from '@app/features/app/constants/AppConstants';
import Authentication from '@app/features/auth/state/Authentication';
import Presence from '@app/features/presence/state/Presence';
import Relationships from '@app/features/relationship/state/Relationships';
import * as ModalCommands from '@app/features/ui/commands/ModalCommands';
import {modal} from '@app/features/ui/commands/ModalCommands';
import MobileLayout from '@app/features/ui/state/MobileLayout';
import {openUserSettingsModal} from '@app/features/user/commands/UserSettingsModalCommands';
import {CustomStatusBottomSheet} from '@app/features/user/components/modals/CustomStatusBottomSheet';
import {CustomStatusModal} from '@app/features/user/components/modals/CustomStatusModal';
import {getMutualGroupChannels} from '@app/features/user/components/modals/user_profile_modal/MutualItemsUtils';
import type {ProfileTab} from '@app/features/user/components/modals/user_profile_modal/UserProfileModalShared';
import styles from '@app/features/user/components/profile/ProfileHighlights.module.css';
import {SyncFounderBadge, SyncVerifiedBadge} from '@app/features/user/components/SyncVerifiedBadge';
import type {Profile} from '@app/features/user/models/Profile';
import type {User} from '@app/features/user/models/User';
import * as DateUtils from '@app/features/user/utils/DateFormatting';
import {
	getSyncProfileShareUrl,
	isSyncFounderUser,
	isSyncRgbDecoratedUser,
} from '@app/features/user/utils/SyncDecorationUtils';
import {RelationshipTypes, UserFlags} from '@fluxer/constants/src/UserConstants';
import {useLingui} from '@lingui/react/macro';
import {
	BugIcon,
	CalendarHeartIcon,
	CheckIcon,
	ClockIcon,
	CopyIcon,
	DeviceMobileIcon,
	HandshakeIcon,
	HashIcon,
	MedalIcon,
	PaletteIcon,
	PencilSimpleIcon,
	ShareNetworkIcon,
	ShieldStarIcon,
	SmileyIcon,
	UsersIcon,
	UsersThreeIcon,
} from '@phosphor-icons/react';
import {clsx} from 'clsx';
import {observer} from 'mobx-react-lite';
import type React from 'react';
import {useCallback, useEffect, useRef, useState} from 'react';

interface ProfileHighlightsProps {
	user: User;
	profile: Profile;
	memberRolesCount?: number;
	onNavigateTab?: (tab: ProfileTab) => void;
	compact?: boolean;
}

function formatAccountAge(createdAt: Date): {value: string; detail: string} {
	const diffMs = Math.max(0, Date.now() - createdAt.getTime());
	const days = Math.floor(diffMs / 86_400_000);
	if (days >= 365) {
		const years = Math.floor(days / 365);
		const months = Math.floor((days % 365) / 30);
		return {
			value: months > 0 ? `${years}y ${months}mo` : `${years}y`,
			detail: `Joined ${DateUtils.getFormattedShortDate(createdAt)}`,
		};
	}
	if (days >= 30) {
		const months = Math.floor(days / 30);
		return {
			value: `${months}mo`,
			detail: `Joined ${DateUtils.getFormattedShortDate(createdAt)}`,
		};
	}
	if (days >= 1) {
		return {
			value: `${days}d`,
			detail: `Joined ${DateUtils.getFormattedShortDate(createdAt)}`,
		};
	}
	return {value: 'Today', detail: 'Brand new member'};
}

function formatColorHex(raw: number | string | null | undefined): string | null {
	if (raw == null) return null;
	if (typeof raw === 'number' && Number.isFinite(raw)) {
		return `#${(raw & 0xffffff).toString(16).padStart(6, '0').toUpperCase()}`;
	}
	if (typeof raw === 'string') {
		const cleaned = raw.trim().replace(/^#/, '');
		if (/^[0-9a-f]{6}$/i.test(cleaned)) {
			return `#${cleaned.toUpperCase()}`;
		}
	}
	return null;
}

async function copyText(text: string): Promise<boolean> {
	try {
		if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
			await navigator.clipboard.writeText(text);
			return true;
		}
	} catch {
		// Fall through to legacy copy
	}
	try {
		const el = document.createElement('textarea');
		el.value = text;
		el.setAttribute('readonly', '');
		el.style.position = 'fixed';
		el.style.opacity = '0';
		document.body.appendChild(el);
		el.select();
		const ok = document.execCommand('copy');
		el.remove();
		return ok;
	} catch {
		return false;
	}
}

export const ProfileHighlights: React.FC<ProfileHighlightsProps> = observer(
	({user, profile, memberRolesCount = 0, onNavigateTab, compact = false}) => {
		const {i18n} = useLingui();
		const [copiedKey, setCopiedKey] = useState<string | null>(null);
		const [statusSheetOpen, setStatusSheetOpen] = useState(false);
		const copyTimerRef = useRef<number | null>(null);

		useEffect(() => {
			return () => {
				if (copyTimerRef.current !== null) {
					window.clearTimeout(copyTimerRef.current);
				}
			};
		}, []);

		const flashCopied = useCallback((key: string) => {
			setCopiedKey(key);
			if (copyTimerRef.current !== null) {
				window.clearTimeout(copyTimerRef.current);
			}
			copyTimerRef.current = window.setTimeout(() => setCopiedKey(null), 1600);
		}, []);

		const handleCopy = useCallback(
			async (key: string, value: string) => {
				if (await copyText(value)) {
					flashCopied(key);
				}
			},
			[flashCopied],
		);

		const handleShare = useCallback(async () => {
			const url = getSyncProfileShareUrl(user.id);
			if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
				try {
					await navigator.share({
						title: `${user.displayName || user.username} on SYNC`,
						url,
					});
					return;
				} catch {
					// User cancelled or share unsupported — copy link instead
				}
			}
			if (await copyText(url)) {
				flashCopied('share');
			}
		}, [flashCopied, user.displayName, user.id, user.username]);

		const handleEditProfile = useCallback(() => {
			ModalCommands.pop();
			openUserSettingsModal();
		}, []);

		const handleEditStatus = useCallback(() => {
			if (MobileLayout.isMobileLayout()) {
				setStatusSheetOpen(true);
				return;
			}
			ModalCommands.push(modal(() => <CustomStatusModal />));
		}, []);

		const isCurrentUser = user.id === Authentication.currentUserId;
		const status = Presence.getStatus(user.id);
		const isMobile = Presence.isMobile(user.id);
		const statusLabel = getStatusTypeLabel(i18n, status);
		const statusDotClass =
			status === 'online'
				? styles.statusOnline
				: status === 'idle'
					? styles.statusIdle
					: status === 'dnd'
						? styles.statusDnd
						: undefined;

		const relationship = Relationships.getRelationship(user.id);
		const friendsSince =
			relationship && relationship.type === RelationshipTypes.FRIEND && !Number.isNaN(relationship.since.getTime())
				? relationship.since
				: null;

		const age = formatAccountAge(user.createdAt);
		const effectiveProfile = profile.getEffectiveProfile();
		const mutualFriendsCount = profile.mutualFriends?.length ?? 0;
		const mutualGuildsCount = profile.mutualGuilds?.length ?? 0;
		const mutualGroupsCount = getMutualGroupChannels(user.id).length;
		const totalMutualSpaces = mutualGuildsCount + mutualGroupsCount;
		const badgeCount = profile.profileBadges.length + (profile.hiddenProfileBadgeCount ?? 0);

		const isFounder = isSyncFounderUser(user);
		const isVerified = isSyncRgbDecoratedUser(user);
		const flagBits = (() => {
			try {
				return BigInt(user.flags ?? 0);
			} catch {
				return 0n;
			}
		})();
		const isStaff = (typeof user.isStaff === 'function' && user.isStaff()) || (flagBits & UserFlags.STAFF) !== 0n;
		const isPartner = (flagBits & UserFlags.PARTNER) !== 0n;
		const isBugHunter = (flagBits & UserFlags.BUG_HUNTER) !== 0n;

		// Build real, deduplicated color swatch strip from user/profile colors
		const swatches: Array<{label: string; hex: string}> = [];
		const seenHex = new Set<string>();
		const pushSwatch = (label: string, raw: number | string | null | undefined) => {
			const hex = formatColorHex(raw);
			if (!hex || seenHex.has(hex)) return;
			seenHex.add(hex);
			swatches.push({label, hex});
		};
		pushSwatch('Accent', effectiveProfile?.accent_color ?? user.accentColor);
		pushSwatch('Banner', effectiveProfile?.banner_color ?? user.bannerColor);
		pushSwatch('Avatar', user.avatarColor);

		const hasDistinctions = isFounder || isVerified || isStaff || isPartner || isBugHunter;

		return (
			<section className={styles.root} aria-label="Profile highlights">
				{/* Unified Profile ID Action Bar */}
				<div className={styles.actionsShell}>
					{isCurrentUser && (
						<div className={styles.selfActionsRow}>
							<button type="button" className={styles.editProfileBtn} onClick={handleEditProfile}>
								<PencilSimpleIcon size={14} weight="bold" />
								<span>Edit Profile</span>
							</button>
							<button type="button" className={styles.statusBtn} onClick={handleEditStatus}>
								<SmileyIcon size={14} weight="bold" />
								<span>Set Status</span>
							</button>
						</div>
					)}
					<div className={styles.actionsBar} role="group" aria-label="Profile quick actions">
						<button
							type="button"
							className={clsx(styles.actionChip, copiedKey === 'tag' && styles.actionChipSuccess)}
							data-sync-copied={copiedKey === 'tag' ? 'true' : undefined}
							title={`Copy @${user.tag}`}
							onClick={() => void handleCopy('tag', user.tag)}
						>
							{copiedKey === 'tag' ? <CheckIcon size={14} weight="bold" /> : <CopyIcon size={14} weight="bold" />}
							<span className={styles.actionChipLabel}>{copiedKey === 'tag' ? 'Copied' : 'Username'}</span>
						</button>
						<button
							type="button"
							className={clsx(styles.actionChip, copiedKey === 'id' && styles.actionChipSuccess)}
							data-sync-copied={copiedKey === 'id' ? 'true' : undefined}
							title={`Copy ID ${user.id}`}
							onClick={() => void handleCopy('id', user.id)}
						>
							{copiedKey === 'id' ? <CheckIcon size={14} weight="bold" /> : <HashIcon size={14} weight="bold" />}
							<span className={styles.actionChipLabel}>{copiedKey === 'id' ? 'Copied' : 'Copy ID'}</span>
						</button>
						<button
							type="button"
							className={clsx(styles.actionChip, copiedKey === 'share' && styles.actionChipSuccess)}
							data-sync-copied={copiedKey === 'share' ? 'true' : undefined}
							title="Share profile link"
							onClick={() => void handleShare()}
						>
							{copiedKey === 'share' ? (
								<CheckIcon size={14} weight="bold" />
							) : (
								<ShareNetworkIcon size={14} weight="bold" />
							)}
							<span className={styles.actionChipLabel}>{copiedKey === 'share' ? 'Copied' : 'Share'}</span>
						</button>
					</div>
				</div>

				{/* Official SYNC distinction highlight cards */}
				{hasDistinctions && (
					<div className={styles.distinctionsList}>
						{isFounder && (
							<div className={clsx(styles.distinctionCard, styles.distinctionFounder)}>
								<div className={styles.distinctionIcon}>
									<SyncFounderBadge size={20} />
								</div>
								<div className={styles.distinctionText}>
									<span className={styles.distinctionTitle}>Founder of SYNC</span>
									<span className={styles.distinctionSub}>Creator & owner of the SYNC platform</span>
								</div>
							</div>
						)}
						{(isVerified || isStaff) && !isFounder && (
							<div className={clsx(styles.distinctionCard, styles.distinctionVerified)}>
								<div className={styles.distinctionIcon}>
									<SyncVerifiedBadge size={18} />
								</div>
								<div className={styles.distinctionText}>
									<span className={styles.distinctionTitle}>
										{isStaff ? 'SYNC Core Staff & Verified' : 'Verified SYNC Member'}
									</span>
									<span className={styles.distinctionSub}>
										{isStaff ? 'Official moderator & platform staff' : 'Recognized official community identity'}
									</span>
								</div>
							</div>
						)}
						{isPartner && (
							<div className={clsx(styles.distinctionCard, styles.distinctionPartner)}>
								<div className={styles.distinctionIcon}>
									<ShieldStarIcon size={18} weight="fill" color="#a8ff00" />
								</div>
								<div className={styles.distinctionText}>
									<span className={styles.distinctionTitle}>SYNC Partner</span>
									<span className={styles.distinctionSub}>Featured community partner</span>
								</div>
							</div>
						)}
						{isBugHunter && (
							<div className={styles.distinctionCard}>
								<div className={styles.distinctionIcon}>
									<BugIcon size={18} weight="fill" color="#ffe600" />
								</div>
								<div className={styles.distinctionText}>
									<span className={styles.distinctionTitle}>Bug Hunter</span>
									<span className={styles.distinctionSub}>Helped squash bugs and harden SYNC</span>
								</div>
							</div>
						)}
					</div>
				)}

				{/* Real-data Stats Bento Grid */}
				<div className={styles.statsGrid}>
					<div className={styles.statTile}>
						<span className={styles.statLabel}>
							Status
							{isMobile && status !== 'offline' && status !== 'invisible' && <DeviceMobileIcon size={11} weight="bold" />}
						</span>
						<span className={styles.statValue}>
							<span className={clsx(styles.statusDot, statusDotClass)} aria-hidden="true" />
							{statusLabel}
						</span>
						{isMobile && status !== 'offline' && status !== 'invisible' && (
							<span className={styles.statMeta}>Active on mobile</span>
						)}
					</div>

					<div className={styles.statTile}>
						<span className={styles.statLabel}>
							<ClockIcon size={11} weight="bold" />
							Account Age
						</span>
						<span className={styles.statValue}>{age.value}</span>
						<span className={styles.statMeta}>{age.detail}</span>
					</div>

					{friendsSince && (
						<div className={styles.statTile}>
							<span className={styles.statLabel}>
								<CalendarHeartIcon size={11} weight="bold" />
								Friends Since
							</span>
							<span className={styles.statValue}>{DateUtils.getFormattedShortDate(friendsSince)}</span>
							<span className={styles.statMeta}>Connected on SYNC</span>
						</div>
					)}

					{!isCurrentUser && !user.bot && (
						<button
							type="button"
							className={clsx(styles.statTile, onNavigateTab && styles.statTileInteractive)}
							onClick={onNavigateTab ? () => onNavigateTab('mutual_friends') : undefined}
							disabled={!onNavigateTab}
						>
							<span className={styles.statLabel}>
								<HandshakeIcon size={11} weight="bold" />
								Mutual Friends
							</span>
							<span className={styles.statValue}>{mutualFriendsCount}</span>
							{onNavigateTab && <span className={styles.statMeta}>Tap to view list</span>}
						</button>
					)}

					{!isCurrentUser && (
						<button
							type="button"
							className={clsx(styles.statTile, onNavigateTab && styles.statTileInteractive)}
							onClick={onNavigateTab ? () => onNavigateTab('mutual_communities_groups') : undefined}
							disabled={!onNavigateTab}
						>
							<span className={styles.statLabel}>
								<UsersThreeIcon size={11} weight="bold" />
								Mutual Spaces
							</span>
							<span className={styles.statValue}>{totalMutualSpaces}</span>
							<span className={styles.statMeta}>
								{mutualGuildsCount} server{mutualGuildsCount === 1 ? '' : 's'}
								{mutualGroupsCount > 0 ? ` • ${mutualGroupsCount} group${mutualGroupsCount === 1 ? '' : 's'}` : ''}
							</span>
						</button>
					)}

					{(badgeCount > 0 || hasDistinctions) && (
						<div className={styles.statTile}>
							<span className={styles.statLabel}>
								<MedalIcon size={11} weight="bold" />
								Badges
							</span>
							<span className={styles.statValue}>
								{badgeCount + (isFounder ? 1 : 0) + (isVerified && !isFounder ? 1 : 0)}
							</span>
							<span className={styles.statMeta}>Profile collection</span>
						</div>
					)}

					{memberRolesCount > 0 && (
						<div className={styles.statTile}>
							<span className={styles.statLabel}>
								<UsersIcon size={11} weight="bold" />
								Server Roles
							</span>
							<span className={styles.statValue}>{memberRolesCount}</span>
							<span className={styles.statMeta}>In {profile.guild?.name ?? 'this server'}</span>
						</div>
					)}
				</div>

				{/* Profile Color Palette Swatches */}
				{!compact && swatches.length > 0 && (
					<div className={styles.paletteRow}>
						<span className={styles.paletteTitle}>
							<PaletteIcon size={12} weight="bold" />
							Profile Palette
						</span>
						<div className={styles.swatches}>
							{swatches.map((s) => (
								<button
									key={s.label}
									type="button"
									className={styles.swatchChip}
									title={`Copy ${s.label} color ${s.hex}`}
									onClick={() => void handleCopy(`hex-${s.label}`, s.hex)}
								>
									<span className={styles.swatchDot} style={{backgroundColor: s.hex}} aria-hidden="true" />
									{copiedKey === `hex-${s.label}` ? 'Copied' : s.hex}
								</button>
							))}
						</div>
					</div>
				)}
				{isCurrentUser && (
					<CustomStatusBottomSheet isOpen={statusSheetOpen} onClose={() => setStatusSheetOpen(false)} />
				)}
			</section>
		);
	},
);
