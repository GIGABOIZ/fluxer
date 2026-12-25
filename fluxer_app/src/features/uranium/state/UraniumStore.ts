// SPDX-License-Identifier: AGPL-3.0-or-later

import {ResettableStates} from '@app/features/app/state/ResettableStates';
import {http} from '@app/features/platform/transport/RestTransport';
import {makeAutoObservable, runInAction} from 'mobx';

export interface UraniumTransaction {
	id: string;
	userId: string;
	type: 'ad_reward' | 'purchase' | 'admin_adjust';
	amount: number;
	balanceAfter: number;
	reason: string;
	refId: string | null;
	createdAt: string;
}

export interface UraniumWalletSummary {
	balance: number;
	total_earned: number;
	total_spent: number;
	show_balance_on_profile: boolean;
	updated_at: string;
}

export interface UraniumEarningStatus {
	ads_enabled?: boolean;
	reward_amount: number;
	daily_limit: number;
	daily_earned: number;
	daily_remaining: number;
	hourly_limit: number;
	hourly_count: number;
	hourly_remaining: number;
	cooldown_seconds: number;
	cooldown_remaining_seconds: number;
	provider: string;
	providerConfigured: boolean;
	mode: 'live_webhook' | 'development';
	devAdsEnabled: boolean;
}

export interface UraniumDecorationItem {
	id: string;
	packId: string;
	name: string;
	description: string;
	category: string;
	rarity: string;
	assetUrl: string | null;
	previewUrl: string | null;
	animationType: 'none' | 'pulse' | 'glow' | 'shimmer' | 'glitch' | 'rainbow' | 'float';
	cssEffect: string | null;
	owned?: boolean;
	equipped?: boolean;
}

export interface UraniumPack {
	id: string;
	slug: string;
	name: string;
	description: string;
	coverAssetUrl: string | null;
	category: string;
	rarity: string;
	priceUranium: number;
	availability: 'available' | 'limited' | 'sold_out' | 'archived';
	published: boolean;
	releaseInfo: string | null;
	decorationIds: Array<string>;
	decorations: Array<UraniumDecorationItem>;
	owned?: boolean;
	updatedAt: string;
}

export interface UraniumProfileData {
	user_id: string;
	show_balance_on_profile: boolean;
	balance?: number;
	equipped: Record<string, UraniumDecorationItem>;
}

export interface UraniumAdminOverview {
	config: {
		adsEnabled?: boolean;
		adRewardAmount: number;
		dailyEarnLimit: number;
		hourlyAdLimit: number;
		adCooldownSeconds: number;
		updatedAt: string | null;
		updatedBy: string | null;
	};
	ad_provider: {
		provider: string;
		providerConfigured: boolean;
		mode: 'live_webhook' | 'development';
		devAdsEnabled: boolean;
	};
	stats: {
		wallet_count: number;
		total_uranium_in_circulation: number;
		pack_count: number;
		published_pack_count: number;
		decoration_count: number;
		transaction_count: number;
		open_flag_count: number;
	};
	packs: Array<UraniumPack>;
	decorations: Array<UraniumDecorationItem>;
	recent_transactions: Array<UraniumTransaction>;
	suspicious_flags: Array<{
		id: string;
		userId: string;
		reason: string;
		severity: 'low' | 'medium' | 'high';
		details: string | null;
		createdAt: string;
		resolved: boolean;
	}>;
}

class UraniumStore {
	wallet: UraniumWalletSummary = {
		balance: 0,
		total_earned: 0,
		total_spent: 0,
		show_balance_on_profile: false,
		updated_at: '',
	};
	earning: UraniumEarningStatus | null = null;
	transactions: Array<UraniumTransaction> = [];
	categories: Array<string> = [];
	packs: Array<UraniumPack> = [];
	ownedPacks: Array<UraniumPack> = [];
	ownedDecorations: Array<UraniumDecorationItem> = [];
	equippedByCategory: Record<string, string> = {};
	profileCache = new Map<string, UraniumProfileData>();
	adminOverview: UraniumAdminOverview | null = null;
	isAdmin = false;
	activeTab: 'marketplace' | 'earn' | 'inventory' | 'wallet' | 'admin' = 'marketplace';
	loading = false;
	loadedWallet = false;
	error: string | null = null;

	constructor() {
		makeAutoObservable(this, {}, {autoBind: true});
		ResettableStates.register(this, () => this.reset());
	}

	reset(): void {
		this.wallet = {
			balance: 0,
			total_earned: 0,
			total_spent: 0,
			show_balance_on_profile: false,
			updated_at: '',
		};
		this.earning = null;
		this.transactions = [];
		this.categories = [];
		this.packs = [];
		this.ownedPacks = [];
		this.ownedDecorations = [];
		this.equippedByCategory = {};
		this.profileCache.clear();
		this.adminOverview = null;
		this.isAdmin = false;
		this.loading = false;
		this.loadedWallet = false;
		this.error = null;
	}

