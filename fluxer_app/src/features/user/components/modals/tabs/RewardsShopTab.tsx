// SPDX-License-Identifier: AGPL-3.0-or-later

import Authentication from '@app/features/auth/state/Authentication';
import {
	detectSyncPlatform,
	getClientRewardedAdAdapter,
	getSyncPlatformLabel,
} from '@app/features/rewards/adapters/RewardedAdAdapters';
import {
	getDecorationCardBgClass,
	getDecorationFrameBaseClass,
	resolveDecorationClass,
} from '@app/features/rewards/utils/resolveDecorationClass';
import {
	type AdSessionHistoryItem,
	applyShopDecorations,
	type DecorationSlot,
	type EquippedDecorationIds,
	type EquippedDecorationsPublic,
	fetchAdHistory,
	fetchShopCatalog,
	fetchTransactions,
	fetchWalletSnapshot,
	purchaseShopDecoration,
	setEquippedCacheEntry,
	type ShopDecorationItem,
	startAdSession,
	type UraniumTransaction,
	type WalletSnapshot,
} from '@app/features/rewards/SyncRewardsClient';
import {Button} from '@app/features/ui/button/Button';
import styles from '@app/features/user/components/modals/tabs/RewardsShopTab.module.css';
import Users from '@app/features/user/state/Users';
import {getUserAvatarURL} from '@app/features/user/utils/AvatarUtils';
import {clsx} from 'clsx';
import {observer} from 'mobx-react-lite';
import type React from 'react';
import {useCallback, useEffect, useMemo, useState} from 'react';

type SubTab = 'studio' | 'wallet' | 'history';
type CategoryFilter =
	| 'all'
	| 'owned'
	| 'equipped'
	| 'avatar_decorations'
	| 'profile_effect'
	| 'profile_background'
	| 'name_decoration'
	| 'exclusive';

type DemoThemeId = 'dark' | 'light' | 'glass_dark' | 'glass_light' | 'punk';

const ALL_SLOTS: DecorationSlot[] = ['frame', 'effect', 'background', 'name'];
const EMPTY_IDS: EquippedDecorationIds = {frame: null, effect: null, name: null, background: null};

const DEMO_THEMES: Array<{id: DemoThemeId; label: string; className: string}> = [
	{id: 'dark', label: 'Dark', className: styles.demoThemeDark},
	{id: 'light', label: 'Light', className: styles.demoThemeLight},
	{id: 'glass_dark', label: 'Glass Dark', className: styles.demoThemeGlassDark},
	{id: 'glass_light', label: 'Glass Light', className: styles.demoThemeGlassLight},
	{id: 'punk', label: 'SYNC Punk', className: styles.demoThemePunk},
];

const TX_LABELS: Record<string, string> = {
	ad_reward: 'Ad Reward',
	decoration_purchase: 'Decoration Purchase',
	admin_grant: 'Admin Grant',
	admin_revoke: 'Admin Revoke',
	refund: 'Refund',
	promo_reward: 'Promotional Reward',
};

const CATEGORY_FILTERS: Array<{id: CategoryFilter; label: string}> = [
	{id: 'all', label: 'All'},
	{id: 'owned', label: 'Owned'},
	{id: 'equipped', label: 'Equipped'},
	{id: 'avatar_decorations', label: 'Avatar Frames'},
	{id: 'profile_effect', label: 'Profile Effects'},
	{id: 'profile_background', label: 'Backgrounds'},
	{id: 'name_decoration', label: 'Name Styles'},
	{id: 'exclusive', label: 'Exclusive'},
];

const SLOT_LABELS: Record<DecorationSlot, string> = {
	frame: 'Avatar Frame',
	effect: 'Profile Effect',
	background: 'Profile Background',
	name: 'Name Decoration',
};

function formatDate(iso: string): string {
	const d = new Date(iso);
	if (Number.isNaN(d.getTime())) return '—';
	return d.toLocaleString();
}

function toPublicMap(
	ids: EquippedDecorationIds,
	itemById: ReadonlyMap<string, ShopDecorationItem>,
): EquippedDecorationsPublic {
	const pick = (id: string | null) => {
		if (!id) return null;
		const it = itemById.get(id);
		if (!it) return null;
		return {
			id: it.id,
			name: it.name,
			css_key: it.css_key,
			accent_color: it.accent_color,
			secondary_color: it.secondary_color,
			animated: it.animated,
		};
	};
	return {
		frame: pick(ids.frame),
		effect: pick(ids.effect),
		name: pick(ids.name),
		background: pick(ids.background),
	};
}

