// SPDX-License-Identifier: AGPL-3.0-or-later

import {UraniumIcon} from '@app/features/uranium/components/UraniumIcon';
import styles from '@app/features/uranium/components/UraniumPage.module.css';
import UraniumStore, {
	type UraniumDecorationItem,
	type UraniumPack,
} from '@app/features/uranium/state/UraniumStore';
import {observer} from 'mobx-react-lite';
import type React from 'react';
import {useEffect, useMemo, useState} from 'react';

const CATEGORY_LABELS: Record<string, string> = {
	all: 'All',
	animated_frame: 'Animated Frames',
	profile_border: 'Profile Borders',
	avatar_effect: 'Avatar Effects',
	name_effect: 'Name Effects',
	profile_badge: 'Profile Badges',
	identity_decoration: 'Identity Decorations',
	seasonal: 'Seasonal',
	limited_edition: 'Limited Edition',
};

function formatCategory(cat: string): string {
	return CATEGORY_LABELS[cat] ?? cat.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}

function getAnimClass(type: UraniumDecorationItem['animationType']): string {
	switch (type) {
		case 'glow':
			return styles.decoAnimGlow;
		case 'pulse':
			return styles.decoAnimPulse;
		case 'rainbow':
			return styles.decoAnimRainbow;
		case 'glitch':
			return styles.decoAnimGlitch;
		default:
			return '';
	}
}