	setActiveTab(tab: UraniumStore['activeTab']): void {
		this.activeTab = tab;
	}

	private extractError(error: unknown): string {
		if (error && typeof error === 'object') {
			const err = error as {body?: {message?: string}; message?: string};
			if (typeof err.body?.message === 'string') return err.body.message;
			if (typeof err.message === 'string') return err.message;
		}
		return 'Request failed';
	}

	async fetchWallet(): Promise<void> {
		try {
			const res = await http.get<{
				wallet: UraniumWalletSummary;
				earning: UraniumEarningStatus;
				transactions: Array<UraniumTransaction>;
				is_admin?: boolean;
			}>('/sync/uranium/wallet');
			runInAction(() => {
				this.wallet = res.body.wallet;
				this.earning = res.body.earning;
				this.transactions = res.body.transactions;
				this.isAdmin = Boolean(res.body.is_admin);
				this.loadedWallet = true;
				this.error = null;
			});
		} catch (error) {
			runInAction(() => {
				this.error = this.extractError(error);
			});
		}
	}

	async fetchMarketplace(): Promise<void> {
		try {
			const res = await http.get<{
				categories: Array<string>;
				packs: Array<UraniumPack>;
				balance: number;
				equipped_by_category: Record<string, string>;
			}>('/sync/uranium/marketplace');
			runInAction(() => {
				this.categories = res.body.categories;
				this.packs = res.body.packs;
				this.wallet.balance = res.body.balance;
				this.equippedByCategory = res.body.equipped_by_category;
			});
		} catch (error) {
			runInAction(() => {
				this.error = this.extractError(error);
			});
		}
	}

	async fetchInventory(): Promise<void> {
		try {
			const res = await http.get<{
				owned_packs: Array<UraniumPack>;
				owned_decorations: Array<UraniumDecorationItem>;
				equipped_by_category: Record<string, string>;
			}>('/sync/uranium/inventory');
			runInAction(() => {
				this.ownedPacks = res.body.owned_packs;
				this.ownedDecorations = res.body.owned_decorations;
				this.equippedByCategory = res.body.equipped_by_category;
			});
		} catch (error) {
			runInAction(() => {
				this.error = this.extractError(error);
			});
		}
	}

	async refreshAll(): Promise<void> {
		runInAction(() => {
			this.loading = true;
		});
		await Promise.all([this.fetchWallet(), this.fetchMarketplace(), this.fetchInventory()]);
		runInAction(() => {
			this.loading = false;
		});
	}

	async setPrivacy(showBalanceOnProfile: boolean): Promise<boolean> {
		try {
			const res = await http.patch<{show_balance_on_profile: boolean}>('/sync/uranium/privacy', {
				body: {show_balance_on_profile: showBalanceOnProfile},
			});
			runInAction(() => {
				this.wallet.show_balance_on_profile = res.body.show_balance_on_profile;
			});
			return true;
		} catch (error) {
			runInAction(() => {
				this.error = this.extractError(error);
			});
			return false;
		}
	}