function DecorationPreview({
	item,
	displayName,
	avatarUrl,
}: {
	item: ShopDecorationItem;
	displayName: string;
	avatarUrl?: string | null;
}) {
	const initial = (displayName.trim().slice(0, 1) || 'S').toUpperCase();
	const cssClass = resolveDecorationClass(item.css_key);
	const avatarNode = avatarUrl ? (
		<img
			src={avatarUrl}
			alt=""
			className={styles.previewAvatar}
			style={{objectFit: 'cover'}}
		/>
	) : (
		<div className={styles.previewAvatar}>{initial}</div>
	);

	if (item.slot === 'frame') {
		return (
			<div className={styles.previewStage}>
				<span className={styles.animBadge}>Live</span>
				<div data-sync-deco="true" className={clsx(getDecorationFrameBaseClass(), cssClass)}>
					{avatarNode}
				</div>
			</div>
		);
	}
	if (item.slot === 'background') {
		return (
			<div className={styles.previewStage}>
				<span className={styles.animBadge}>Live</span>
				<div data-sync-deco="true" className={clsx(styles.previewBgThumb, cssClass)}>
					<span className={styles.previewBgLabel}>{item.name}</span>
				</div>
			</div>
		);
	}
	if (item.slot === 'effect') {
		const miniAvatar = avatarUrl ? (
			<img src={avatarUrl} alt="" className={styles.previewMiniAvatar} />
		) : (
			<div className={styles.previewMiniAvatar}>{initial}</div>
		);
		return (
			<div className={styles.previewStage}>
				<span className={styles.animBadge}>Live</span>
				<div className={styles.previewMiniProfile}>
					<div className={styles.previewMiniBanner}>
						<div
							aria-hidden="true"
							data-sync-deco="true"
							className={cssClass}
							style={{position: 'absolute', inset: 0, pointerEvents: 'none'}}
						/>
					</div>
					<div className={styles.previewMiniInfo}>
						{miniAvatar}
						<span className={styles.previewMiniName}>{displayName || 'SYNC User'}</span>
					</div>
				</div>
			</div>
		);
	}
	return (
		<div className={styles.previewStage}>
			<span className={styles.animBadge}>Live</span>
			<span data-sync-deco="true" className={clsx(styles.previewName, cssClass)}>
				{displayName || 'SYNC User'}
			</span>
		</div>
	);
}