export const UraniumPage: React.FC = observer(() => {
	const [selectedCategory, setSelectedCategory] = useState<string>('all');
	const [previewPack, setPreviewPack] = useState<UraniumPack | null>(null);
	const [statusMsg, setStatusMsg] = useState<{kind: 'ok' | 'err'; text: string} | null>(null);
	const [busyPackId, setBusyPackId] = useState<string | null>(null);

	// Earn Uranium state
	const [activeAdSession, setActiveAdSession] = useState<{
		session_id: string;
		provider: string;
		mode: 'live_webhook' | 'development';
		reward_amount: number;
		expires_at: string;
	} | null>(null);
	const [adBusy, setAdBusy] = useState(false);

	// Admin form state
	const [cfgReward, setCfgReward] = useState(25);
	const [cfgDaily, setCfgDaily] = useState(250);
	const [cfgHourly, setCfgHourly] = useState(4);
	const [cfgCooldown, setCfgCooldown] = useState(30);
	const [newPackName, setNewPackName] = useState('');
	const [newPackDesc, setNewPackDesc] = useState('');
	const [newPackCover, setNewPackCover] = useState('');
	const [newPackCat, setNewPackCat] = useState('animated_frame');
	const [newPackRarity, setNewPackRarity] = useState('rare');
	const [newPackPrice, setNewPackPrice] = useState(100);
	const [newPackAvail, setNewPackAvail] = useState('available');
	const [newPackRelease, setNewPackRelease] = useState('');
	const [newPackPublished, setNewPackPublished] = useState(false);
	const [newDecoPackId, setNewDecoPackId] = useState('');
	const [newDecoName, setNewDecoName] = useState('');
	const [newDecoCat, setNewDecoCat] = useState('animated_frame');
	const [newDecoUrl, setNewDecoUrl] = useState('');
	const [newDecoAnim, setNewDecoAnim] = useState('glow');
	const [adjUserId, setAdjUserId] = useState('');
	const [adjAmount, setAdjAmount] = useState(50);
	const [adjReason, setAdjReason] = useState('');

	useEffect(() => {
		void UraniumStore.refreshAll();
	}, []);

	useEffect(() => {
		if (UraniumStore.activeTab === 'admin' && UraniumStore.isAdmin) {
			void UraniumStore.fetchAdminOverview();
		}
	}, [UraniumStore.activeTab, UraniumStore.isAdmin]);

	useEffect(() => {
		if (UraniumStore.adminOverview) {
			const c = UraniumStore.adminOverview.config;
			setCfgReward(c.adRewardAmount);
			setCfgDaily(c.dailyEarnLimit);
			setCfgHourly(c.hourlyAdLimit);
			setCfgCooldown(c.adCooldownSeconds);
		}
	}, [UraniumStore.adminOverview]);

	const filteredPacks = useMemo(() => {
		if (selectedCategory === 'all') return UraniumStore.packs;
		return UraniumStore.packs.filter(
			(pack) =>
				pack.category === selectedCategory ||
				pack.decorations.some((d) => d.category === selectedCategory),
		);
	}, [selectedCategory, UraniumStore.packs]);

	const handlePurchase = async (pack: UraniumPack) => {
		if (busyPackId) return;
		setBusyPackId(pack.id);
		setStatusMsg(null);
		const res = await UraniumStore.purchasePack(pack.id);
		setStatusMsg({kind: res.ok ? 'ok' : 'err', text: res.message});
		setBusyPackId(null);
		if (res.ok) setPreviewPack(null);
	};

	const handleEquip = async (category: string, decoId: string | null) => {
		setStatusMsg(null);
		const res = await UraniumStore.equipDecoration(category, decoId);
		setStatusMsg({kind: res.ok ? 'ok' : 'err', text: res.message});
	};

	const handleStartAd = async () => {
		setAdBusy(true);
		setStatusMsg(null);
		const res = await UraniumStore.startAdSession();
		if (res.ok && res.session) {
			setActiveAdSession(res.session);
		} else {
			setStatusMsg({kind: 'err', text: res.message ?? 'Could not start rewarded ad session.'});
		}
		setAdBusy(false);
	};

	const handleCancelAd = async () => {
		if (!activeAdSession) return;
		await UraniumStore.cancelAdSession(activeAdSession.session_id);
		setActiveAdSession(null);
		setStatusMsg({kind: 'ok', text: 'Rewarded ad declined. No Uranium was awarded.'});
	};

	const handleDevCompleteAd = async () => {
		if (!activeAdSession) return;
		setAdBusy(true);
		const res = await UraniumStore.devCompleteAdSession(activeAdSession.session_id);
		setStatusMsg({kind: res.ok ? 'ok' : 'err', text: res.message});
		setActiveAdSession(null);
		setAdBusy(false);
	};

	return (
		<div className={styles.page}>
			<header className={styles.hero}>
				<div className={styles.heroLeft}>
					<UraniumIcon size={44} />
					<div>
						<h1 className={styles.heroTitle}>Uranium &amp; Profile Decorations</h1>
						<p className={styles.heroSubtitle}>
							Non-transferable, in-app SYNC currency for exclusive cosmetic packs.
						</p>
					</div>
				</div>
				<div className={styles.balancePill}>
					<UraniumIcon size={26} />
					<div>
						<div className={styles.balanceNum}>{UraniumStore.wallet.balance.toLocaleString()} U</div>
						<div className={styles.balanceCaption}>Your Balance</div>
					</div>
				</div>
			</header>

			<nav className={styles.tabs} aria-label="Uranium sections">
				{(
					[
						['marketplace', 'Marketplace'],
						['earn', 'Earn Uranium'],
						['inventory', 'Inventory'],
						['wallet', 'Wallet & Privacy'],
						...(UraniumStore.isAdmin ? [['admin', 'Admin']] : []),
					] as Array<[typeof UraniumStore.activeTab, string]>
				).map(([id, label]) => (
					<button
						key={id}
						type="button"
						className={UraniumStore.activeTab === id ? styles.tabBtnActive : styles.tabBtn}
						onClick={() => {
							setStatusMsg(null);
							UraniumStore.setActiveTab(id);
						}}
					>
						{label}
					</button>
				))}
			</nav>

			{statusMsg && (
				<div className={statusMsg.kind === 'ok' ? styles.noticeOk : styles.noticeError}>{statusMsg.text}</div>
			)}
			{UraniumStore.error && <div className={styles.noticeError}>{UraniumStore.error}</div>}

			{UraniumStore.activeTab === 'marketplace' && (
				<>
					<div className={styles.filterRow}>
						{['all', ...UraniumStore.categories].map((cat) => (
							<button
								key={cat}
								type="button"
								className={selectedCategory === cat ? styles.chipActive : styles.chip}
								onClick={() => setSelectedCategory(cat)}
							>
								{formatCategory(cat)}
							</button>
						))}
					</div>

					{filteredPacks.length === 0 ? (
						<div className={styles.emptyState}>
							No decoration packs are published in this category yet. Administrators can create and publish
							exclusive packs with real artwork from the <strong>Admin</strong> tab.
						</div>
					) : (
						<div className={styles.grid}>
							{filteredPacks.map((pack) => (
								<div key={pack.id} className={styles.packCard}>
									<div className={styles.packCover}>
										{pack.coverAssetUrl ? (
											<img src={pack.coverAssetUrl} alt={pack.name} className={styles.packCoverImg} />
										) : (
											<span>No artwork uploaded</span>
										)}
									</div>
									<div className={styles.packBody}>
										<div className={styles.packHeader}>
											<h3 className={styles.packName}>{pack.name}</h3>
											<span className={styles.rarityTag}>{pack.rarity}</span>
										</div>
										<p className={styles.desc}>{pack.description || 'Exclusive SYNC decoration pack.'}</p>
										<div className={styles.packMeta}>
											{formatCategory(pack.category)} &bull; {pack.decorations.length} item
											{pack.decorations.length === 1 ? '' : 's'}
											{pack.releaseInfo ? ` • ${pack.releaseInfo}` : ''}
										</div>
										<div className={styles.packFooter}>
											<span className={styles.priceTag}>
												<UraniumIcon size={16} />
												{pack.priceUranium.toLocaleString()} U
											</span>
											<div className={styles.rowFlex}>
												<button
													type="button"
													className={styles.btnSecondary}
													onClick={() => setPreviewPack(pack)}
												>
													Preview
												</button>
												{pack.owned ? (
													<button
														type="button"
														className={styles.btnSecondary}
														disabled
													>
														Owned
													</button>
												) : (
													<button
														type="button"
														className={styles.btnPrimary}
														disabled={busyPackId === pack.id || pack.availability !== 'available' && pack.availability !== 'limited'}
														onClick={() => void handlePurchase(pack)}
													>
														{busyPackId === pack.id ? 'Unlocking…' : 'Unlock'}
													</button>
												)}
											</div>
										</div>
									</div>
								</div>
							))}
						</div>
					)}
				</>
			)}

			{UraniumStore.activeTab === 'earn' && (
				<section className={styles.panel}>
					<h2 className={styles.packName}>Earn Uranium</h2>
					{UraniumStore.earning && (
						<>
							{!UraniumStore.earning.providerConfigured && (
								<div className={styles.noticeWarn}>
									<strong>Development / Test Mode:</strong> No live rewarded advertising provider is
									configured yet. Configure <code>SYNC_REWARDED_AD_PROVIDER</code> and{' '}
									<code>SYNC_REWARDED_AD_WEBHOOK_SECRET</code> on the backend for real server-verified ad
									callbacks. No fabricated ads are shown.
								</div>
							)}
							<div className={styles.statGrid}>
								<div className={styles.statBox}>
									<div className={styles.statLabel}>Reward per Ad</div>
									<div className={styles.statVal}>+{UraniumStore.earning.reward_amount} U</div>
								</div>
								<div className={styles.statBox}>
									<div className={styles.statLabel}>Daily Remaining</div>
									<div className={styles.statVal}>
										{UraniumStore.earning.daily_remaining} / {UraniumStore.earning.daily_limit} U
									</div>
								</div>
								<div className={styles.statBox}>
									<div className={styles.statLabel}>Hourly Ads Left</div>
									<div className={styles.statVal}>
										{UraniumStore.earning.hourly_remaining} / {UraniumStore.earning.hourly_limit}
									</div>
								</div>
								<div className={styles.statBox}>
									<div className={styles.statLabel}>Cooldown</div>
									<div className={styles.statVal}>
										{UraniumStore.earning.cooldown_remaining_seconds > 0
											? `${UraniumStore.earning.cooldown_remaining_seconds}s`
											: 'Ready'}
									</div>
								</div>
							</div>

							{!activeAdSession ? (
								<div className={styles.rowFlex}>
									<button
										type="button"
										className={styles.btnPrimary}
										disabled={
											adBusy ||
											(!UraniumStore.earning.providerConfigured && !UraniumStore.earning.devAdsEnabled) ||
											UraniumStore.earning.cooldown_remaining_seconds > 0 ||
											UraniumStore.earning.hourly_remaining <= 0 ||
											UraniumStore.earning.daily_remaining < UraniumStore.earning.reward_amount
										}
										onClick={() => void handleStartAd()}
									>
										Watch Ad (+{UraniumStore.earning.reward_amount} U)
									</button>
									<span className={styles.desc}>
										Watching ads is completely optional and never restricts normal SYNC usage.
									</span>
								</div>
							) : (
								<div className={styles.panel}>
									<strong>Rewarded Ad Session Active</strong>
									<p className={styles.desc}>
										Session <code>{activeAdSession.session_id}</code> &bull; Reward:{' '}
										<strong>+{activeAdSession.reward_amount} U</strong> &bull; Mode:{' '}
										<code>{activeAdSession.mode}</code>
									</p>
									{activeAdSession.mode === 'development' ? (
										<div className={styles.rowFlex}>
											<button
												type="button"
												className={styles.btnPrimary}
												disabled={adBusy}
												onClick={() => void handleDevCompleteAd()}
											>
												Simulate Verified Callback (Dev Test Only)
											</button>
											<button
												type="button"
												className={styles.btnSecondary}
												disabled={adBusy}
												onClick={() => void handleCancelAd()}
											>
												Decline / Skip
											</button>
										</div>
									) : (
										<div className={styles.rowFlex}>
											<span className={styles.desc}>
												Waiting for server-verified completion callback from{' '}
												<strong>{activeAdSession.provider}</strong>…
											</span>
											<button type="button" className={styles.btnSecondary} onClick={() => void handleCancelAd()}>
												Cancel / Skip
											</button>
										</div>
									)}
								</div>
							)}
						</>
					)}
				</section>
			)}

			{UraniumStore.activeTab === 'inventory' && (
				<section className={styles.panel}>
					<h2 className={styles.packName}>Owned Decorations</h2>
					{UraniumStore.ownedDecorations.length === 0 ? (
						<div className={styles.emptyState}>
							You don&apos;t own any decorations yet. Unlock a pack in the Marketplace to equip it on your profile.
						</div>
					) : (
						<div className={styles.grid}>
							{UraniumStore.ownedDecorations.map((deco) => {
								const isEquipped = UraniumStore.equippedByCategory[deco.category] === deco.id;
								return (
									<div key={deco.id} className={styles.decoRow}>
										<div className={styles.rowFlex}>
											<div className={`${styles.decoPreviewThumb} ${getAnimClass(deco.animationType)}`}>
												{deco.assetUrl ? (
													<img src={deco.assetUrl} alt={deco.name} className={styles.packCoverImg} />
												) : (
													<UraniumIcon size={20} />
												)}
											</div>
											<div>
												<div className={styles.packName}>{deco.name}</div>
												<div className={styles.packMeta}>
													{formatCategory(deco.category)} &bull; {deco.rarity}
												</div>
											</div>
										</div>
										<button
											type="button"
											className={isEquipped ? styles.btnSecondary : styles.btnPrimary}
											onClick={() => void handleEquip(deco.category, isEquipped ? null : deco.id)}
										>
											{isEquipped ? 'Unequip' : 'Equip'}
										</button>
									</div>
								);
							})}
						</div>
					)}
				</section>
			)}

			{UraniumStore.activeTab === 'wallet' && (
				<>
					<section className={styles.panel}>
						<div className={styles.toggleRow}>
							<div>
								<h2 className={styles.packName}>Show Uranium Balance on My Profile</h2>
								<p className={styles.desc}>
									Default is Disabled. When disabled, other users never receive your Uranium balance from the
									server. You always see your own balance.
								</p>
							</div>
							<button
								type="button"
								className={
									UraniumStore.wallet.show_balance_on_profile ? styles.btnPrimary : styles.btnSecondary
								}
								onClick={() =>
									void UraniumStore.setPrivacy(!UraniumStore.wallet.show_balance_on_profile)
								}
							>
								{UraniumStore.wallet.show_balance_on_profile ? 'Enabled' : 'Disabled'}
							</button>
						</div>
					</section>

					<section className={styles.panel}>
						<h2 className={styles.packName}>Transaction History</h2>
						{UraniumStore.transactions.length === 0 ? (
							<div className={styles.emptyState}>No transactions yet.</div>
						) : (
							<table className={styles.txTable}>
								<thead>
									<tr>
										<th>Date</th>
										<th>Reason</th>
										<th>Type</th>
										<th>Amount</th>
										<th>Balance After</th>
									</tr>
								</thead>
								<tbody>
									{UraniumStore.transactions.map((tx) => (
										<tr key={tx.id}>
											<td>{new Date(tx.createdAt).toLocaleString()}</td>
											<td>{tx.reason}</td>
											<td>{tx.type.replace('_', ' ')}</td>
											<td className={tx.amount >= 0 ? styles.txPos : styles.txNeg}>
												{tx.amount >= 0 ? `+${tx.amount}` : tx.amount} U
											</td>
											<td>{tx.balanceAfter.toLocaleString()} U</td>
										</tr>
									))}
								</tbody>
							</table>
						)}
					</section>
				</>
			)}

			{UraniumStore.activeTab === 'admin' && UraniumStore.isAdmin && UraniumStore.adminOverview && (
				<>
					<section className={styles.panel}>
						<h2 className={styles.packName}>Economy Overview</h2>
						<div className={styles.statGrid}>
							<div className={styles.statBox}>
								<div className={styles.statLabel}>Wallets</div>
								<div className={styles.statVal}>{UraniumStore.adminOverview.stats.wallet_count}</div>
							</div>
							<div className={styles.statBox}>
								<div className={styles.statLabel}>Total Circulation</div>
								<div className={styles.statVal}>
									{UraniumStore.adminOverview.stats.total_uranium_in_circulation.toLocaleString()} U
								</div>
							</div>
							<div className={styles.statBox}>
								<div className={styles.statLabel}>Published Packs</div>
								<div className={styles.statVal}>
									{UraniumStore.adminOverview.stats.published_pack_count} /{' '}
									{UraniumStore.adminOverview.stats.pack_count}
								</div>
							</div>
							<div className={styles.statBox}>
								<div className={styles.statLabel}>Suspicious Flags</div>
								<div className={styles.statVal}>{UraniumStore.adminOverview.stats.open_flag_count}</div>
							</div>
						</div>
					</section>

					<section className={styles.panel}>
						<h2 className={styles.packName}>Rewarded Ad Limits</h2>
						<div className={styles.formGrid}>
							<label className={styles.field}>
								Reward per Ad (U)
								<input
									type="number"
									className={styles.input}
									value={cfgReward}
									onChange={(e) => setCfgReward(Number(e.target.value))}
								/>
							</label>
							<label className={styles.field}>
								Daily Limit (U)
								<input
									type="number"
									className={styles.input}
									value={cfgDaily}
									onChange={(e) => setCfgDaily(Number(e.target.value))}
								/>
							</label>
							<label className={styles.field}>
								Hourly Ad Limit
								<input
									type="number"
									className={styles.input}
									value={cfgHourly}
									onChange={(e) => setCfgHourly(Number(e.target.value))}
								/>
							</label>
							<label className={styles.field}>
								Cooldown (seconds)
								<input
									type="number"
									className={styles.input}
									value={cfgCooldown}
									onChange={(e) => setCfgCooldown(Number(e.target.value))}
								/>
							</label>
						</div>
						<div className={styles.rowFlex}>
							<button
								type="button"
								className={styles.btnPrimary}
								onClick={async () => {
									const r = await UraniumStore.adminUpdateConfig({
										adRewardAmount: cfgReward,
										dailyEarnLimit: cfgDaily,
										hourlyAdLimit: cfgHourly,
										adCooldownSeconds: cfgCooldown,
									});
									setStatusMsg({kind: r.ok ? 'ok' : 'err', text: r.message});
								}}
							>
								Save Earning Config
							</button>
						</div>
					</section>

					<section className={styles.panel}>
						<h2 className={styles.packName}>Create Decoration Pack</h2>
						<div className={styles.formGrid}>
							<label className={styles.field}>
								Pack Name
								<input className={styles.input} value={newPackName} onChange={(e) => setNewPackName(e.target.value)} />
							</label>
							<label className={styles.field}>
								Category
								<input className={styles.input} value={newPackCat} onChange={(e) => setNewPackCat(e.target.value)} />
							</label>
							<label className={styles.field}>
								Rarity
								<select className={styles.select} value={newPackRarity} onChange={(e) => setNewPackRarity(e.target.value)}>
									<option value="common">Common</option>
									<option value="rare">Rare</option>
									<option value="epic">Epic</option>
									<option value="legendary">Legendary</option>
									<option value="mythic">Mythic</option>
									<option value="limited">Limited</option>
								</select>
							</label>
							<label className={styles.field}>
								Price (U)
								<input
									type="number"
									className={styles.input}
									value={newPackPrice}
									onChange={(e) => setNewPackPrice(Number(e.target.value))}
								/>
							</label>
							<label className={styles.field}>
								Cover Artwork URL
								<input
									className={styles.input}
									placeholder="https://..."
									value={newPackCover}
									onChange={(e) => setNewPackCover(e.target.value)}
								/>
							</label>
							<label className={styles.field}>
								Availability
								<select className={styles.select} value={newPackAvail} onChange={(e) => setNewPackAvail(e.target.value)}>
									<option value="available">Available</option>
									<option value="limited">Limited</option>
									<option value="sold_out">Sold Out</option>
									<option value="archived">Archived</option>
								</select>
							</label>
							<label className={styles.field}>
								Description
								<input className={styles.input} value={newPackDesc} onChange={(e) => setNewPackDesc(e.target.value)} />
							</label>
							<label className={styles.field}>
								Release Info
								<input className={styles.input} value={newPackRelease} onChange={(e) => setNewPackRelease(e.target.value)} />
							</label>
						</div>
						<div className={styles.rowFlex}>
							<label className={styles.rowFlex}>
								<input
									type="checkbox"
									checked={newPackPublished}
									onChange={(e) => setNewPackPublished(e.target.checked)}
								/>
								<span>Publish immediately</span>
							</label>
							<button
								type="button"
								className={styles.btnPrimary}
								onClick={async () => {
									const r = await UraniumStore.adminCreatePack({
										name: newPackName,
										description: newPackDesc,
										coverAssetUrl: newPackCover,
										category: newPackCat,
										rarity: newPackRarity,
										priceUranium: newPackPrice,
										availability: newPackAvail,
										published: newPackPublished,
										releaseInfo: newPackRelease,
									});
									setStatusMsg({kind: r.ok ? 'ok' : 'err', text: r.message});
									if (r.ok) {
										setNewPackName('');
										setNewPackDesc('');
										setNewPackCover('');
									}
								}}
							>
								Create Pack
							</button>
						</div>
					</section>

					<section className={styles.panel}>
						<h2 className={styles.packName}>Add Decoration to Pack</h2>
						<div className={styles.formGrid}>
							<label className={styles.field}>
								Target Pack
								<select className={styles.select} value={newDecoPackId} onChange={(e) => setNewDecoPackId(e.target.value)}>
									<option value="">Select pack…</option>
									{UraniumStore.adminOverview.packs.map((p) => (
										<option key={p.id} value={p.id}>
											{p.name}
										</option>
									))}
								</select>
							</label>
							<label className={styles.field}>
								Decoration Name
								<input className={styles.input} value={newDecoName} onChange={(e) => setNewDecoName(e.target.value)} />
							</label>
							<label className={styles.field}>
								Category
								<input className={styles.input} value={newDecoCat} onChange={(e) => setNewDecoCat(e.target.value)} />
							</label>
							<label className={styles.field}>
								Asset URL
								<input
									className={styles.input}
									placeholder="https://..."
									value={newDecoUrl}
									onChange={(e) => setNewDecoUrl(e.target.value)}
								/>
							</label>
							<label className={styles.field}>
								Animation Effect
								<select className={styles.select} value={newDecoAnim} onChange={(e) => setNewDecoAnim(e.target.value)}>
									<option value="none">None</option>
									<option value="pulse">Pulse</option>
									<option value="glow">Glow</option>
									<option value="shimmer">Shimmer</option>
									<option value="glitch">Glitch</option>
									<option value="rainbow">Rainbow</option>
									<option value="float">Float</option>
								</select>
							</label>
						</div>
						<div className={styles.rowFlex}>
							<button
								type="button"
								className={styles.btnPrimary}
								onClick={async () => {
									const r = await UraniumStore.adminCreateDecoration({
										pack_id: newDecoPackId,
										name: newDecoName,
										description: '',
										category: newDecoCat,
										rarity: 'rare',
										asset_url: newDecoUrl,
										animation_type: newDecoAnim,
									});
									setStatusMsg({kind: r.ok ? 'ok' : 'err', text: r.message});
									if (r.ok) {
										setNewDecoName('');
										setNewDecoUrl('');
									}
								}}
							>
								Add Decoration
							</button>
						</div>
					</section>

					<section className={styles.panel}>
						<h2 className={styles.packName}>Manage Packs ({UraniumStore.adminOverview.packs.length})</h2>
						{UraniumStore.adminOverview.packs.map((pack) => (
							<div key={pack.id} className={styles.decoRow}>
								<div>
									<div className={styles.packName}>
										{pack.name} — {pack.priceUranium} U ({pack.published ? 'Published' : 'Draft'})
									</div>
									<div className={styles.packMeta}>
										{pack.id} &bull; {pack.decorations.length} items &bull; {pack.availability}
									</div>
								</div>
								<div className={styles.rowFlex}>
									<button
										type="button"
										className={styles.btnSecondary}
										onClick={async () => {
											const r = await UraniumStore.adminUpdatePack(pack.id, {published: !pack.published});
											setStatusMsg({kind: r.ok ? 'ok' : 'err', text: r.message});
										}}
									>
										{pack.published ? 'Unpublish' : 'Publish'}
									</button>
								</div>
							</div>
						))}
					</section>

					<section className={styles.panel}>
						<h2 className={styles.packName}>Audited Balance Adjustment</h2>
						<div className={styles.formGrid}>
							<label className={styles.field}>
								User ID
								<input className={styles.input} value={adjUserId} onChange={(e) => setAdjUserId(e.target.value)} />
							</label>
							<label className={styles.field}>
								Amount (+/- U)
								<input
									type="number"
									className={styles.input}
									value={adjAmount}
									onChange={(e) => setAdjAmount(Number(e.target.value))}
								/>
							</label>
							<label className={styles.field}>
								Audit Reason
								<input className={styles.input} value={adjReason} onChange={(e) => setAdjReason(e.target.value)} />
							</label>
						</div>
						<div className={styles.rowFlex}>
							<button
								type="button"
								className={styles.btnPrimary}
								onClick={async () => {
									const r = await UraniumStore.adminAdjustBalance(adjUserId, adjAmount, adjReason);
									setStatusMsg({kind: r.ok ? 'ok' : 'err', text: r.message});
								}}
							>
								Apply Adjustment
							</button>
						</div>
					</section>

					{UraniumStore.adminOverview.suspicious_flags.length > 0 && (
						<section className={styles.panel}>
							<h2 className={styles.packName}>Suspicious Earning Activity</h2>
							<table className={styles.txTable}>
								<thead>
									<tr>
										<th>Time</th>
										<th>User</th>
										<th>Severity</th>
										<th>Reason</th>
										<th>Details</th>
									</tr>
								</thead>
								<tbody>
									{UraniumStore.adminOverview.suspicious_flags.map((f) => (
										<tr key={f.id}>
											<td>{new Date(f.createdAt).toLocaleString()}</td>
											<td>{f.userId}</td>
											<td>{f.severity}</td>
											<td>{f.reason}</td>
											<td>{f.details ?? '—'}</td>
										</tr>
									))}
								</tbody>
							</table>
						</section>
					)}
				</>
			)}

			{previewPack && (
				<div className={styles.previewBackdrop} onClick={() => setPreviewPack(null)}>
					<div className={styles.previewModal} onClick={(e) => e.stopPropagation()}>
						<div className={styles.packHeader}>
							<h2 className={styles.packName}>{previewPack.name}</h2>
							<span className={styles.rarityTag}>{previewPack.rarity}</span>
						</div>
						<p className={styles.desc}>{previewPack.description}</p>
						{previewPack.decorations.length === 0 ? (
							<div className={styles.emptyState}>No individual decoration assets attached yet.</div>
						) : (
							previewPack.decorations.map((d) => (
								<div key={d.id} className={styles.decoRow}>
									<div className={styles.rowFlex}>
										<div className={`${styles.decoPreviewThumb} ${getAnimClass(d.animationType)}`}>
											{d.assetUrl ? (
												<img src={d.assetUrl} alt={d.name} className={styles.packCoverImg} />
											) : (
												<UraniumIcon size={20} />
											)}
										</div>
										<div>
											<div className={styles.packName}>{d.name}</div>
											<div className={styles.packMeta}>{formatCategory(d.category)}</div>
										</div>
									</div>
								</div>
							))
						)}
						<div className={styles.packFooter}>
							<span className={styles.priceTag}>
								<UraniumIcon size={16} />
								{previewPack.priceUranium.toLocaleString()} U
							</span>
							<div className={styles.rowFlex}>
								<button type="button" className={styles.btnSecondary} onClick={() => setPreviewPack(null)}>
									Close
								</button>
								{!previewPack.owned && (
									<button
										type="button"
										className={styles.btnPrimary}
										disabled={busyPackId === previewPack.id}
										onClick={() => void handlePurchase(previewPack)}
									>
										{busyPackId === previewPack.id ? 'Unlocking…' : 'Unlock Pack'}
									</button>
								)}
							</div>
						</div>
					</div>
				</div>
			)}
		</div>
	);
});
