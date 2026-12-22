// SPDX-License-Identifier: AGPL-3.0-or-later

import React, {useCallback, useEffect, useMemo, useState} from 'react';
import styles from './SyncControlPanel.module.css';
import {
	AdminClient,
	type AdminAuditEntry,
	type AdminReport,
	type AdminUser,
	type SyncBadgeItem,
	type SyncLimitsConfig,
	type SyncTierLimits,
} from './AdminClient';
import {
	ArrowClockwiseIcon,
	ChartBarIcon,
	CopyIcon,
	CrownIcon,
	GearIcon,
	MagnifyingGlassIcon,
	ShieldCheckIcon,
	ShieldSlashIcon,
	SignOutIcon,
	SlidersHorizontalIcon,
	UsersIcon,
} from '@phosphor-icons/react';

const OWNER_ACLS = ['*'];
const ADMIN_ACLS = [
	'user:lookup',
	'user:temp_ban',
	'user:create:password_reset_link',
	'user:list:sessions',
	'user:view:email',
	'user:update:badges',
	'user:update:flags',
	'badge:list',
	'badge:create',
	'badge:update',
	'report:view',
	'report:resolve',
	'admin:authenticate',
];
const MODERATOR_ACLS = ['report:view', 'report:resolve', 'admin:authenticate'];

const BADGE_CATEGORIES: ReadonlyArray<'All' | SyncBadgeItem['category']> = [
	'All',
	'Core',
	'VIP & Support',
	'Dev & Tech',
	'Creative',
	'Gaming',
	'Special',
];

const DEFAULT_LIMITS: SyncLimitsConfig = {
	free: {
		maxUploadSizeMB: 25,
		maxGuilds: 100,
		maxMessageLength: 2000,
		maxBioLength: 190,
		maxCustomBadgesPerUser: 8,
		maxPinnedMessages: 50,
		customEmojiLimit: 50,
		voiceBitrateKbps: 96,
		maxScreenShareRes: '720p',
		allowAnimatedAvatars: true,
		allowPunkTheme: false,
	},
	premium: {
		maxUploadSizeMB: 500,
		maxGuilds: 200,
		maxMessageLength: 4000,
		maxBioLength: 500,
		maxCustomBadgesPerUser: 40,
		maxPinnedMessages: 250,
		customEmojiLimit: 500,
		voiceBitrateKbps: 384,
		maxScreenShareRes: '4k',
		allowAnimatedAvatars: true,
		allowPunkTheme: true,
	},
};

type AdminTab = 'overview' | 'users' | 'badges' | 'limits' | 'moderation' | 'admins' | 'settings';