function DemoProfileShowcase({
	shopItems,
	displayName,
	handle,
	avatarUrl,
	bannerUrl,
	previewFrame,
	previewEffect,
	previewBackground,
	previewName,
	savedIds,
	demoTheme,
	onThemeChange,
	onShuffle,
	onReset,
	onClearSlot,
}: {
	shopItems: Array<ShopDecorationItem>;
	displayName: string;
	handle: string;
	avatarUrl?: string | null;
	bannerUrl?: string | null;
	previewFrame: ShopDecorationItem | null;
	previewEffect: ShopDecorationItem | null;
	previewBackground: ShopDecorationItem | null;
	previewName: ShopDecorationItem | null;
	savedIds: EquippedDecorationIds;
	demoTheme: DemoThemeId;
	onThemeChange: (t: DemoThemeId) => void;
	onShuffle: () => void;
	onReset: () => void;
	onClearSlot: (slot: DecorationSlot) => void;
}) {
	const themeObj = DEMO_THEMES.find((t) => t.id === demoTheme) ?? DEMO_THEMES[0];
	const initial = (displayName.trim().slice(0, 1) || 'S').toUpperCase();
	const frameClass = previewFrame ? resolveDecorationClass(previewFrame.css_key) : '';
	const effectClass = previewEffect ? resolveDecorationClass(previewEffect.css_key) : '';
	const bgClass = previewBackground ? resolveDecorationClass(previewBackground.css_key) : '';
	const nameClass = previewName ? resolveDecorationClass(previewName.css_key) : '';
	const avatarNode = avatarUrl ? (
		<img src={avatarUrl} alt="" className={styles.demoAvatarImg} />
	) : (
		<div className={styles.demoAvatarImg}>{initial}</div>
	);
	const slotPreviewMap: Record<DecorationSlot, ShopDecorationItem | null> = {
		frame: previewFrame,
		effect: previewEffect,
		background: previewBackground,
		name: previewName,
	};

	return (
		<section className={styles.demoSection} data-flx="rewards.demo-profile-showcase">
			<div className={styles.demoHeader}>
				<div className={styles.demoTitleWrap}>
					<div className={styles.demoTitleRow}>
						<span className={styles.liveDot} data-sync-deco="true" aria-hidden="true" />
						<h3 className={styles.cardTitle}>Live Profile Preview</h3>
					</div>
					<p className={styles.cardDesc}>
						Preview animated frames, banner effects, full-card backgrounds, and name styles across every SYNC theme before saving.
					</p>
				</div>
				<div className={styles.demoControls}>
					<Button size="sm" variant="secondary" disabled={shopItems.length === 0} onClick={onShuffle}>
						Shuffle Look
					</Button>
					<Button size="sm" variant="secondary" onClick={onReset}>
						Reset
					</Button>
				</div>
			</div>

			<div className={styles.themeBar} role="group" aria-label="Demo profile theme">
				{DEMO_THEMES.map((t) => (
					<button
						key={t.id}
						type="button"
						className={clsx(styles.themeChip, demoTheme === t.id && styles.themeChipActive)}
						onClick={() => onThemeChange(t.id)}
					>
						{t.label}
					</button>
				))}
			</div>

			<div className={styles.demoLayout}>
				<div className={clsx(styles.demoBackdrop, themeObj.className)}>
					<div className={clsx(styles.demoCard, bgClass && styles.demoCardHasDarkBg)}>
						{bgClass && (
							<div
								aria-hidden="true"
								data-sync-deco="true"
								className={clsx(getDecorationCardBgClass(), bgClass)}
							/>
						)}
						<div className={styles.demoCardContent}>
							<div className={styles.demoBanner}>
								{bannerUrl && (
									<img
										src={bannerUrl}
										alt=""
										aria-hidden="true"
										style={{position: 'absolute', inset: 0, width: '100%', height: '100%', objectFit: 'cover'}}
									/>
								)}
								{effectClass && (
									<div
										aria-hidden="true"
										data-sync-deco="true"
										className={clsx(styles.demoBannerFx, effectClass)}
									/>
								)}
								<span className={styles.demoBannerBadge}>{themeObj.label}</span>
							</div>
							<div className={styles.demoBody}>
								<div className={styles.demoAvatarRow}>
									<div className={styles.demoAvatarCutout}>
										<div
											data-sync-deco="true"
											className={clsx(frameClass && getDecorationFrameBaseClass(), frameClass)}
										>
											{avatarNode}
										</div>
										<span className={styles.demoStatusDot} aria-hidden="true" />
									</div>
									<span className={styles.demoActionPill}>Message</span>
								</div>
								<div className={styles.demoNameRow}>
									<span
										data-sync-deco={nameClass ? 'true' : undefined}
										className={clsx(styles.demoDisplayName, nameClass)}
									>
										{displayName || 'SYNC User'}
									</span>
								</div>
								<div className={styles.demoHandle}>@{handle} · Online</div>
								<p className={styles.demoBio}>
									This live preview mirrors your public profile popout and modal across desktop, web, and mobile.
								</p>
								<div className={styles.demoMetaRow}>
									<span className={styles.demoRoleChip}>Live Sync</span>
									<span className={styles.demoRoleChip}>Uranium Cosmetics</span>
								</div>
							</div>
						</div>
					</div>
				</div>

				<div className={styles.demoSlotPanel}>
					{ALL_SLOTS.map((slot) => {
						const item = slotPreviewMap[slot];
						const isSaved = item ? savedIds[slot] === item.id : savedIds[slot] === null;
						return (
							<div key={slot} className={styles.demoSlotCard}>
								<div className={styles.demoSlotMeta}>
									<span className={styles.demoSlotLabel}>
										{SLOT_LABELS[slot]} {item && !item.owned ? '· Previewing (not owned)' : item && !isSaved ? '· Unsaved' : ''}
									</span>
									<span className={styles.demoSlotName}>{item?.name ?? 'None selected'}</span>
								</div>
								{item && (
									<Button size="sm" variant="secondary" onClick={() => onClearSlot(slot)}>
										Clear
									</Button>
								)}
							</div>
						);
					})}
					<p className={styles.demoTip}>
						Hover any card to preview live. For <strong>owned</strong> items, click <strong>Select</strong> and hit <strong>Save Changes</strong> to publish globally to your public profile.
					</p>
				</div>
			</div>
		</section>
	);
}

