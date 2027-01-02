// SPDX-License-Identifier: AGPL-3.0-or-later

import Authentication from '@app/features/auth/state/Authentication';
import {
	detectSyncPlatform,
	getClientRewardedAdAdapter,
	getSyncPlatformLabel,
} from '@app/features/rewards/adapters/RewardedAdAdapters';
import {
	getDecorationFrameBaseClass,
	resolveDecorationClass,
} from '@app/features/rewards/utils/resolveDecorationClass';
import {
	type AdSessionHistoryItem,
	equipShopDecoration,
	fetchAdHistory,
	fetchShopCatalog,
	fetchTransactions,
	fetchWalletSnapshot,
	invalidateEquippedCache,
	purchaseShopDecoration,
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

type SubTab = 'wallet' | 'shop' | 'history';
type CategoryFilter =
	| 'all'
	| 'owned'
	| 'profile_frame'
	| 'animated_frame'
	| 'profile_effect'
	| 'name_decoration'
	| 'exclusive';

type DemoThemeId = 'dark' | 'light' | 'glass_dark' | 'glass_light' | 'punk';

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
	{id: 'profile_frame', label: 'Profile Frames'},
	{id: 'animated_frame', label: 'Animated Frames'},
	{id: 'profile_effect', label: 'Profile Effects'},
	{id: 'name_decoration', label: 'Name Decorations'},
	{id: 'exclusive', label: 'Exclusive'},
];