export function SyncControlPanel(): React.JSX.Element {
	const [activeTab, setActiveTab] = useState<AdminTab>('overview');
	const [adminUser, setAdminUser] = useState<AdminUser | null>(null);
	const [isLoading, setIsLoading] = useState(true);
	const [notification, setNotification] = useState<{message: string; type: 'success' | 'error'} | null>(null);

	// Direct Admin Login Form State
	const [loginUser, setLoginUser] = useState('');
	const [loginPass, setLoginPass] = useState('');
	const [isLoggingIn, setIsLoggingIn] = useState(false);
	const [loginError, setLoginError] = useState<string | null>(null);

	// Data states
	const [users, setUsers] = useState<Array<AdminUser>>([]);
	const [badges, setBadges] = useState<Array<SyncBadgeItem>>([]);
	const [limitsConfig, setLimitsConfig] = useState<SyncLimitsConfig>(DEFAULT_LIMITS);
	const [isSavingLimits, setIsSavingLimits] = useState(false);
	const [searchQuery, setSearchQuery] = useState('');
	const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'suspended' | 'premium' | 'staff'>('all');

	// Badges Gallery filters
	const [badgeGallerySearch, setBadgeGallerySearch] = useState('');
	const [badgeGalleryCategory, setBadgeGalleryCategory] = useState<'All' | SyncBadgeItem['category']>('All');

	// Manage User ("Give Anything") modal state
	const [manageUser, setManageUser] = useState<AdminUser | null>(null);
	const [editBadgeIds, setEditBadgeIds] = useState<Set<string>>(new Set());
	const [editDisplayName, setEditDisplayName] = useState('');
	const [editIsPremium, setEditIsPremium] = useState(false);
	const [editIsStaff, setEditIsStaff] = useState(false);
	const [editIsPartner, setEditIsPartner] = useState(false);
	const [editIsBugHunter, setEditIsBugHunter] = useState(false);
	const [editIsRateLimitBypass, setEditIsRateLimitBypass] = useState(false);
	const [editEmailVerified, setEditEmailVerified] = useState(false);
	const [editRole, setEditRole] = useState<'OWNER' | 'ADMIN' | 'MODERATOR' | 'USER'>('USER');
	const [editCustomUploadMB, setEditCustomUploadMB] = useState('');
	const [editCustomMaxGuilds, setEditCustomMaxGuilds] = useState('');
	const [editCustomMsgLen, setEditCustomMsgLen] = useState('');
	const [editCustomMaxBadges, setEditCustomMaxBadges] = useState('');
	const [pickerSearch, setPickerSearch] = useState('');
	const [pickerCategory, setPickerCategory] = useState<'All' | SyncBadgeItem['category']>('All');
	const [isSavingUser, setIsSavingUser] = useState(false);

	// Other Modals
	const [banUser, setBanUser] = useState<AdminUser | null>(null);
	const [banHours, setBanHours] = useState<number>(24);
	const [banReason, setBanReason] = useState<string>('Violation of SYNC terms and community guidelines');
	const [resetLinkData, setResetLinkData] = useState<{url: string; expiresAt: string; username: string} | null>(null);
	const [grantBadgeTarget, setGrantBadgeTarget] = useState<SyncBadgeItem | null>(null);

	// Reports & Audit
	const [reports, setReports] = useState<Array<AdminReport>>([]);
	const [auditLogs, setAuditLogs] = useState<Array<AdminAuditEntry>>([
		{
			id: 'audit_boot',
			timestamp: new Date().toISOString(),
			actor_id: 'system',
			actor_username: 'SYNC',
			action: 'PANEL_READY',
			reason: 'Connected to Firebase-backed user & badge control APIs',
		},
	]);

	const badgeById = useMemo(() => {
		const map = new Map<string, SyncBadgeItem>();
		for (const b of badges) map.set(b.id, b);
		return map;
	}, [badges]);

	const showNotification = useCallback((message: string, type: 'success' | 'error' = 'success') => {
		setNotification({message, type});
		setTimeout(() => setNotification(null), 4000);
	}, []);

	const pushAudit = useCallback(
		(action: string, targetId: string | undefined, reason: string) => {
			setAuditLogs((prev) => [
				{
					id: `audit_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
					timestamp: new Date().toISOString(),
					actor_id: adminUser?.id || '',
					actor_username: adminUser?.username || 'admin',
					action,
					target_id: targetId,
					reason,
				},
				...prev,
			]);
		},
		[adminUser],
	);

	const checkAuthAndLoad = useCallback(async () => {
		setIsLoading(true);
		try {
			let me: AdminUser | null = null;
			try {
				const meRes = await AdminClient.getMe();
				me = meRes.user;
			} catch {
				// Fallback check via sync admin config endpoint (supports Founder login directly)
				const token = sessionStorage.getItem('sync_admin_token') || localStorage.getItem('fluxer:auth:token');
				if (!token) throw new Error('Not authenticated');
				const selfRes = await fetch('/api/v1/users/@me', {headers: {Authorization: `Bearer ${token}`}});
				if (!selfRes.ok) throw new Error('Invalid session');
				const selfData = (await selfRes.json()) as AdminUser;
				me = {...selfData, acls: ['*']};
			}

			const [cfgRes, usersRes] = await Promise.all([
				AdminClient.getSyncConfig(),
				AdminClient.listSyncUsers(searchQuery),
			]);
			setAdminUser(me);
			setBadges(cfgRes.badges || []);
			setLimitsConfig(cfgRes.limits || DEFAULT_LIMITS);
			setUsers(usersRes.users || []);
		} catch (err) {
			const msg = err instanceof Error ? err.message : String(err);
			console.warn('[SyncControlPanel] Auth check failed:', msg);
			setAdminUser(null);
		} finally {
			setIsLoading(false);
		}
	}, [searchQuery]);

	useEffect(() => {
		void checkAuthAndLoad();
	}, [checkAuthAndLoad]);

	const handleAdminLogin = async (e: React.FormEvent) => {
		e.preventDefault();
		setIsLoggingIn(true);
		setLoginError(null);
		try {
			await AdminClient.adminLogin(loginUser.trim(), loginPass);
			await checkAuthAndLoad();
		} catch (err) {
			setLoginError(err instanceof Error ? err.message : 'Invalid administrator credentials');
		} finally {
			setIsLoggingIn(false);
		}
	};

	const handleLogout = () => {
		AdminClient.logout();
		setAdminUser(null);
		setUsers([]);
	};

	const handleSearch = async (e: React.FormEvent) => {
		e.preventDefault();
		try {
			const res = await AdminClient.listSyncUsers(searchQuery);
			setUsers(res.users || []);
		} catch (err) {
			showNotification(err instanceof Error ? err.message : 'Failed to search users', 'error');
		}
	};

	const getRoleLabel = (user: AdminUser | null | undefined): {name: 'OWNER' | 'ADMIN' | 'MODERATOR' | 'USER'; color: string} => {
		if (!user) return {name: 'USER', color: '#71717a'};
		if (user.is_founder || user.acls?.includes('*')) return {name: 'OWNER', color: '#f59e0b'};
		if (user.acls?.includes('user:update:badges') || user.acls?.includes('user:temp_ban') || user.acls?.includes('user:lookup')) {
			return {name: 'ADMIN', color: '#38bdf8'};
		}
		if (user.acls?.includes('report:view') || user.acls?.includes('report:resolve')) {
			return {name: 'MODERATOR', color: '#10b981'};
		}
		return {name: 'USER', color: '#71717a'};
	};

	const openManageUser = (u: AdminUser) => {
		setManageUser(u);
		setEditBadgeIds(new Set(u.badge_ids ?? []));
		setEditDisplayName(u.global_name ?? '');
		setEditIsPremium(Boolean(u.is_premium));
		setEditIsStaff(Boolean(u.is_staff));
		setEditIsPartner(Boolean(u.is_partner));
		setEditIsBugHunter(Boolean(u.is_bug_hunter));
		setEditIsRateLimitBypass(Boolean(u.is_rate_limit_bypass));
		setEditEmailVerified(Boolean(u.email_verified));
		setEditRole(getRoleLabel(u).name);
		setEditCustomUploadMB(u.custom_limits?.maxUploadSizeMB != null ? String(u.custom_limits.maxUploadSizeMB) : '');
		setEditCustomMaxGuilds(u.custom_limits?.maxGuilds != null ? String(u.custom_limits.maxGuilds) : '');
		setEditCustomMsgLen(u.custom_limits?.maxMessageLength != null ? String(u.custom_limits.maxMessageLength) : '');
		setEditCustomMaxBadges(
			u.custom_limits?.maxCustomBadgesPerUser != null ? String(u.custom_limits.maxCustomBadgesPerUser) : '',
		);
		setPickerSearch('');
		setPickerCategory('All');
	};

	const handleSaveUser = async () => {
		if (!manageUser) return;
		setIsSavingUser(true);
		try {
			const customLimits: Partial<SyncTierLimits> = {};
			if (editCustomUploadMB.trim() !== '') customLimits.maxUploadSizeMB = Number(editCustomUploadMB);
			if (editCustomMaxGuilds.trim() !== '') customLimits.maxGuilds = Number(editCustomMaxGuilds);
			if (editCustomMsgLen.trim() !== '') customLimits.maxMessageLength = Number(editCustomMsgLen);
			if (editCustomMaxBadges.trim() !== '') customLimits.maxCustomBadgesPerUser = Number(editCustomMaxBadges);

			const targetAcls =
				editRole === 'OWNER'
					? OWNER_ACLS
					: editRole === 'ADMIN'
						? ADMIN_ACLS
						: editRole === 'MODERATOR'
							? MODERATOR_ACLS
							: [];

			await AdminClient.updateSyncUser(manageUser.id, {
				badge_ids: Array.from(editBadgeIds),
				global_name: editDisplayName.trim() || null,
				is_premium: editIsPremium,
				is_staff: editIsStaff,
				is_partner: editIsPartner,
				is_bug_hunter: editIsBugHunter,
				is_rate_limit_bypass: editIsRateLimitBypass,
				email_verified: editEmailVerified,
				acls: targetAcls,
				custom_limits: Object.keys(customLimits).length > 0 ? customLimits : null,
			});

			pushAudit(
				'USER_FULL_UPDATE',
				manageUser.id,
				`Updated ${manageUser.username}: ${editBadgeIds.size} badges, tier=${editIsPremium ? 'SYNC+' : 'FREE'}, role=${editRole}`,
			);
			showNotification(`Saved all privileges & badges for ${manageUser.username}!`);
			setManageUser(null);
			await checkAuthAndLoad();
		} catch (err) {
			showNotification(err instanceof Error ? err.message : 'Failed to update user', 'error');
		} finally {
			setIsSavingUser(false);
		}
	};

	const handleQuickGrantBadge = async (user: AdminUser, badge: SyncBadgeItem) => {
		try {
			const next = new Set(user.badge_ids ?? []);
			const alreadyHas = next.has(badge.id);
			if (alreadyHas) next.delete(badge.id);
			else next.add(badge.id);
			await AdminClient.updateSyncUser(user.id, {badge_ids: Array.from(next)});
			pushAudit(
				alreadyHas ? 'BADGE_REVOKE' : 'BADGE_GRANT',
				user.id,
				`${alreadyHas ? 'Removed' : 'Granted'} "${badge.name}" badge for ${user.username}`,
			);
			showNotification(`${alreadyHas ? 'Removed' : 'Granted'} ${badge.name} ${alreadyHas ? 'from' : 'to'} ${user.username}`);
			await checkAuthAndLoad();
		} catch (err) {
			showNotification(err instanceof Error ? err.message : 'Failed to update badge', 'error');
		}
	};

	const handleSaveLimits = async () => {
		setIsSavingLimits(true);
		try {
			const res = await AdminClient.updateSyncLimits(limitsConfig);
			setLimitsConfig(res.limits);
			pushAudit(
				'TIER_LIMITS_UPDATE',
				undefined,
				`Free upload=${res.limits.free.maxUploadSizeMB}MB, Premium upload=${res.limits.premium.maxUploadSizeMB}MB`,
			);
			showNotification('Free & Premium user limits saved to Firebase!');
		} catch (err) {
			showNotification(err instanceof Error ? err.message : 'Failed to save limits', 'error');
		} finally {
			setIsSavingLimits(false);
		}
	};

	const handleCreateResetLink = async (user: AdminUser) => {
		try {
			const res = await AdminClient.createPasswordResetLink(user.id);
			setResetLinkData({url: res.url, expiresAt: res.expires_at, username: user.username});
			pushAudit('PASSWORD_RESET_LINK', user.id, `Created password reset link for ${user.username}`);
			showNotification(`Password reset link created for ${user.username}`);
		} catch (err) {
			showNotification(err instanceof Error ? err.message : 'Failed to generate reset link', 'error');
		}
	};

	const handleTerminateSessions = async (user: AdminUser) => {
		if (!confirm(`Terminate all active sessions for ${user.username}?`)) return;
		try {
			await AdminClient.terminateUserSessions(user.id);
			pushAudit('SESSIONS_TERMINATE', user.id, `Forced logout for ${user.username}`);
			showNotification(`All active sessions terminated for ${user.username}`);
		} catch (err) {
			showNotification(err instanceof Error ? err.message : 'Failed to terminate sessions', 'error');
		}
	};

	const handleConfirmBan = async () => {
		if (!banUser) return;
		try {
			await AdminClient.tempBanUser(banUser.id, banHours, banReason, `Action by ${adminUser?.username}`);
			pushAudit('USER_BAN', banUser.id, `${banHours === 0 ? 'Permanent' : `${banHours}h`} suspension: ${banReason}`);
			showNotification(`Suspended ${banUser.username}`);
			setBanUser(null);
			await checkAuthAndLoad();
		} catch (err) {
			showNotification(err instanceof Error ? err.message : 'Failed to suspend user', 'error');
		}
	};

	const handleUnban = async (user: AdminUser) => {
		try {
			await AdminClient.unbanUser(user.id);
			pushAudit('USER_UNBAN', user.id, `Suspension lifted for ${user.username}`);
			showNotification(`Unsuspended ${user.username}`);
			await checkAuthAndLoad();
		} catch (err) {
			showNotification(err instanceof Error ? err.message : 'Failed to unsuspend user', 'error');
		}
	};

	const updateTierField = <K extends keyof SyncTierLimits>(
		tier: 'free' | 'premium',
		field: K,
		value: SyncTierLimits[K],
	) => {
		setLimitsConfig((prev) => ({
			...prev,
			[tier]: {...prev[tier], [field]: value},
		}));
	};

	const canViewEmail = adminUser?.acls?.includes('*') || adminUser?.acls?.includes('user:view:email');

	const filteredUsers = useMemo(
		() =>
			users.filter((u) => {
				if (statusFilter === 'active') return !u.temp_banned_until;
				if (statusFilter === 'suspended') return Boolean(u.temp_banned_until);
				if (statusFilter === 'premium') return Boolean(u.is_premium);
				if (statusFilter === 'staff') return Boolean(u.is_staff || u.is_founder);
				return true;
			}),
		[users, statusFilter],
	);

	const filteredGalleryBadges = useMemo(() => {
		const q = badgeGallerySearch.trim().toLowerCase();
		return badges.filter((b) => {
			if (badgeGalleryCategory !== 'All' && b.category !== badgeGalleryCategory) return false;
			if (!q) return true;
			return b.name.toLowerCase().includes(q) || b.description.toLowerCase().includes(q) || b.slug.includes(q);
		});
	}, [badges, badgeGallerySearch, badgeGalleryCategory]);

	const filteredPickerBadges = useMemo(() => {
		const q = pickerSearch.trim().toLowerCase();
		return badges.filter((b) => {
			if (pickerCategory !== 'All' && b.category !== pickerCategory) return false;
			if (!q) return true;
			return b.name.toLowerCase().includes(q) || b.slug.includes(q);
		});
	}, [badges, pickerSearch, pickerCategory]);

	if (isLoading) {
		return (
			<div className={styles.loginGateRoot}>
				<div style={{color: '#a1a1aa', fontSize: '0.95rem', fontWeight: 500}}>
					Loading SYNC Control Panel...
				</div>
			</div>
		);
	}

	if (!adminUser) {
		return (
			<div className={styles.loginGateRoot}>
				<div className={styles.loginCard}>
					<div style={{textAlign: 'center'}}>
						<div style={{display: 'inline-flex', padding: '12px', borderRadius: '12px', background: 'rgba(124,77,255,0.14)', marginBottom: '12px'}}>
							<ShieldCheckIcon size={36} color="#c084fc" weight="duotone" />
						</div>
						<div className={styles.loginTitle}>SYNC CONTROL PANEL</div>
						<div className={styles.loginSubtitle}>Founder & Administrator Authentication</div>
					</div>
					{loginError && <div className={styles.loginError}>{loginError}</div>}
					<form onSubmit={handleAdminLogin} style={{display: 'flex', flexDirection: 'column', gap: '16px'}}>
						<div className={styles.formGroup}>
							<label className={styles.formLabel}>Username or Email</label>
							<input
								type="text"
								className={styles.formInput}
								value={loginUser}
								onChange={(e) => setLoginUser(e.target.value)}
								placeholder="GIGABOIZ"
								required
							/>
						</div>
						<div className={styles.formGroup}>
							<label className={styles.formLabel}>Password</label>
							<input
								type="password"
								className={styles.formInput}
								value={loginPass}
								onChange={(e) => setLoginPass(e.target.value)}
								placeholder="••••••••••••"
								required
							/>
						</div>
						<button type="submit" className={styles.btnPrimary} style={{marginTop: '8px', padding: '12px'}} disabled={isLoggingIn}>
							{isLoggingIn ? 'Verifying Credentials...' : 'Enter Control Panel'}
						</button>
					</form>
					<div style={{fontSize: '0.75rem', color: '#52525b', textAlign: 'center'}}>
						Passwords are protected with one-way Argon2id hashing and are never readable.
					</div>
				</div>
			</div>
		);
	}

	const renderTierEditor = (tier: 'free' | 'premium', title: string, accent: string) => {
		const data = limitsConfig[tier];
		return (
			<div className={`${styles.tierCard} ${tier === 'premium' ? styles.tierCardPremium : ''}`}>
				<div className={styles.tierCardHeader}>
					<div>
						<div style={{fontSize: '1.05rem', fontWeight: 800, color: accent}}>{title}</div>
						<div style={{fontSize: '0.75rem', color: '#71717a'}}>
							{tier === 'free' ? 'Applied to all standard accounts' : 'Applied to SYNC+ / overridden accounts'}
						</div>
					</div>
					<span
						className={styles.statusBadge}
						style={{
							background: tier === 'premium' ? 'rgba(168,85,247,0.2)' : 'rgba(255,255,255,0.06)',
							color: tier === 'premium' ? '#d8b4fe' : '#d4d4d8',
						}}
					>
						{tier === 'premium' ? 'SYNC+' : 'FREE'}
					</span>
				</div>

				<div className={styles.tierRow}>
					<span className={styles.tierLabel}>Max Upload Size (MB)</span>
					<input
						type="number"
						className={styles.tierInput}
						min={1}
						max={10000}
						value={data.maxUploadSizeMB}
						onChange={(e) => updateTierField(tier, 'maxUploadSizeMB', Number(e.target.value))}
					/>
				</div>
				<div className={styles.tierRow}>
					<span className={styles.tierLabel}>Max Communities (Guilds)</span>
					<input
						type="number"
						className={styles.tierInput}
						min={1}
						max={5000}
						value={data.maxGuilds}
						onChange={(e) => updateTierField(tier, 'maxGuilds', Number(e.target.value))}
					/>
				</div>
				<div className={styles.tierRow}>
					<span className={styles.tierLabel}>Max Message Length (chars)</span>
					<input
						type="number"
						className={styles.tierInput}
						min={100}
						max={20000}
						value={data.maxMessageLength}
						onChange={(e) => updateTierField(tier, 'maxMessageLength', Number(e.target.value))}
					/>
				</div>
				<div className={styles.tierRow}>
					<span className={styles.tierLabel}>Max Profile Bio Length</span>
					<input
						type="number"
						className={styles.tierInput}
						min={10}
						max={5000}
						value={data.maxBioLength}
						onChange={(e) => updateTierField(tier, 'maxBioLength', Number(e.target.value))}
					/>
				</div>
				<div className={styles.tierRow}>
					<span className={styles.tierLabel}>Max Badges Per User</span>
					<input
						type="number"
						className={styles.tierInput}
						min={0}
						max={100}
						value={data.maxCustomBadgesPerUser}
						onChange={(e) => updateTierField(tier, 'maxCustomBadgesPerUser', Number(e.target.value))}
					/>
				</div>
				<div className={styles.tierRow}>
					<span className={styles.tierLabel}>Max Pinned Messages</span>
					<input
						type="number"
						className={styles.tierInput}
						min={0}
						max={1000}
						value={data.maxPinnedMessages}
						onChange={(e) => updateTierField(tier, 'maxPinnedMessages', Number(e.target.value))}
					/>
				</div>
				<div className={styles.tierRow}>
					<span className={styles.tierLabel}>Custom Emoji Limit</span>
					<input
						type="number"
						className={styles.tierInput}
						min={0}
						max={5000}
						value={data.customEmojiLimit}
						onChange={(e) => updateTierField(tier, 'customEmojiLimit', Number(e.target.value))}
					/>
				</div>
				<div className={styles.tierRow}>
					<span className={styles.tierLabel}>Voice Bitrate (kbps)</span>
					<input
						type="number"
						className={styles.tierInput}
						min={16}
						max={512}
						value={data.voiceBitrateKbps}
						onChange={(e) => updateTierField(tier, 'voiceBitrateKbps', Number(e.target.value))}
					/>
				</div>
				<div className={styles.tierRow}>
					<span className={styles.tierLabel}>Max Screen Share Resolution</span>
					<select
						className={styles.tierInput}
						value={data.maxScreenShareRes}
						onChange={(e) =>
							updateTierField(tier, 'maxScreenShareRes', e.target.value as SyncTierLimits['maxScreenShareRes'])
						}
					>
						<option value="720p">720p</option>
						<option value="1080p">1080p</option>
						<option value="1440p">1440p</option>
						<option value="4k">4K</option>
					</select>
				</div>
				<div className={styles.tierRow}>
					<span className={styles.tierLabel}>Animated GIF Avatars & Banners</span>
					<input
						type="checkbox"
						checked={data.allowAnimatedAvatars}
						onChange={(e) => updateTierField(tier, 'allowAnimatedAvatars', e.target.checked)}
					/>
				</div>
				<div className={styles.tierRow}>
					<span className={styles.tierLabel}>SYNC Punk Theme Access</span>
					<input
						type="checkbox"
						checked={data.allowPunkTheme}
						onChange={(e) => updateTierField(tier, 'allowPunkTheme', e.target.checked)}
					/>
				</div>
			</div>
		);
	};

	const premiumCount = users.filter((u) => u.is_premium).length;
	const staffCount = users.filter((u) => u.is_staff || u.is_founder).length;

	return (
		<div className={styles.controlPanelRoot}>
			{notification && (
				<div
					style={{
						position: 'fixed',
						top: '20px',
						right: '24px',
						zIndex: 9999,
						backgroundColor: notification.type === 'error' ? '#ef4444' : '#10b981',
						color: '#ffffff',
						padding: '12px 20px',
						borderRadius: '8px',
						boxShadow: '0 10px 25px rgba(0,0,0,0.5)',
						fontWeight: 600,
						fontSize: '0.85rem',
					}}
				>
					{notification.message}
				</div>
			)}

			<aside className={styles.sidebar}>
				<div>
					<div className={styles.brandHeader}>
						<div className={styles.brandTitle}>
							SYNC <span className={styles.brandBadge}>CORE</span>
						</div>
						<div className={styles.brandSubtitle}>Founder Command Center</div>
					</div>

					<nav className={styles.navSection}>
						<button type="button" className={`${styles.navItem} ${activeTab === 'overview' ? styles.navItemActive : ''}`} onClick={() => setActiveTab('overview')}>
							<ChartBarIcon size={18} weight={activeTab === 'overview' ? 'fill' : 'regular'} />
							Overview
						</button>
						<button type="button" className={`${styles.navItem} ${activeTab === 'users' ? styles.navItemActive : ''}`} onClick={() => setActiveTab('users')}>
							<UsersIcon size={18} weight={activeTab === 'users' ? 'fill' : 'regular'} />
							Users & Privileges
						</button>
						<button type="button" className={`${styles.navItem} ${activeTab === 'badges' ? styles.navItemActive : ''}`} onClick={() => setActiveTab('badges')}>
							<CrownIcon size={18} weight={activeTab === 'badges' ? 'fill' : 'regular'} />
							Badges ({badges.length})
						</button>
						<button type="button" className={`${styles.navItem} ${activeTab === 'limits' ? styles.navItemActive : ''}`} onClick={() => setActiveTab('limits')}>
							<SlidersHorizontalIcon size={18} weight={activeTab === 'limits' ? 'fill' : 'regular'} />
							Free & Premium Limits
						</button>
						<button type="button" className={`${styles.navItem} ${activeTab === 'moderation' ? styles.navItemActive : ''}`} onClick={() => setActiveTab('moderation')}>
							<ShieldSlashIcon size={18} weight={activeTab === 'moderation' ? 'fill' : 'regular'} />
							Moderation & Audit
						</button>
						<button type="button" className={`${styles.navItem} ${activeTab === 'admins' ? styles.navItemActive : ''}`} onClick={() => setActiveTab('admins')}>
							<ShieldCheckIcon size={18} weight={activeTab === 'admins' ? 'fill' : 'regular'} />
							Roles & ACLs
						</button>
						<button type="button" className={`${styles.navItem} ${activeTab === 'settings' ? styles.navItemActive : ''}`} onClick={() => setActiveTab('settings')}>
							<GearIcon size={18} weight={activeTab === 'settings' ? 'fill' : 'regular'} />
							Security & System
						</button>
					</nav>
				</div>

				<div className={styles.sidebarFooter}>
					<div className={styles.adminUserCard}>
						<div className={styles.adminUserInfo}>
							<div className={styles.adminUsername}>{adminUser?.username}</div>
							<div className={styles.adminRoleBadge}>{getRoleLabel(adminUser).name}</div>
						</div>
						<button type="button" className={styles.logoutBtn} onClick={handleLogout} title="Sign Out">
							<SignOutIcon size={18} />
						</button>
					</div>
				</div>
			</aside>

			<main className={styles.mainContainer}>
				<header className={styles.topBar}>
					<div className={styles.topBarTitle}>
						{activeTab === 'overview' && 'SYNC Command Overview'}
						{activeTab === 'users' && 'User Directory — Give Badges, SYNC+, Roles & Custom Limits'}
						{activeTab === 'badges' && `Custom Badge Studio (${badges.length} Unique Badges)`}
						{activeTab === 'limits' && 'Free vs Premium (SYNC+) User Limits'}
						{activeTab === 'moderation' && 'Moderation Reports & Audit Trail'}
						{activeTab === 'admins' && 'Administrator Authority & ACLs'}
						{activeTab === 'settings' && 'Security & Password Protection Policy'}
					</div>
					<div className={styles.topBarActions}>
						<div className={styles.systemBadge}>
							<span className={styles.systemDot} />
							<span>FIREBASE LIVE</span>
						</div>
						<button type="button" className={styles.btnSecondary} onClick={() => checkAuthAndLoad()} title="Refresh">
							<ArrowClockwiseIcon size={15} />
						</button>
					</div>
				</header>

				<div className={styles.contentScrollArea}>
					{/* OVERVIEW */}
					{activeTab === 'overview' && (
						<>
							<div className={styles.statsGrid}>
								<div className={styles.statCard}>
									<div className={styles.statHeader}>Total Users</div>
									<div className={styles.statValue}>{users.length}</div>
									<div className={styles.statFooter}>{staffCount} Staff / Founder</div>
								</div>
								<div className={styles.statCard}>
									<div className={styles.statHeader}>SYNC+ Premium</div>
									<div className={styles.statValue} style={{color: '#c084fc'}}>{premiumCount}</div>
									<div className={styles.statFooter}>Active premium accounts</div>
								</div>
								<div className={styles.statCard}>
									<div className={styles.statHeader}>Custom Badges</div>
									<div className={styles.statValue} style={{color: '#fbbf24'}}>{badges.length}</div>
									<div className={styles.statFooter}>Unique vector SVG badges</div>
								</div>
								<div className={styles.statCard}>
									<div className={styles.statHeader}>Upload Limits</div>
									<div className={styles.statValue} style={{fontSize: '1.15rem', color: '#38bdf8'}}>
										{limitsConfig.free.maxUploadSizeMB}MB / {limitsConfig.premium.maxUploadSizeMB}MB
									</div>
									<div className={styles.statFooter}>Free / SYNC+ max file size</div>
								</div>
							</div>

							<div className={styles.panelCard}>
								<div className={styles.panelHeader}>
									<div className={styles.panelTitle}>Quick Actions</div>
								</div>
								<div style={{display: 'flex', gap: '12px', flexWrap: 'wrap'}}>
									<button type="button" className={styles.btnPrimary} onClick={() => setActiveTab('users')}>
										Manage Users & Give Badges
									</button>
									<button type="button" className={styles.btnSecondary} onClick={() => setActiveTab('badges')}>
										Browse All {badges.length} Badges
									</button>
									<button type="button" className={styles.btnSecondary} onClick={() => setActiveTab('limits')}>
										Edit Free & Premium Limits
									</button>
								</div>
							</div>

							<div className={styles.panelCard}>
								<div className={styles.panelHeader}>
									<div className={styles.panelTitle}>Featured Accounts</div>
								</div>
								<div className={styles.tableContainer}>
									<table className={styles.dataTable}>
										<thead>
											<tr>
												<th>User</th>
												<th>Tier</th>
												<th>Badges</th>
												<th>Role</th>
												<th>Action</th>
											</tr>
										</thead>
										<tbody>
											{users.slice(0, 8).map((u) => {
												const role = getRoleLabel(u);
												return (
													<tr key={u.id}>
														<td>
															<strong>{u.username}</strong>
															{u.global_name && u.global_name !== u.username ? (
																<span style={{color: '#71717a', marginLeft: '6px', fontSize: '0.78rem'}}>
																	({u.global_name})
																</span>
															) : null}
														</td>
														<td>
															<span
																className={styles.statusBadge}
																style={{
																	background: u.is_premium ? 'rgba(168,85,247,0.22)' : 'rgba(255,255,255,0.06)',
																	color: u.is_premium ? '#e9d5ff' : '#a1a1aa',
																}}
															>
																{u.is_premium ? 'SYNC+' : 'FREE'}
															</span>
														</td>
														<td>
															<div className={styles.miniBadgeStrip}>
																{(u.badge_ids ?? []).slice(0, 6).map((bid) => {
																	const b = badgeById.get(bid);
																	return b ? <img key={bid} src={b.assetUrl} alt={b.name} title={b.name} /> : null;
																})}
																{(u.badge_ids?.length ?? 0) > 6 && (
																	<span style={{fontSize: '0.72rem', color: '#a1a1aa'}}>+{(u.badge_ids?.length ?? 0) - 6}</span>
																)}
															</div>
														</td>
														<td><span style={{color: role.color, fontWeight: 700, fontSize: '0.74rem'}}>{role.name}</span></td>
														<td>
															<button type="button" className={styles.btnPrimary} onClick={() => openManageUser(u)}>
																Manage
															</button>
														</td>
													</tr>
												);
											})}
										</tbody>
									</table>
								</div>
							</div>
						</>
					)}

					{/* USERS */}
					{activeTab === 'users' && (
						<div className={styles.panelCard}>
							<div className={styles.panelHeader}>
								<div style={{display: 'flex', gap: '12px', alignItems: 'center', flexWrap: 'wrap'}}>
									<form onSubmit={handleSearch} className={styles.searchBar}>
										<MagnifyingGlassIcon size={16} color="#71717a" />
										<input
											type="text"
											className={styles.searchInput}
											placeholder="Search username, display name, email, ID..."
											value={searchQuery}
											onChange={(e) => setSearchQuery(e.target.value)}
										/>
									</form>
									<select
										className={styles.formSelect}
										style={{padding: '7px 12px', fontSize: '0.8rem'}}
										value={statusFilter}
										onChange={(e) => setStatusFilter(e.target.value as typeof statusFilter)}
									>
										<option value="all">All Users</option>
										<option value="premium">SYNC+ Premium</option>
										<option value="staff">Staff / Founder</option>
										<option value="active">Active Only</option>
										<option value="suspended">Suspended Only</option>
									</select>
								</div>
								<div style={{fontSize: '0.8rem', color: '#71717a'}}>
									{filteredUsers.length} user{filteredUsers.length === 1 ? '' : 's'}
								</div>
							</div>

							<div className={styles.tableContainer}>
								<table className={styles.dataTable}>
									<thead>
										<tr>
											<th>User</th>
											<th>Email</th>
											<th>Tier</th>
											<th>Badges</th>
											<th>Role</th>
											<th>Status</th>
											<th>Actions</th>
										</tr>
									</thead>
									<tbody>
										{filteredUsers.map((u) => {
											const role = getRoleLabel(u);
											const isSuspended = Boolean(u.temp_banned_until);
											return (
												<tr key={u.id}>
													<td>
														<div style={{fontWeight: 700, color: '#ffffff'}}>{u.username}</div>
														<div style={{fontSize: '0.72rem', color: '#71717a'}}>
															{u.global_name || '—'} · <span style={{fontFamily: 'monospace'}}>{u.id}</span>
														</div>
													</td>
													<td>{canViewEmail ? u.email || '—' : '••••••••'}</td>
													<td>
														<span
															className={styles.statusBadge}
															style={{
																background: u.is_premium ? 'rgba(168,85,247,0.22)' : 'rgba(255,255,255,0.06)',
																color: u.is_premium ? '#e9d5ff' : '#a1a1aa',
															}}
														>
															{u.is_premium ? 'SYNC+' : 'FREE'}
														</span>
													</td>
													<td>
														<div className={styles.miniBadgeStrip}>
															{(u.badge_ids ?? []).slice(0, 5).map((bid) => {
																const b = badgeById.get(bid);
																return b ? <img key={bid} src={b.assetUrl} alt={b.name} title={b.name} /> : null;
															})}
															{(u.badge_ids?.length ?? 0) === 0 && (
																<span style={{fontSize: '0.72rem', color: '#52525b'}}>None</span>
															)}
															{(u.badge_ids?.length ?? 0) > 5 && (
																<span style={{fontSize: '0.7rem', color: '#a1a1aa'}}>+{(u.badge_ids?.length ?? 0) - 5}</span>
															)}
														</div>
													</td>
													<td><span style={{color: role.color, fontWeight: 700, fontSize: '0.72rem'}}>{role.name}</span></td>
													<td>
														<span className={`${styles.statusBadge} ${isSuspended ? styles.statusSuspended : styles.statusActive}`}>
															{isSuspended ? 'Suspended' : 'Active'}
														</span>
													</td>
													<td>
														<div className={styles.actionBtnRow}>
															<button type="button" className={styles.btnPrimary} onClick={() => openManageUser(u)}>
																Manage / Give
															</button>
															<button type="button" className={styles.btnSecondary} onClick={() => handleCreateResetLink(u)}>
																Reset PW
															</button>
															{isSuspended ? (
																<button type="button" className={styles.btnSecondary} style={{borderColor: '#10b981', color: '#10b981'}} onClick={() => handleUnban(u)}>
																	Unban
																</button>
															) : (
																<button type="button" className={styles.btnDanger} onClick={() => setBanUser(u)}>
																	Ban
																</button>
															)}
															<button type="button" className={styles.btnSecondary} onClick={() => handleTerminateSessions(u)}>
																Logout
															</button>
														</div>
													</td>
												</tr>
											);
										})}
									</tbody>
								</table>
							</div>
						</div>
					)}

					{/* BADGES GALLERY (40) */}
					{activeTab === 'badges' && (
						<div className={styles.panelCard}>
							<div className={styles.panelHeader} style={{flexWrap: 'wrap', gap: '12px'}}>
								<div className={styles.searchBar}>
									<MagnifyingGlassIcon size={16} color="#71717a" />
									<input
										type="text"
										className={styles.searchInput}
										placeholder="Search 40 badges..."
										value={badgeGallerySearch}
										onChange={(e) => setBadgeGallerySearch(e.target.value)}
									/>
								</div>
								<div className={styles.chipRow}>
									{BADGE_CATEGORIES.map((cat) => (
										<button
											key={cat}
											type="button"
											className={`${styles.filterChip} ${badgeGalleryCategory === cat ? styles.filterChipActive : ''}`}
											onClick={() => setBadgeGalleryCategory(cat)}
										>
											{cat}
										</button>
									))}
								</div>
							</div>

							<div className={styles.badgeGrid}>
								{filteredGalleryBadges.map((badge) => (
									<div key={badge.id} className={styles.badgeCard}>
										<div className={styles.badgeCardTop}>
											<div className={styles.badgeIconBox}>
												<img src={badge.assetUrl} alt={badge.name} />
											</div>
											<div>
												<div className={styles.badgeName}>{badge.name}</div>
												<div className={styles.badgeCategoryPill}>{badge.category}</div>
											</div>
										</div>
										<div className={styles.badgeDesc}>{badge.description}</div>
										<div style={{display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 'auto', paddingTop: '6px'}}>
											<code style={{fontSize: '0.65rem', color: '#71717a'}}>#{badge.position}</code>
											<button
												type="button"
												className={styles.btnSecondary}
												style={{fontSize: '0.72rem', padding: '4px 10px'}}
												onClick={() => setGrantBadgeTarget(badge)}
											>
												Grant / Toggle
											</button>
										</div>
									</div>
								))}
							</div>
						</div>
					)}

					{/* FREE & PREMIUM LIMITS */}
					{activeTab === 'limits' && (
						<div className={styles.panelCard}>
							<div className={styles.panelHeader}>
								<div>
									<div className={styles.panelTitle}>Global Tier Limits (Saved in Firebase)</div>
									<div style={{fontSize: '0.76rem', color: '#71717a', marginTop: '2px'}}>
										{limitsConfig.updatedAt
											? `Last updated ${new Date(limitsConfig.updatedAt).toLocaleString()} by ${limitsConfig.updatedBy || 'admin'}`
											: 'Configure upload sizes, message lengths, guild caps, badges, voice bitrate & perks.'}
									</div>
								</div>
								<button type="button" className={styles.btnPrimary} disabled={isSavingLimits} onClick={handleSaveLimits}>
									{isSavingLimits ? 'Saving...' : 'Save Limits to Firebase'}
								</button>
							</div>
							<div className={styles.limitsGrid}>
								{renderTierEditor('free', 'Free Users', '#d4d4d8')}
								{renderTierEditor('premium', 'SYNC+ Premium Users', '#c084fc')}
							</div>
						</div>
					)}

					{/* MODERATION & AUDIT */}
					{activeTab === 'moderation' && (
						<>
							<div className={styles.panelCard}>
								<div className={styles.panelHeader}>
									<div className={styles.panelTitle}>Moderation Reports</div>
								</div>
								{reports.length === 0 ? (
									<div style={{color: '#71717a', fontSize: '0.85rem'}}>No open reports right now.</div>
								) : (
									<div className={styles.tableContainer}>
										<table className={styles.dataTable}>
											<thead>
												<tr>
													<th>ID</th>
													<th>Reported User</th>
													<th>Reason</th>
													<th>Status</th>
													<th>Action</th>
												</tr>
											</thead>
											<tbody>
												{reports.map((rep) => (
													<tr key={rep.id}>
														<td className={styles.idCell}>{rep.id}</td>
														<td className={styles.idCell}>{rep.reported_user_id}</td>
														<td>{rep.reason}</td>
														<td>{rep.status}</td>
														<td>
															<button type="button" className={styles.btnPrimary} onClick={() => setReports((p) => p.map((r) => (r.id === rep.id ? {...r, status: 'resolved'} : r)))}>
																Resolve
															</button>
														</td>
													</tr>
												))}
											</tbody>
										</table>
									</div>
								)}
							</div>

							<div className={styles.panelCard}>
								<div className={styles.panelHeader}>
									<div className={styles.panelTitle}>Audit Trail</div>
								</div>
								<div className={styles.tableContainer}>
									<table className={styles.dataTable}>
										<thead>
											<tr>
												<th>Time</th>
												<th>Actor</th>
												<th>Action</th>
												<th>Target</th>
												<th>Details</th>
											</tr>
										</thead>
										<tbody>
											{auditLogs.map((log) => (
												<tr key={log.id}>
													<td style={{fontSize: '0.76rem', color: '#71717a'}}>{new Date(log.timestamp).toLocaleTimeString()}</td>
													<td><strong>{log.actor_username}</strong></td>
													<td><span className={styles.statusBadge} style={{background: 'rgba(255,255,255,0.06)', color: '#ffffff'}}>{log.action}</span></td>
													<td className={styles.idCell}>{log.target_id || '—'}</td>
													<td>{log.reason || '—'}</td>
												</tr>
											))}
										</tbody>
									</table>
								</div>
							</div>
						</>
					)}

					{/* ROLES & ACLS */}
					{activeTab === 'admins' && (
						<div className={styles.panelCard}>
							<div className={styles.panelHeader}>
								<div className={styles.panelTitle}>Roles & Authority Matrix</div>
							</div>
							<div className={styles.tableContainer}>
								<table className={styles.dataTable}>
									<thead>
										<tr>
											<th>Username</th>
											<th>Role</th>
											<th>ACLs</th>
											<th>Action</th>
										</tr>
									</thead>
									<tbody>
										{users.map((u) => {
											const role = getRoleLabel(u);
											return (
												<tr key={u.id}>
													<td><strong>{u.username}</strong></td>
													<td><span style={{color: role.color, fontWeight: 700}}>{role.name}</span></td>
													<td><code style={{fontSize: '0.74rem', color: '#a1a1aa'}}>{u.acls?.length ? u.acls.join(', ') : 'standard_user'}</code></td>
													<td>
														<button type="button" className={styles.btnSecondary} onClick={() => openManageUser(u)}>
															Edit Role
														</button>
													</td>
												</tr>
											);
										})}
									</tbody>
								</table>
							</div>
						</div>
					)}

					{/* SECURITY & SETTINGS */}
					{activeTab === 'settings' && (
						<div className={styles.panelCard}>
							<div className={styles.panelHeader}>
								<div className={styles.panelTitle}>SYNC Security & Password Policy</div>
							</div>
							<div style={{display: 'flex', flexDirection: 'column', gap: '14px', maxWidth: '680px', fontSize: '0.88rem'}}>
								<div style={{display: 'flex', justifyContent: 'space-between', borderBottom: '1px solid rgba(255,255,255,0.06)', paddingBottom: '10px'}}>
									<span style={{color: '#71717a'}}>Password Storage:</span>
									<strong style={{color: '#34d399'}}>Argon2id One-Way Salted Hashing</strong>
								</div>
								<div style={{display: 'flex', justifyContent: 'space-between', borderBottom: '1px solid rgba(255,255,255,0.06)', paddingBottom: '10px'}}>
									<span style={{color: '#71717a'}}>Plaintext Password Viewing:</span>
									<strong style={{color: '#f87171'}}>DISABLED (Use Reset Link instead)</strong>
								</div>
								<div style={{display: 'flex', justifyContent: 'space-between', borderBottom: '1px solid rgba(255,255,255,0.06)', paddingBottom: '10px'}}>
									<span style={{color: '#71717a'}}>Badge Catalog:</span>
									<strong style={{color: '#fbbf24'}}>{badges.length} Custom Vector SVG Badges</strong>
								</div>
								<div style={{display: 'flex', justifyContent: 'space-between', borderBottom: '1px solid rgba(255,255,255,0.06)', paddingBottom: '10px'}}>
									<span style={{color: '#71717a'}}>Persistence:</span>
									<strong style={{color: '#38bdf8'}}>Firebase Cloud Database (Live Sync)</strong>
								</div>
							</div>
						</div>
					)}
				</div>
			</main>

			{/* MANAGE USER ("GIVE ANYTHING") MODAL */}
			{manageUser && (
				<div className={styles.modalBackdrop} onClick={() => setManageUser(null)}>
					<div className={styles.modalCardWide} onClick={(e) => e.stopPropagation()}>
						<div className={styles.modalHeader}>
							<div>
								<div className={styles.modalTitle}>Manage User: {manageUser.username}</div>
								<div style={{fontSize: '0.74rem', color: '#71717a'}}>
									ID: {manageUser.id} · Email: {canViewEmail ? manageUser.email || '—' : 'Protected'} · IP: {manageUser.last_active_ip || '—'} · Password: {manageUser.has_password ? 'Set (Argon2id Encrypted)' : 'None'}
								</div>
							</div>
							<button type="button" className={styles.modalClose} onClick={() => setManageUser(null)}>✕</button>
						</div>

						{/* Display Name & Role */}
						<div style={{display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px'}}>
							<div className={styles.formGroup}>
								<label className={styles.formLabel}>Display Name</label>
								<input className={styles.formInput} value={editDisplayName} onChange={(e) => setEditDisplayName(e.target.value)} />
							</div>
							<div className={styles.formGroup}>
								<label className={styles.formLabel}>Authority Role (ACL)</label>
								<select className={styles.formSelect} value={editRole} onChange={(e) => setEditRole(e.target.value as typeof editRole)}>
									<option value="OWNER">OWNER — Full Access (*)</option>
									<option value="ADMIN">ADMIN — Users, Badges, Flags, Bans</option>
									<option value="MODERATOR">MODERATOR — Reports Only</option>
									<option value="USER">USER — Standard Member</option>
								</select>
							</div>
						</div>

						{/* Privilege Toggles */}
						<div style={{display: 'flex', flexWrap: 'wrap', gap: '10px'}}>
							{[
								{label: 'SYNC+ Premium', val: editIsPremium, set: setEditIsPremium, color: '#c084fc'},
								{label: 'Staff Flag', val: editIsStaff, set: setEditIsStaff, color: '#38bdf8'},
								{label: 'Partner Flag', val: editIsPartner, set: setEditIsPartner, color: '#2dd4bf'},
								{label: 'Bug Hunter Flag', val: editIsBugHunter, set: setEditIsBugHunter, color: '#fbbf24'},
								{label: 'Rate-Limit Bypass', val: editIsRateLimitBypass, set: setEditIsRateLimitBypass, color: '#a8ff00'},
								{label: 'Email Verified', val: editEmailVerified, set: setEditEmailVerified, color: '#34d399'},
							].map((item) => (
								<button
									key={item.label}
									type="button"
									className={`${styles.filterChip} ${item.val ? styles.badgeToggleActive : ''}`}
									style={item.val ? {borderColor: item.color, color: '#fff'} : undefined}
									onClick={() => item.set(!item.val)}
								>
									{item.val ? '✓ ' : '+ '}
									{item.label}
								</button>
							))}
						</div>

						{/* Per-user custom limits */}
						<div>
							<div className={styles.formLabel} style={{marginBottom: '6px'}}>Custom Per-User Limit Overrides (leave blank to use tier default)</div>
							<div style={{display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: '8px'}}>
								<input type="number" className={styles.formInput} placeholder="Upload MB" value={editCustomUploadMB} onChange={(e) => setEditCustomUploadMB(e.target.value)} />
								<input type="number" className={styles.formInput} placeholder="Max Guilds" value={editCustomMaxGuilds} onChange={(e) => setEditCustomMaxGuilds(e.target.value)} />
								<input type="number" className={styles.formInput} placeholder="Msg Length" value={editCustomMsgLen} onChange={(e) => setEditCustomMsgLen(e.target.value)} />
								<input type="number" className={styles.formInput} placeholder="Max Badges" value={editCustomMaxBadges} onChange={(e) => setEditCustomMaxBadges(e.target.value)} />
							</div>
						</div>

						{/* 40-Badge Visual Picker */}
						<div>
							<div style={{display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px', flexWrap: 'wrap', gap: '8px'}}>
								<span className={styles.formLabel}>Badges ({editBadgeIds.size} / {badges.length} selected)</span>
								<div style={{display: 'flex', gap: '6px', flexWrap: 'wrap'}}>
									<input
										type="text"
										className={styles.formInput}
										style={{padding: '4px 10px', fontSize: '0.76rem', width: '160px'}}
										placeholder="Filter badges..."
										value={pickerSearch}
										onChange={(e) => setPickerSearch(e.target.value)}
									/>
									<button type="button" className={styles.btnSecondary} style={{fontSize: '0.72rem', padding: '4px 8px'}} onClick={() => setEditBadgeIds(new Set(badges.map((b) => b.id)))}>
										Give All
									</button>
									<button type="button" className={styles.btnSecondary} style={{fontSize: '0.72rem', padding: '4px 8px'}} onClick={() => setEditBadgeIds(new Set())}>
										Clear All
									</button>
								</div>
							</div>

							<div className={styles.chipRow} style={{marginBottom: '8px'}}>
								{BADGE_CATEGORIES.map((cat) => (
									<button
										key={cat}
										type="button"
										className={`${styles.filterChip} ${pickerCategory === cat ? styles.filterChipActive : ''}`}
										onClick={() => setPickerCategory(cat)}
									>
										{cat}
									</button>
								))}
							</div>

							<div className={styles.badgePickerGrid}>
								{filteredPickerBadges.map((b) => {
									const active = editBadgeIds.has(b.id);
									return (
										<button
											key={b.id}
											type="button"
											className={`${styles.badgeToggle} ${active ? styles.badgeToggleActive : ''}`}
											onClick={() => {
												setEditBadgeIds((prev) => {
													const next = new Set(prev);
													if (next.has(b.id)) next.delete(b.id);
													else next.add(b.id);
													return next;
												});
											}}
										>
											<img src={b.assetUrl} alt={b.name} />
											<span style={{overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap'}}>{b.name}</span>
										</button>
									);
								})}
							</div>
						</div>

						<div style={{display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: '6px'}}>
							<button type="button" className={styles.btnSecondary} onClick={() => handleCreateResetLink(manageUser)}>
								Generate Password Reset Link
							</button>
							<div style={{display: 'flex', gap: '8px'}}>
								<button type="button" className={styles.btnSecondary} onClick={() => setManageUser(null)}>
									Cancel
								</button>
								<button type="button" className={styles.btnPrimary} disabled={isSavingUser} onClick={handleSaveUser}>
									{isSavingUser ? 'Saving...' : 'Save Changes'}
								</button>
							</div>
						</div>
					</div>
				</div>
			)}

			{/* QUICK GRANT BADGE MODAL */}
			{grantBadgeTarget && (
				<div className={styles.modalBackdrop} onClick={() => setGrantBadgeTarget(null)}>
					<div className={styles.modalCard} onClick={(e) => e.stopPropagation()}>
						<div className={styles.modalHeader}>
							<div style={{display: 'flex', alignItems: 'center', gap: '10px'}}>
								<img src={grantBadgeTarget.assetUrl} alt={grantBadgeTarget.name} style={{width: '28px', height: '28px'}} />
								<div className={styles.modalTitle}>Grant / Remove: {grantBadgeTarget.name}</div>
							</div>
							<button type="button" className={styles.modalClose} onClick={() => setGrantBadgeTarget(null)}>✕</button>
						</div>
						<div style={{maxHeight: '340px', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: '6px'}}>
							{users.map((u) => {
								const has = (u.badge_ids ?? []).includes(grantBadgeTarget.id);
								return (
									<div key={u.id} style={{display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '8px 10px', borderRadius: '8px', background: '#111116'}}>
										<div>
											<strong style={{color: '#fff'}}>{u.username}</strong>
											{u.global_name && u.global_name !== u.username && (
												<span style={{color: '#71717a', marginLeft: '6px', fontSize: '0.78rem'}}>({u.global_name})</span>
											)}
										</div>
										<button
											type="button"
											className={has ? styles.btnDanger : styles.btnPrimary}
											style={{padding: '4px 10px', fontSize: '0.74rem'}}
											onClick={() => handleQuickGrantBadge(u, grantBadgeTarget)}
										>
											{has ? 'Remove' : 'Grant'}
										</button>
									</div>
								);
							})}
						</div>
					</div>
				</div>
			)}

			{/* SUSPEND / BAN MODAL */}
			{banUser && (
				<div className={styles.modalBackdrop} onClick={() => setBanUser(null)}>
					<div className={styles.modalCard} onClick={(e) => e.stopPropagation()}>
						<div className={styles.modalHeader}>
							<div className={styles.modalTitle}>Suspend Account: {banUser.username}</div>
							<button type="button" className={styles.modalClose} onClick={() => setBanUser(null)}>✕</button>
						</div>
						<div className={styles.formGroup}>
							<label className={styles.formLabel}>Duration</label>
							<select className={styles.formSelect} value={banHours} onChange={(e) => setBanHours(Number(e.target.value))}>
								<option value={1}>1 Hour</option>
								<option value={24}>24 Hours</option>
								<option value={168}>7 Days</option>
								<option value={720}>30 Days</option>
								<option value={0}>Permanent</option>
							</select>
						</div>
						<div className={styles.formGroup}>
							<label className={styles.formLabel}>Reason</label>
							<input type="text" className={styles.formInput} value={banReason} onChange={(e) => setBanReason(e.target.value)} />
						</div>
						<div style={{display: 'flex', justifyContent: 'flex-end', gap: '8px', marginTop: '12px'}}>
							<button type="button" className={styles.btnSecondary} onClick={() => setBanUser(null)}>Cancel</button>
							<button type="button" className={styles.btnDanger} onClick={handleConfirmBan}>Confirm Suspension</button>
						</div>
					</div>
				</div>
			)}

			{/* PASSWORD RESET LINK MODAL */}
			{resetLinkData && (
				<div className={styles.modalBackdrop} onClick={() => setResetLinkData(null)}>
					<div className={styles.modalCard} onClick={(e) => e.stopPropagation()}>
						<div className={styles.modalHeader}>
							<div className={styles.modalTitle}>Password Reset Link</div>
							<button type="button" className={styles.modalClose} onClick={() => setResetLinkData(null)}>✕</button>
						</div>
						<div style={{fontSize: '0.84rem', color: '#a1a1aa'}}>
							Single-use reset link for <strong>{resetLinkData.username}</strong> (passwords are encrypted with Argon2id and never exposed):
						</div>
						<div style={{display: 'flex', gap: '8px'}}>
							<input type="text" readOnly className={styles.formInput} style={{flex: 1, fontFamily: 'monospace', fontSize: '0.78rem'}} value={resetLinkData.url} />
							<button
								type="button"
								className={styles.btnPrimary}
								onClick={() => {
									navigator.clipboard.writeText(resetLinkData.url);
									showNotification('Copied reset link');
								}}
							>
								<CopyIcon size={16} />
							</button>
						</div>
						<div style={{display: 'flex', justifyContent: 'flex-end', marginTop: '12px'}}>
							<button type="button" className={styles.btnSecondary} onClick={() => setResetLinkData(null)}>Done</button>
						</div>
					</div>
				</div>
			)}
		</div>
	);
}

export default SyncControlPanel;