export const RewardsShopTab: React.FC = observer(() => {
	const platform = useMemo(() => detectSyncPlatform(), []);
	const userId = Authentication.isAuthenticated ? Authentication.currentUserId : null;
	const currentUser = Users.currentUser;
	const displayName = currentUser?.globalName || currentUser?.username || 'SYNC User';
	const handle = currentUser?.username || 'sync_member';
	const avatarUrl = currentUser ? getUserAvatarURL({id: currentUser.id, avatar: currentUser.avatar}, true) : null;

	const [subTab, setSubTab] = useState<SubTab>('studio');
	const [wallet, setWallet] = useState<WalletSnapshot | null>(null);
	const [shopItems, setShopItems] = useState<Array<ShopDecorationItem>>([]);
	const [transactions, setTransactions] = useState<Array<UraniumTransaction>>([]);
	const [adHistory, setAdHistory] = useState<Array<AdSessionHistoryItem>>([]);
	const [catFilter, setCatFilter] = useState<CategoryFilter>('all');
	const [searchQuery, setSearchQuery] = useState('');
	const [txFilter, setTxFilter] = useState<string>('all');
	const [loading, setLoading] = useState(true);
	const [busyAd, setBusyAd] = useState(false);
	const [busyItemId, setBusyItemId] = useState<string | null>(null);
	const [savingLoadout, setSavingLoadout] = useState(false);
	const [confirmItem, setConfirmItem] = useState<ShopDecorationItem | null>(null);
	const [notice, setNotice] = useState<{kind: 'info' | 'success' | 'error'; text: string} | null>(null);

	// Server-authoritative saved loadout + editable draft + non-persistent hover/try preview
	const [savedLoadout, setSavedLoadout] = useState<EquippedDecorationIds>(EMPTY_IDS);
	const [draftLoadout, setDraftLoadout] = useState<EquippedDecorationIds>(EMPTY_IDS);
	const [demoTheme, setDemoTheme] = useState<DemoThemeId>('dark');
	const [tryOverlay, setTryOverlay] = useState<Partial<EquippedDecorationIds>>({});
	const [hoveredItem, setHoveredItem] = useState<ShopDecorationItem | null>(null);
	const [initializedLoadout, setInitializedLoadout] = useState(false);

	const loadAll = useCallback(async () => {
		setLoading(true);
		const [wRes, sRes, tRes, aRes] = await Promise.all([
			fetchWalletSnapshot(platform),
			fetchShopCatalog(),
			fetchTransactions(txFilter, 60),
			fetchAdHistory(30),
		]);
		if (wRes.ok) setWallet(wRes.data);
		else setNotice({kind: 'error', text: wRes.message});
		if (sRes.ok) {
			const items = sRes.data.items;
			setShopItems(items);
			const nextSaved: EquippedDecorationIds = {
				frame: sRes.data.equipped.frame ?? null,
				effect: sRes.data.equipped.effect ?? null,
				name: sRes.data.equipped.name ?? null,
				background: sRes.data.equipped.background ?? null,
			};
			setSavedLoadout(nextSaved);
			if (!initializedLoadout) {
				setDraftLoadout(nextSaved);
				// If user has nothing equipped yet, showcase a vibrant non-saved demo overlay
				const hasAny = ALL_SLOTS.some((s) => Boolean(nextSaved[s]));
				if (!hasAny && items.length > 0) {
					setTryOverlay({
						frame: items.find((i) => i.id === 'excl_uranium_halo')?.id ?? null,
						effect: items.find((i) => i.id === 'fx_aurora_drift')?.id ?? null,
						background: items.find((i) => i.id === 'bg_aurora_glass')?.id ?? null,
						name: items.find((i) => i.id === 'name_solar_flare')?.id ?? null,
					});
				}
				setInitializedLoadout(true);
			}
			// Keep public profile cache immediately aligned with backend source of truth
			if (userId) {
				const map = new Map(items.map((i) => [i.id, i]));
				setEquippedCacheEntry(userId, toPublicMap(nextSaved, map));
			}
		}
		if (tRes.ok) setTransactions(tRes.data.transactions);
		if (aRes.ok) setAdHistory(aRes.data.sessions);
		setLoading(false);
	}, [platform, txFilter, userId, initializedLoadout]);

	useEffect(() => {
		if (!userId) return;
		void loadAll();
	}, [userId, loadAll]);

	const itemById = useMemo(() => new Map(shopItems.map((i) => [i.id, i])), [shopItems]);

	const dirtySlots = useMemo(
		() => ALL_SLOTS.filter((slot) => draftLoadout[slot] !== savedLoadout[slot]),
		[draftLoadout, savedLoadout],
	);
	const hasUnsavedChanges = dirtySlots.length > 0;

	const resolvePreviewItem = (slot: DecorationSlot): ShopDecorationItem | null => {
		if (hoveredItem?.slot === slot) return hoveredItem;
		const tryId = tryOverlay[slot];
		if (tryId !== undefined) return tryId ? (itemById.get(tryId) ?? null) : null;
		const draftId = draftLoadout[slot];
		return draftId ? (itemById.get(draftId) ?? null) : null;
	};

	const handleSelectOrTry = (item: ShopDecorationItem) => {
		if (item.owned) {
			// Owned item edits the real draft loadout (saved via Save Changes)
			setTryOverlay((prev) => {
				const next = {...prev};
				delete next[item.slot];
				return next;
			});
			setDraftLoadout((prev) => ({
				...prev,
				[item.slot]: prev[item.slot] === item.id ? null : item.id,
			}));
		} else {
			// Unowned item only previews on the demo card (never saved/equipped server-side)
			setTryOverlay((prev) => ({
				...prev,
				[item.slot]: prev[item.slot] === item.id ? undefined : item.id,
			}));
		}
	};

	const handleClearSlot = (slot: DecorationSlot) => {
		if (tryOverlay[slot] !== undefined) {
			setTryOverlay((prev) => {
				const next = {...prev};
				delete next[slot];
				return next;
			});
		} else {
			setDraftLoadout((prev) => ({...prev, [slot]: null}));
		}
	};

	const handleShuffleLook = () => {
		const next: Partial<EquippedDecorationIds> = {};
		for (const slot of ALL_SLOTS) {
			const pool = shopItems.filter((i) => i.slot === slot);
			if (pool.length === 0) continue;
			const cur = tryOverlay[slot] ?? draftLoadout[slot];
			const others = pool.filter((i) => i.id !== cur);
			const choice = (others.length > 0 ? others : pool)[Math.floor(Math.random() * (others.length || pool.length))];
			next[slot] = choice.id;
		}
		setTryOverlay(next);
	};

	const handleResetPreview = () => {
		setTryOverlay({});
		setDraftLoadout(savedLoadout);
	};

	const handleSaveLoadout = async () => {
		if (!userId || !hasUnsavedChanges) return;
		setSavingLoadout(true);
		setNotice(null);
		try {
			const payload: Partial<EquippedDecorationIds> = {};
			for (const slot of dirtySlots) payload[slot] = draftLoadout[slot];
			const res = await applyShopDecorations(payload);
			if (!res.ok) {
				setNotice({kind: 'error', text: res.message});
				return;
			}
			const nextSaved: EquippedDecorationIds = {
				frame: res.data.equipped.frame ?? null,
				effect: res.data.equipped.effect ?? null,
				name: res.data.equipped.name ?? null,
				background: res.data.equipped.background ?? null,
			};
			setSavedLoadout(nextSaved);
			setDraftLoadout(nextSaved);
			setTryOverlay({});
			setEquippedCacheEntry(userId, toPublicMap(nextSaved, itemById));
			setNotice({
				kind: 'success',
				text: 'Profile customization saved! Your public profile and cards are now updated everywhere.',
			});
			await loadAll();
		} finally {
			setSavingLoadout(false);
		}
	};

	const handleWatchAd = async () => {
		setBusyAd(true);
		setNotice(null);
		try {
			const adapter = getClientRewardedAdAdapter(platform);
			if (!wallet?.ad_availability.available || !adapter.isSupported()) {
				setNotice({
					kind: 'info',
					text: 'No advertisements are available right now. Please try again later.',
				});
				return;
			}
			const startRes = await startAdSession(platform, `ad:${platform}:${Date.now()}`);
			if (!startRes.ok) {
				setNotice({kind: 'error', text: startRes.message});
				return;
			}
			const playRes = await adapter.showRewardedAd(startRes.data.session, userId ?? '');
			setNotice({
				kind: playRes.status === 'submitted_for_verification' ? 'success' : 'info',
				text: playRes.message,
			});
			if (playRes.status === 'submitted_for_verification') {
				window.setTimeout(() => {
					void loadAll();
				}, 2500);
			}
		} finally {
			setBusyAd(false);
		}
	};

	const handlePurchase = async (item: ShopDecorationItem) => {
		setBusyItemId(item.id);
		setNotice(null);
		try {
			const res = await purchaseShopDecoration(item.id, platform);
			if (!res.ok) {
				setNotice({kind: 'error', text: res.message});
				return;
			}
			setConfirmItem(null);
			setTryOverlay((prev) => {
				const next = {...prev};
				delete next[item.slot];
				return next;
			});
			setDraftLoadout((prev) => ({...prev, [item.slot]: item.id}));
			setNotice({
				kind: 'success',
				text: `Purchased ${item.name}! Click "Save Changes" to apply it to your public profile.`,
			});
			await loadAll();
		} finally {
			setBusyItemId(null);
		}
	};

	const filteredShop = useMemo(() => {
		const q = searchQuery.trim().toLowerCase();
		return shopItems.filter((item) => {
			if (catFilter === 'owned' && !item.owned) return false;
			if (catFilter === 'equipped' && savedLoadout[item.slot] !== item.id) return false;
			if (catFilter === 'avatar_decorations' && item.slot !== 'frame') return false;
			if (catFilter === 'profile_effect' && item.category !== 'profile_effect') return false;
			if (catFilter === 'profile_background' && item.category !== 'profile_background') return false;
			if (catFilter === 'name_decoration' && item.category !== 'name_decoration') return false;
			if (catFilter === 'exclusive' && item.category !== 'exclusive') return false;
			if (!q) return true;
			return (
				item.name.toLowerCase().includes(q) ||
				item.description.toLowerCase().includes(q) ||
				item.rarity.toLowerCase().includes(q) ||
				SLOT_LABELS[item.slot].toLowerCase().includes(q)
			);
		});
	}, [shopItems, catFilter, savedLoadout, searchQuery]);

	const adAvail = wallet?.ad_availability;
	const clientSdkReady = getClientRewardedAdAdapter(platform).isSupported();
	const canWatchAd = Boolean(adAvail?.available && clientSdkReady && !busyAd);
	const ownedCount = shopItems.filter((i) => i.owned).length;
	const equippedCount = ALL_SLOTS.filter((s) => Boolean(savedLoadout[s])).length;

	return (
		<div className={styles.root} data-flx="user.rewards-shop-tab">
			<div className={styles.headerRow}>
				<div>
					<h2 className={styles.title}>Profile Customization Studio &amp; Rewards</h2>
					<p className={styles.subtitle}>
						Customize animated frames, banner effects, profile backgrounds, and name styles with a real-time preview synced to your public profile.
					</p>
				</div>
				<span className={styles.platformPill}>
					{ownedCount} Owned · {equippedCount}/4 Equipped · {getSyncPlatformLabel(platform)}
				</span>
			</div>

			<div className={styles.subTabs} role="tablist" aria-label="Customization Studio sections">
				<button
					type="button"
					role="tab"
					aria-selected={subTab === 'studio'}
					className={clsx(styles.subTab, subTab === 'studio' && styles.subTabActive)}
					onClick={() => setSubTab('studio')}
				>
					Customization Studio ({shopItems.length})
				</button>
				<button
					type="button"
					role="tab"
					aria-selected={subTab === 'wallet'}
					className={clsx(styles.subTab, subTab === 'wallet' && styles.subTabActive)}
					onClick={() => setSubTab('wallet')}
				>
					Uranium Wallet &amp; Ads
				</button>
				<button
					type="button"
					role="tab"
					aria-selected={subTab === 'history'}
					className={clsx(styles.subTab, subTab === 'history' && styles.subTabActive)}
					onClick={() => setSubTab('history')}
				>
					History
				</button>
			</div>

			{notice && (
				<div
					role="status"
					className={clsx(
						styles.notice,
						notice.kind === 'success' && styles.noticeSuccess,
						notice.kind === 'error' && styles.noticeError,
					)}
				>
					{notice.text}
				</div>
			)}

			{hasUnsavedChanges && (
				<div className={styles.saveBar} role="region" aria-label="Unsaved customization changes">
					<div className={styles.saveBarText}>
						<span>You have unsaved customization changes ({dirtySlots.length} {dirtySlots.length === 1 ? 'slot' : 'slots'})</span>
						<span className={styles.saveBarSub}>
							Modified: {dirtySlots.map((s) => SLOT_LABELS[s]).join(', ')}
						</span>
					</div>
					<div className={styles.saveBarBtns}>
						<Button size="sm" variant="secondary" disabled={savingLoadout} onClick={handleResetPreview}>
							Revert
						</Button>
						<Button size="sm" variant="primary" disabled={savingLoadout} onClick={() => void handleSaveLoadout()}>
							{savingLoadout ? 'Saving…' : 'Save Changes'}
						</Button>
					</div>
				</div>
			)}

			{loading && !wallet ? (
				<div className={styles.card}>
					<p className={styles.cardDesc}>Loading your Profile Customization Studio…</p>
				</div>
			) : subTab === 'wallet' ? (
				<>
					<div className={styles.walletGrid}>
						<div className={styles.statCard}>
							<span className={styles.statLabel}>Uranium Balance</span>
							<span className={clsx(styles.statValue, styles.statAccent)}>
								{(wallet?.balance ?? 0).toLocaleString()} U
							</span>
						</div>
						<div className={styles.statCard}>
							<span className={styles.statLabel}>Lifetime Earned</span>
							<span className={styles.statValue}>{(wallet?.lifetime_earned ?? 0).toLocaleString()} U</span>
						</div>
						<div className={styles.statCard}>
							<span className={styles.statLabel}>Lifetime Spent</span>
							<span className={styles.statValue}>{(wallet?.lifetime_spent ?? 0).toLocaleString()} U</span>
						</div>
					</div>

					<section className={styles.card}>
						<div className={styles.adRow}>
							<div className={styles.adMeta}>
								<h3 className={styles.cardTitle}>Watch an Ad</h3>
								<span className={styles.adRewardTag}>
									Earn {adAvail?.reward_amount ?? 5} Uranium per verified ad
								</span>
								<span className={styles.adDaily}>
									Daily rewards remaining: {adAvail?.daily_remaining ?? 0} / {adAvail?.daily_limit ?? 0}
								</span>
							</div>
							<Button variant="primary" disabled={!canWatchAd} onClick={() => void handleWatchAd()}>
								{busyAd ? 'Starting…' : 'Watch an Ad'}
							</Button>
						</div>
						{(!adAvail?.available || !clientSdkReady) && (
							<div className={styles.unavailableBox}>
								{adAvail?.reason === 'DAILY_LIMIT_REACHED'
									? adAvail.message
									: 'No advertisements are available right now. Please try again later.'}
							</div>
						)}
					</section>

					<section className={styles.card}>
						<h3 className={styles.cardTitle}>Recent Transactions</h3>
						{(wallet?.recent_transactions.length ?? 0) === 0 ? (
							<p className={styles.cardDesc}>No Uranium transactions yet.</p>
						) : (
							<div className={styles.txList}>
								{wallet!.recent_transactions.slice(0, 6).map((tx) => (
									<div key={tx.id} className={styles.txRow}>
										<div className={styles.txMain}>
											<span className={styles.txTitle}>{TX_LABELS[tx.type] ?? tx.type}</span>
											<span className={styles.txSub}>
												{tx.description} · {formatDate(tx.createdAt)}
											</span>
										</div>
										<span className={tx.amount >= 0 ? styles.txAmountPos : styles.txAmountNeg}>
											{tx.amount >= 0 ? `+${tx.amount}` : tx.amount} U
										</span>
									</div>
								))}
							</div>
						)}
					</section>
				</>
			) : subTab === 'studio' ? (
				<>
					<DemoProfileShowcase
						shopItems={shopItems}
						displayName={displayName}
						handle={handle}
						avatarUrl={avatarUrl}
						previewFrame={resolvePreviewItem('frame')}
						previewEffect={resolvePreviewItem('effect')}
						previewBackground={resolvePreviewItem('background')}
						previewName={resolvePreviewItem('name')}
						savedIds={savedLoadout}
						demoTheme={demoTheme}
						onThemeChange={setDemoTheme}
						onShuffle={handleShuffleLook}
						onReset={handleResetPreview}
						onClearSlot={handleClearSlot}
					/>

					<div className={styles.searchBarRow}>
						<input
							type="search"
							value={searchQuery}
							onChange={(e) => setSearchQuery(e.target.value)}
							placeholder="Search frames, effects, backgrounds, names…"
							aria-label="Search decorations"
							className={styles.searchInput}
						/>
						<span className={styles.platformPill}>Balance: {(wallet?.balance ?? 0).toLocaleString()} U</span>
					</div>

					<div className={styles.categoryRow}>
						{CATEGORY_FILTERS.map((cat) => (
							<button
								key={cat.id}
								type="button"
								className={clsx(styles.chip, catFilter === cat.id && styles.chipActive)}
								onClick={() => setCatFilter(cat.id)}
							>
								{cat.label}
							</button>
						))}
					</div>

					{filteredShop.length === 0 ? (
						<div className={styles.card}>
							<p className={styles.cardDesc}>No decorations match your current search or filter.</p>
						</div>
					) : (
						<div className={styles.shopGrid}>
							{filteredShop.map((item) => {
								const busy = busyItemId === item.id;
								const canAfford = (wallet?.balance ?? 0) >= item.price_uranium;
								const unavailable = !item.available || item.locked;
								const isSavedEquipped = savedLoadout[item.slot] === item.id;
								const isDraftSelected = draftLoadout[item.slot] === item.id;
								const isTryPreview = tryOverlay[item.slot] === item.id;
								return (
									<article
										key={item.id}
										className={clsx(
											styles.shopCard,
											item.owned && styles.shopCardOwned,
											(isDraftSelected || isTryPreview) && styles.shopCardPreviewing,
										)}
										onMouseEnter={() => setHoveredItem(item)}
										onMouseLeave={() => setHoveredItem((cur) => (cur?.id === item.id ? null : cur))}
									>
										<DecorationPreview item={item} displayName={displayName} avatarUrl={avatarUrl} />
										<div className={styles.shopMeta}>
											<div className={styles.badgeRow}>
												<span className={styles.rarityPill}>{item.rarity}</span>
												<span className={styles.rarityPill}>{SLOT_LABELS[item.slot]}</span>
												{isSavedEquipped ? (
													<span className={clsx(styles.statePill, styles.statePillEquipped)}>Equipped</span>
												) : item.owned ? (
													<span className={styles.statePill}>Owned</span>
												) : unavailable ? (
													<span className={clsx(styles.statePill, styles.statePillUnavailable)}>
														{item.locked ? 'Locked' : 'Unavailable'}
													</span>
												) : null}
											</div>
											<div className={styles.shopName}>{item.name}</div>
											<div className={styles.shopDesc}>{item.description}</div>
										</div>
										<div className={styles.shopFooter}>
											<span className={styles.priceTag}>
												{item.owned ? (isSavedEquipped ? 'Active' : 'In Inventory') : `${item.price_uranium} U`}
											</span>
											<div className={styles.shopFooterBtns}>
												{item.owned ? (
													<Button
														size="sm"
														variant={isDraftSelected ? 'secondary' : 'primary'}
														onClick={() => handleSelectOrTry(item)}
													>
														{isDraftSelected ? 'Remove' : 'Select'}
													</Button>
												) : (
													<>
														<Button
															size="sm"
															variant="secondary"
															onClick={() => handleSelectOrTry(item)}
														>
															{isTryPreview ? 'Stop' : 'Preview'}
														</Button>
														{unavailable ? (
															<Button size="sm" variant="secondary" disabled>
																{item.locked ? 'Locked' : 'N/A'}
															</Button>
														) : (
															<Button
																size="sm"
																variant="primary"
																disabled={busy || !canAfford}
																onClick={() => setConfirmItem(item)}
															>
																{canAfford ? 'Buy' : 'Need U'}
															</Button>
														)}
													</>
												)}
											</div>
										</div>
									</article>
								);
							})}
						</div>
					)}
				</>
			) : (
				<>
					<section className={styles.card}>
						<div className={styles.adRow}>
							<h3 className={styles.cardTitle}>Transaction Ledger</h3>
							<select
								aria-label="Filter transactions"
								value={txFilter}
								onChange={(e) => setTxFilter(e.target.value)}
								style={{
									background: 'var(--background-primary, #0b0b0e)',
									color: 'var(--text-primary)',
									border: '1px solid var(--background-header-secondary)',
									borderRadius: '0.5rem',
									padding: '0.3rem 0.55rem',
									fontSize: '0.78rem',
								}}
							>
								<option value="all">All types</option>
								<option value="ad_reward">Ad Rewards</option>
								<option value="decoration_purchase">Decoration Purchases</option>
								<option value="admin_grant">Admin Grants</option>
								<option value="refund">Refunds</option>
								<option value="promo_reward">Promotional Rewards</option>
							</select>
						</div>
						{transactions.length === 0 ? (
							<p className={styles.cardDesc}>No matching transactions recorded yet.</p>
						) : (
							<div className={styles.txList}>
								{transactions.map((tx) => (
									<div key={tx.id} className={styles.txRow}>
										<div className={styles.txMain}>
											<span className={styles.txTitle}>{TX_LABELS[tx.type] ?? tx.type}</span>
											<span className={styles.txSub}>
												{tx.description} · {formatDate(tx.createdAt)} · Balance after: {tx.balanceAfter} U
											</span>
										</div>
										<span className={tx.amount >= 0 ? styles.txAmountPos : styles.txAmountNeg}>
											{tx.amount >= 0 ? `+${tx.amount}` : tx.amount} U
										</span>
									</div>
								))}
							</div>
						)}
					</section>

					<section className={styles.card}>
						<h3 className={styles.cardTitle}>Ad Reward Sessions</h3>
						{adHistory.length === 0 ? (
							<p className={styles.cardDesc}>No ad sessions recorded yet.</p>
						) : (
							<div className={styles.txList}>
								{adHistory.map((s) => (
									<div key={s.sessionId} className={styles.txRow}>
										<div className={styles.txMain}>
											<span className={styles.txTitle}>
												{s.providerId} · {getSyncPlatformLabel(s.platform)}
											</span>
											<span className={styles.txSub}>
												{s.status.toUpperCase()} · {formatDate(s.createdAt)}
											</span>
										</div>
										<span className={styles.txTitle}>{s.rewardAmount} U</span>
									</div>
								))}
							</div>
						)}
					</section>
				</>
			)}

			{confirmItem && (
				<div className={styles.modalBackdrop} onClick={() => busyItemId === null && setConfirmItem(null)}>
					<div className={styles.modalCard} onClick={(e) => e.stopPropagation()}>
						<h3 className={styles.cardTitle}>Confirm Purchase</h3>
						<DecorationPreview item={confirmItem} displayName={displayName} avatarUrl={avatarUrl} />
						<p className={styles.cardDesc}>
							Purchase <strong>{confirmItem.name}</strong> for <strong>{confirmItem.price_uranium} Uranium</strong>?
							Your new balance will be <strong>{(wallet?.balance ?? 0) - confirmItem.price_uranium} Uranium</strong>.
							Cosmetics are permanently owned.
						</p>
						<div className={styles.modalActions}>
							<Button variant="secondary" disabled={busyItemId !== null} onClick={() => setConfirmItem(null)}>
								Cancel
							</Button>
							<Button
								variant="primary"
								disabled={busyItemId !== null}
								onClick={() => void handlePurchase(confirmItem)}
							>
								{busyItemId ? 'Purchasing…' : `Buy for ${confirmItem.price_uranium} U`}
							</Button>
						</div>
					</div>
				</div>
			)}
		</div>
	);
});

export default RewardsShopTab;