	async purchasePack(packId: string): Promise<{ok: boolean; message: string}> {
		const idempotencyKey = `${packId}_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
		try {
			const res = await http.post<{balance: number; duplicate: boolean}>(
				`/sync/uranium/packs/${encodeURIComponent(packId)}/purchase`,
				{body: {idempotency_key: idempotencyKey}},
			);
			runInAction(() => {
				this.wallet.balance = res.body.balance;
			});
			await this.refreshAll();
			return {
				ok: true,
				message: res.body.duplicate ? 'Pack already unlocked.' : 'Pack unlocked successfully!',
			};
		} catch (error) {
			return {ok: false, message: this.extractError(error)};
		}
	}

	async equipDecoration(category: string, decorationId: string | null): Promise<{ok: boolean; message: string}> {
		try {
			const res = await http.put<{equipped_by_category: Record<string, string>}>('/sync/uranium/equip', {
				body: {category, decoration_id: decorationId},
			});
			runInAction(() => {
				this.equippedByCategory = res.body.equipped_by_category;
			});
			await Promise.all([this.fetchInventory(), this.fetchMarketplace()]);
			return {ok: true, message: decorationId ? 'Decoration equipped!' : 'Decoration removed.'};
		} catch (error) {
			return {ok: false, message: this.extractError(error)};
		}
	}

	async startAdSession(): Promise<{
		ok: boolean;
		session?: {session_id: string; provider: string; mode: 'live_webhook' | 'development'; reward_amount: number; expires_at: string};
		message?: string;
	}> {
		try {
			const res = await http.post<{
				session_id: string;
				provider: string;
				mode: 'live_webhook' | 'development';
				reward_amount: number;
				expires_at: string;
			}>('/sync/uranium/ads/start', {body: {}});
			return {ok: true, session: res.body};
		} catch (error) {
			return {ok: false, message: this.extractError(error)};
		}
	}

	async cancelAdSession(sessionId: string): Promise<void> {
		try {
			await http.post('/sync/uranium/ads/cancel', {body: {session_id: sessionId}});
		} catch {
			// Best effort cancel
		}
	}

	async devCompleteAdSession(sessionId: string): Promise<{ok: boolean; rewardAmount?: number; message: string}> {
		try {
			const res = await http.post<{balance: number; reward_amount: number; duplicate: boolean}>(
				'/sync/uranium/ads/dev-complete',
				{body: {session_id: sessionId}},
			);
			runInAction(() => {
				this.wallet.balance = res.body.balance;
			});
			await this.fetchWallet();
			return {
				ok: true,
				rewardAmount: res.body.reward_amount,
				message: res.body.duplicate
					? 'Reward already processed.'
					: `Earned +${res.body.reward_amount} U (development test mode).`,
			};
		} catch (error) {
			return {ok: false, message: this.extractError(error)};
		}
	}

	async fetchProfileUranium(userId: string): Promise<UraniumProfileData | null> {
		try {
			const res = await http.get<UraniumProfileData>(`/sync/uranium/profile/${encodeURIComponent(userId)}`);
			runInAction(() => {
				this.profileCache.set(userId, res.body);
			});
			return res.body;
		} catch {
			return null;
		}
	}

	getProfileData(userId: string): UraniumProfileData | null {
		return this.profileCache.get(userId) ?? null;
	}

	// ── Admin actions ────────────────────────────────────────────────────

	async fetchAdminOverview(): Promise<void> {
		try {
			const res = await http.get<UraniumAdminOverview>('/sync/uranium/admin/overview');
			runInAction(() => {
				this.adminOverview = res.body;
			});
		} catch (error) {
			runInAction(() => {
				this.error = this.extractError(error);
			});
		}
	}

	async adminUpdateConfig(config: {
		adsEnabled?: boolean;
		adRewardAmount: number;
		dailyEarnLimit: number;
		hourlyAdLimit: number;
		adCooldownSeconds: number;
	}): Promise<{ok: boolean; message: string}> {
		try {
			await http.put('/sync/uranium/admin/config', {body: config});
			await Promise.all([this.fetchAdminOverview(), this.fetchWallet()]);
			return {ok: true, message: 'Uranium earning config updated.'};
		} catch (error) {
			return {ok: false, message: this.extractError(error)};
		}
	}

	async adminCreatePack(payload: {
		name: string;
		description: string;
		coverAssetUrl: string;
		category: string;
		rarity: string;
		priceUranium: number;
		availability: string;
		published: boolean;
		releaseInfo: string;
	}): Promise<{ok: boolean; message: string}> {
		try {
			await http.post('/sync/uranium/admin/packs', {body: payload});
			await Promise.all([this.fetchAdminOverview(), this.fetchMarketplace()]);
			return {ok: true, message: 'Decoration pack created.'};
		} catch (error) {
			return {ok: false, message: this.extractError(error)};
		}
	}

	async adminUpdatePack(packId: string, patch: Record<string, unknown>): Promise<{ok: boolean; message: string}> {
		try {
			await http.patch(`/sync/uranium/admin/packs/${encodeURIComponent(packId)}`, {body: patch});
			await Promise.all([this.fetchAdminOverview(), this.fetchMarketplace()]);
			return {ok: true, message: 'Pack updated.'};
		} catch (error) {
			return {ok: false, message: this.extractError(error)};
		}
	}

	async adminCreateDecoration(payload: {
		pack_id: string;
		name: string;
		description: string;
		category: string;
		rarity: string;
		asset_url: string;
		animation_type: string;
	}): Promise<{ok: boolean; message: string}> {
		try {
			await http.post('/sync/uranium/admin/decorations', {body: payload});
			await Promise.all([this.fetchAdminOverview(), this.fetchMarketplace()]);
			return {ok: true, message: 'Decoration added to pack.'};
		} catch (error) {
			return {ok: false, message: this.extractError(error)};
		}
	}

	async adminRemoveDecoration(decorationId: string): Promise<{ok: boolean; message: string}> {
		try {
			await http.delete(`/sync/uranium/admin/decorations/${encodeURIComponent(decorationId)}`);
			await Promise.all([this.fetchAdminOverview(), this.fetchMarketplace()]);
			return {ok: true, message: 'Decoration removed from pack.'};
		} catch (error) {
			return {ok: false, message: this.extractError(error)};
		}
	}

	async adminAdjustBalance(userId: string, amount: number, reason: string): Promise<{ok: boolean; message: string}> {
		try {
			await http.post('/sync/uranium/admin/adjust', {
				body: {user_id: userId, amount, reason},
			});
			await Promise.all([this.fetchAdminOverview(), this.fetchWallet()]);
			return {ok: true, message: 'Balance adjusted and recorded in ledger.'};
		} catch (error) {
			return {ok: false, message: this.extractError(error)};
		}
	}
}

export default new UraniumStore();