function formatDate(iso: string): string {
	const d = new Date(iso);
	if (Number.isNaN(d.getTime())) return '—';
	return d.toLocaleString();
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
	previewFrame,
	previewEffect,
	previewName,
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
	previewFrame: ShopDecorationItem | null;
	previewEffect: ShopDecorationItem | null;
	previewName: ShopDecorationItem | null;
	demoTheme: DemoThemeId;
	onThemeChange: (t: DemoThemeId) => void;
	onShuffle: () => void;
	onReset: () => void;
	onClearSlot: (slot: 'frame' | 'effect' | 'name') => void;
}) {
	const themeObj = DEMO_THEMES.find((t) => t.id === demoTheme) ?? DEMO_THEMES[0];
	const initial = (displayName.trim().slice(0, 1) || 'S').toUpperCase();
	const frameClass = previewFrame ? resolveDecorationClass(previewFrame.css_key) : '';
	const effectClass = previewEffect ? resolveDecorationClass(previewEffect.css_key) : '';
	const nameClass = previewName ? resolveDecorationClass(previewName.css_key) : '';
	const avatarNode = avatarUrl ? (
		<img src={avatarUrl} alt="" className={styles.demoAvatarImg} />
	) : (
		<div className={styles.demoAvatarImg}>{initial}</div>
	);

	return (
		<section className={styles.demoSection} data-flx="rewards.demo-profile-showcase">
			<div className={styles.demoHeader}>
				<div className={styles.demoTitleWrap}>
					<div className={styles.demoTitleRow}>
						<span className={styles.liveDot} data-sync-deco="true" aria-hidden="true" />
						<h3 className={styles.cardTitle}>Live Demo Profile Preview</h3>
					</div>
					<p className={styles.cardDesc}>
						Test animated frames, banner effects, and name styles across every SYNC theme before you buy.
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
					<div className={styles.demoCard}>
						<div className={styles.demoBanner}>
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
								Previewing live SYNC cosmetics — animated rings, flowing banners, and shimmering nameplates at 60fps.
							</p>
							<div className={styles.demoMetaRow}>
								<span className={styles.demoRoleChip}>Live Preview</span>
								<span className={styles.demoRoleChip}>Uranium Cosmetics</span>
								<span className={styles.demoRoleChip}>Member since 2027</span>
							</div>
						</div>
					</div>
				</div>

				<div className={styles.demoSlotPanel}>
					<div className={styles.demoSlotCard}>
						<div className={styles.demoSlotMeta}>
							<span className={styles.demoSlotLabel}>Avatar Frame</span>
							<span className={styles.demoSlotName}>{previewFrame?.name ?? 'None selected'}</span>
						</div>
						{previewFrame && (
							<Button size="sm" variant="secondary" onClick={() => onClearSlot('frame')}>
								Clear
							</Button>
						)}
					</div>
					<div className={styles.demoSlotCard}>
						<div className={styles.demoSlotMeta}>
							<span className={styles.demoSlotLabel}>Profile Effect</span>
							<span className={styles.demoSlotName}>{previewEffect?.name ?? 'None selected'}</span>
						</div>
						{previewEffect && (
							<Button size="sm" variant="secondary" onClick={() => onClearSlot('effect')}>
								Clear
							</Button>
						)}
					</div>
					<div className={styles.demoSlotCard}>
						<div className={styles.demoSlotMeta}>
							<span className={styles.demoSlotLabel}>Name Decoration</span>
							<span className={styles.demoSlotName}>{previewName?.name ?? 'None selected'}</span>
						</div>
						{previewName && (
							<Button size="sm" variant="secondary" onClick={() => onClearSlot('name')}>
								Clear
							</Button>
						)}
					</div>
					<p className={styles.demoTip}>
						Hover or click <strong>Try</strong> on any item below to stack it live onto the demo profile. Every decoration stays animated even when OS reduced motion is active.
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

	const [subTab, setSubTab] = useState<SubTab>('shop');
	const [wallet, setWallet] = useState<WalletSnapshot | null>(null);
	const [shopItems, setShopItems] = useState<Array<ShopDecorationItem>>([]);
	const [transactions, setTransactions] = useState<Array<UraniumTransaction>>([]);
	const [adHistory, setAdHistory] = useState<Array<AdSessionHistoryItem>>([]);
	const [catFilter, setCatFilter] = useState<CategoryFilter>('all');
	const [txFilter, setTxFilter] = useState<string>('all');
	const [loading, setLoading] = useState(true);
	const [busyAd, setBusyAd] = useState(false);
	const [busyItemId, setBusyItemId] = useState<string | null>(null);
	const [confirmItem, setConfirmItem] = useState<ShopDecorationItem | null>(null);
	const [notice, setNotice] = useState<{kind: 'info' | 'success' | 'error'; text: string} | null>(null);

	// Interactive Demo Profile Preview state
	const [demoTheme, setDemoTheme] = useState<DemoThemeId>('dark');
	const [pinnedPreview, setPinnedPreview] = useState<{
		frame: string | null;
		effect: string | null;
		name: string | null;
	}>({frame: null, effect: null, name: null});
	const [hoveredItem, setHoveredItem] = useState<ShopDecorationItem | null>(null);
	const [demoSeeded, setDemoSeeded] = useState(false);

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
		if (sRes.ok) setShopItems(sRes.data.items);
		if (tRes.ok) setTransactions(tRes.data.transactions);
		if (aRes.ok) setAdHistory(aRes.data.sessions);
		setLoading(false);
	}, [platform, txFilter]);

	useEffect(() => {
		if (!userId) return;
		void loadAll();
	}, [userId, loadAll]);

	// Pre-populate the Demo Profile Preview with a vibrant animated trio on first load
	useEffect(() => {
		if (demoSeeded || shopItems.length === 0) return;
		const equippedFrame = shopItems.find((i) => i.slot === 'frame' && i.equipped)?.id ?? null;
		const equippedEffect = shopItems.find((i) => i.slot === 'effect' && i.equipped)?.id ?? null;
		const equippedName = shopItems.find((i) => i.slot === 'name' && i.equipped)?.id ?? null;
		const fallbackFrame =
			equippedFrame ??
			shopItems.find((i) => i.id === 'excl_uranium_halo')?.id ??
			shopItems.find((i) => i.slot === 'frame')?.id ??
			null;
		const fallbackEffect =
			equippedEffect ??
			shopItems.find((i) => i.id === 'fx_aurora_drift')?.id ??
			shopItems.find((i) => i.slot === 'effect')?.id ??
			null;
		const fallbackName =
			equippedName ??
			shopItems.find((i) => i.id === 'name_solar_flare')?.id ??
			shopItems.find((i) => i.slot === 'name')?.id ??
			null;
		setPinnedPreview({frame: fallbackFrame, effect: fallbackEffect, name: fallbackName});
		setDemoSeeded(true);
	}, [shopItems, demoSeeded]);

	const itemById = useMemo(() => new Map(shopItems.map((i) => [i.id, i])), [shopItems]);

	const activePreviewFrame =
		hoveredItem?.slot === 'frame'
			? hoveredItem
			: pinnedPreview.frame
				? (itemById.get(pinnedPreview.frame) ?? null)
				: null;
	const activePreviewEffect =
		hoveredItem?.slot === 'effect'
			? hoveredItem
			: pinnedPreview.effect
				? (itemById.get(pinnedPreview.effect) ?? null)
				: null;
	const activePreviewName =
		hoveredItem?.slot === 'name'
			? hoveredItem
			: pinnedPreview.name
				? (itemById.get(pinnedPreview.name) ?? null)
				: null;

	const handleTryItem = (item: ShopDecorationItem) => {
		setPinnedPreview((prev) => ({
			...prev,
			[item.slot]: prev[item.slot] === item.id ? null : item.id,
		}));
	};

	const handleShuffleLook = () => {
		const frames = shopItems.filter((i) => i.slot === 'frame');
		const effects = shopItems.filter((i) => i.slot === 'effect');
		const names = shopItems.filter((i) => i.slot === 'name');
		const pick = (arr: Array<ShopDecorationItem>, current: string | null) => {
			if (arr.length === 0) return null;
			const others = arr.filter((i) => i.id !== current);
			const pool = others.length > 0 ? others : arr;
			return pool[Math.floor(Math.random() * pool.length)].id;
		};
		setPinnedPreview((prev) => ({
			frame: pick(frames, prev.frame),
			effect: pick(effects, prev.effect),
			name: pick(names, prev.name),
		}));
	};

	const handleResetPreview = () => {
		setPinnedPreview({
			frame: shopItems.find((i) => i.slot === 'frame' && i.equipped)?.id ?? null,
			effect: shopItems.find((i) => i.slot === 'effect' && i.equipped)?.id ?? null,
			name: shopItems.find((i) => i.slot === 'name' && i.equipped)?.id ?? null,
		});
	};

	const handleWatchAd = async () => {
		setBusyAd(true);
		setNotice(null);
		try {
			const adapter = getClientRewardedAdAdapter(platform);
			if (!wallet?.ad_availability.available) {
				setNotice({
					kind: 'info',
					text:
						wallet?.ad_availability.message ||
						'No advertisements are available right now. Please try again later.',
				});
				return;
			}
			if (!adapter.isSupported()) {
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
			setNotice({
				kind: 'success',
				text: `Purchased ${item.name}! New Uranium balance: ${res.data.balance}.`,
			});
			await loadAll();
		} finally {
			setBusyItemId(null);
		}
	};

	const handleEquip = async (item: ShopDecorationItem) => {
		setBusyItemId(item.id);
		setNotice(null);
		try {
			const nextId = item.equipped ? null : item.id;
			const res = await equipShopDecoration(item.slot, nextId);
			if (!res.ok) {
				setNotice({kind: 'error', text: res.message});
				return;
			}
			if (userId) invalidateEquippedCache(userId);
			setNotice({
				kind: 'success',
				text: nextId ? `Equipped ${item.name} on your profile!` : `Unequipped ${item.name}.`,
			});
			await loadAll();
		} finally {
			setBusyItemId(null);
		}
	};

	const filteredShop = useMemo(() => {
		if (catFilter === 'all') return shopItems;
		if (catFilter === 'owned') return shopItems.filter((i) => i.owned);
		return shopItems.filter((i) => i.category === catFilter);
	}, [shopItems, catFilter]);

	const adAvail = wallet?.ad_availability;
	const clientSdkReady = getClientRewardedAdAdapter(platform).isSupported();
	const canWatchAd = Boolean(adAvail?.available && clientSdkReady && !busyAd);

	return (
		<div className={styles.root} data-flx="user.rewards-shop-tab">
			<div className={styles.headerRow}>
				<div>
					<h2 className={styles.title}>SYNC Rewards &amp; Decoration Shop</h2>
					<p className={styles.subtitle}>
						Manage your Uranium wallet, watch optional rewarded ads when available, and preview animated profile decorations across every theme.
					</p>
				</div>
				<span className={styles.platformPill}>{getSyncPlatformLabel(platform)}</span>
			</div>

			<div className={styles.subTabs} role="tablist" aria-label="Rewards sections">
				<button
					type="button"
					role="tab"
					aria-selected={subTab === 'shop'}
					className={clsx(styles.subTab, subTab === 'shop' && styles.subTabActive)}
					onClick={() => setSubTab('shop')}
				>
					Decoration Shop ({shopItems.length})
				</button>
				<button
					type="button"
					role="tab"
					aria-selected={subTab === 'wallet'}
					className={clsx(styles.subTab, subTab === 'wallet' && styles.subTabActive)}
					onClick={() => setSubTab('wallet')}
				>
					Rewards &amp; Wallet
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

			{loading && !wallet ? (
				<div className={styles.card}>
					<p className={styles.cardDesc}>Loading your Uranium wallet &amp; decoration previews…</p>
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
							<Button
								variant="primary"
								disabled={!canWatchAd}
								onClick={() => void handleWatchAd()}
							>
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
						<div className={styles.adRow}>
							<div>
								<h3 className={styles.cardTitle}>Decoration Shop</h3>
								<p className={styles.cardDesc}>
									Spend Uranium on animated profile frames, orbiting rings, banner effects, and flowing name styles. You own {wallet?.owned_count ?? 0} items.
								</p>
							</div>
							<Button variant="secondary" onClick={() => setSubTab('shop')}>
								Open Shop &amp; Demo
							</Button>
						</div>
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
			) : subTab === 'shop' ? (
				<>
					<DemoProfileShowcase
						shopItems={shopItems}
						displayName={displayName}
						handle={handle}
						avatarUrl={avatarUrl}
						previewFrame={activePreviewFrame}
						previewEffect={activePreviewEffect}
						previewName={activePreviewName}
						demoTheme={demoTheme}
						onThemeChange={setDemoTheme}
						onShuffle={handleShuffleLook}
						onReset={handleResetPreview}
						onClearSlot={(slot) => setPinnedPreview((prev) => ({...prev, [slot]: null}))}
					/>

					<div className={styles.adRow}>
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
						<span className={styles.platformPill}>Balance: {(wallet?.balance ?? 0).toLocaleString()} U</span>
					</div>

					{filteredShop.length === 0 ? (
						<div className={styles.card}>
							<p className={styles.cardDesc}>No decorations match this filter yet.</p>
						</div>
					) : (
						<div className={styles.shopGrid}>
							{filteredShop.map((item) => {
								const busy = busyItemId === item.id;
								const canAfford = (wallet?.balance ?? 0) >= item.price_uranium;
								const unavailable = !item.available || item.locked;
								const isPinned = pinnedPreview[item.slot] === item.id;
								return (
									<article
										key={item.id}
										className={clsx(
											styles.shopCard,
											item.owned && styles.shopCardOwned,
											isPinned && styles.shopCardPreviewing,
										)}
										onMouseEnter={() => setHoveredItem(item)}
										onMouseLeave={() => setHoveredItem((cur) => (cur?.id === item.id ? null : cur))}
									>
										<DecorationPreview item={item} displayName={displayName} avatarUrl={avatarUrl} />
										<div className={styles.shopMeta}>
											<div className={styles.badgeRow}>
												<span className={styles.rarityPill}>{item.rarity}</span>
												<span className={styles.rarityPill}>{item.slot}</span>
											</div>
											<div className={styles.shopName}>{item.name}</div>
											<div className={styles.shopDesc}>{item.description}</div>
										</div>
										<div className={styles.shopFooter}>
											<span className={styles.priceTag}>
												{item.owned ? (item.equipped ? 'Equipped' : 'Owned') : `${item.price_uranium} U`}
											</span>
											<div className={styles.shopFooterBtns}>
												<Button
													size="sm"
													variant="secondary"
													onClick={() => handleTryItem(item)}
												>
													{isPinned ? 'Pinned' : 'Try'}
												</Button>
												{item.owned ? (
													<Button
														size="sm"
														variant={item.equipped ? 'secondary' : 'primary'}
														disabled={busy}
														onClick={() => void handleEquip(item)}
													>
														{busy ? 'Saving…' : item.equipped ? 'Unequip' : 'Equip'}
													</Button>
												) : unavailable ? (
													<Button size="sm" variant="secondary" disabled>
														{item.locked ? 'Locked' : 'Unavailable'}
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
