// SPDX-License-Identifier: AGPL-3.0-or-later

import {Routes} from '@app/app/Routes';
import {UserSettingsModal} from '@app/features/app/components/dialogs/LoadableSettingsModals';
import {ResettableStates} from '@app/features/app/state/ResettableStates';
import * as RouterUtils from '@app/features/navigation/utils/RouterUtils';
import SessionManager from '@app/features/platform/state/AuthSession';
import * as ModalCommands from '@app/features/ui/commands/ModalCommands';
import {modal} from '@app/features/ui/commands/ModalCommands';
import {LinkedDevicesManagementModal} from '@app/features/user/components/modals/tabs/DevicesTab';
import {makeAutoObservable, runInAction} from 'mobx';

export interface SyncInboxNotification {
	id: string;
	type: 'gift' | 'warning' | 'community_update' | 'security' | 'system';
	title: string;
	body: string;
	itemId?: string | null;
	submissionId?: string | null;
	actionUrl?: string | null;
	read: boolean;
	createdAt: string;
}

export type DynamicIslandPositionPreset =
	| 'top-center'
	| 'top-left'
	| 'top-right'
	| 'bottom-center'
	| 'bottom-left'
	| 'bottom-right'
	| 'custom';

export interface DynamicIslandPreferences {
	enabled: boolean;
	positionPreset: DynamicIslandPositionPreset;
	customX: number | null;
	customY: number | null;
	collapsedStyle: 'pill' | 'compact' | 'minimal';
	animationIntensity: 'smooth' | 'subtle' | 'off';
	autoCollapseSeconds: number;
	tempDurationSeconds: number;
	activities: {
		calls: boolean;
		incomingCalls: boolean;
		uploads: boolean;
		unreads: boolean;
		adminUpdates: boolean;
	};
	adminCategories: {
		community: boolean;
		gift: boolean;
		warning: boolean;
		security: boolean;
		system: boolean;
	};
	updatedAt: string;
}

export type DynamicIslandPrefsPatch = Partial<
	Omit<DynamicIslandPreferences, 'activities' | 'adminCategories' | 'updatedAt'>
> & {
	activities?: Partial<DynamicIslandPreferences['activities']>;
	adminCategories?: Partial<DynamicIslandPreferences['adminCategories']>;
};

export function createDefaultDynamicIslandPrefs(): DynamicIslandPreferences {
	return {
		enabled: true,
		positionPreset: 'top-center',
		customX: null,
		customY: null,
		collapsedStyle: 'pill',
		animationIntensity: 'smooth',
		autoCollapseSeconds: 6,
		tempDurationSeconds: 6,
		activities: {
			calls: true,
			incomingCalls: true,
			uploads: true,
			unreads: true,
			adminUpdates: true,
		},
		adminCategories: {
			community: true,
			gift: true,
			warning: true,
			security: true,
			system: true,
		},
		updatedAt: new Date(0).toISOString(),
	};
}

export function isAdminCategoryEnabled(
	prefs: DynamicIslandPreferences,
	type: SyncInboxNotification['type'],
): boolean {
	if (!prefs.activities.adminUpdates) return false;
	if (type === 'community_update') return prefs.adminCategories.community;
	if (type === 'gift') return prefs.adminCategories.gift;
	if (type === 'warning') return prefs.adminCategories.warning;
	if (type === 'security') return prefs.adminCategories.security;
	return prefs.adminCategories.system;
}

export function getSyncNotificationActionLabel(notif: SyncInboxNotification): string | null {
	const url = notif.actionUrl ?? '';
	if (url === 'sync://settings/devices' || notif.type === 'security') return 'Review devices';
	if (url === 'sync://communities' || notif.type === 'community_update') return 'View Communities';
	if (url === 'sync://settings/profile' || notif.type === 'gift') return 'Open profile';
	if (url === 'sync://settings/connections') return 'Connections';
	if (url === 'sync://settings/account') return 'Account settings';
	return null;
}

export function navigateForSyncNotification(notif: SyncInboxNotification): void {
	const url = notif.actionUrl ?? '';
	if (url === 'sync://settings/devices' || notif.type === 'security') {
		ModalCommands.push(
			modal(() => <LinkedDevicesManagementModal data-flx="app.sync-notif.devices-modal" />),
		);
		return;
	}
	if (url === 'sync://communities' || notif.type === 'community_update') {
		RouterUtils.transitionTo(Routes.DISCOVER);
		return;
	}
	if (url === 'sync://settings/connections') {
		ModalCommands.push(
			modal(
				() => <UserSettingsModal initialTab="linked_accounts" data-flx="app.sync-notif.connections-modal" />,
				'user-settings',
			),
		);
		return;
	}
	if (url === 'sync://settings/account') {
		ModalCommands.push(
			modal(
				() => (
					<UserSettingsModal
						initialTab="account_security"
						initialSubtab="security"
						data-flx="app.sync-notif.account-modal"
					/>
				),
				'user-settings',
			),
		);
		return;
	}
	if (url === 'sync://settings/profile' || notif.type === 'gift') {
		ModalCommands.push(
			modal(
				() => <UserSettingsModal initialTab="my_profile" data-flx="app.sync-notif.profile-modal" />,
				'user-settings',
			),
		);
	}
}

const POLL_INTERVAL_MS = 25_000;

const MAX_SEEN_ISLAND_IDS = 250;

/**
 * Single MobX source of truth shared between SYNC's existing Inbox Popout
 * and the Dynamic Island floating activity hub.
 * Prevents duplicate network polling and keeps preferences synced to the user's SYNC account.
 */
class SyncNotificationsStore {
	notifications: Array<SyncInboxNotification> = [];
	notificationsLoaded = false;
	prefs: DynamicIslandPreferences = createDefaultDynamicIslandPrefs();
	prefsLoaded = false;
	prefsSaving = false;
	prefsError: string | null = null;
	// IDs already shown temporarily in the Dynamic Island during this runtime session
	seenIslandIds = new Set<string>();
	activeUserId: string | null = null;

	private pollTimer: number | null = null;
	private listenersBound = false;
	private notifInFlight = false;
	private prefsFetchInFlight = false;
	private activeAbort: AbortController | null = null;

	constructor() {
		makeAutoObservable(this, {}, {autoBind: true});
		ResettableStates.register(this, () => this.reset());
	}

	get unreadCount(): number {
		let count = 0;
		for (const n of this.notifications) {
			if (!n.read) count += 1;
		}
		return count;
	}

	get nextIslandNotification(): SyncInboxNotification | null {
		if (!this.prefs.enabled || !this.prefs.activities.adminUpdates) return null;
		for (const n of this.notifications) {
			if (!n.read && !this.seenIslandIds.has(n.id) && isAdminCategoryEnabled(this.prefs, n.type)) {
				return n;
			}
		}
		return null;
	}

	markIslandSeen(notificationId: string): void {
		if (this.seenIslandIds.has(notificationId)) return;
		if (this.seenIslandIds.size >= MAX_SEEN_ISLAND_IDS) {
			const oldest = this.seenIslandIds.values().next().value;
			if (oldest !== undefined) this.seenIslandIds.delete(oldest);
		}
		this.seenIslandIds.add(notificationId);
	}

	startForUser(userId: string): void {
		if (this.activeUserId === userId && this.pollTimer !== null) return;
		if (this.activeUserId && this.activeUserId !== userId) {
			this.reset();
		}
		this.activeUserId = userId;
		void this.refreshNotifications();
		void this.fetchPreferences();
		if (SessionManager.token) {
			void fetch('/api/v1/sync/welcome/check', {
				method: 'POST',
				headers: {Authorization: SessionManager.token},
			}).catch(() => {});
		}

		if (typeof window !== 'undefined') {
			if (this.pollTimer === null) {
				this.pollTimer = window.setInterval(() => {
					if (document.visibilityState === 'visible') {
						void this.refreshNotifications();
					}
				}, POLL_INTERVAL_MS);
			}
			if (!this.listenersBound) {
				this.listenersBound = true;
				window.addEventListener('focus', this.handleVisibilityRefresh);
				document.addEventListener('visibilitychange', this.handleVisibilityRefresh);
			}
		}
	}

	stop(): void {
		if (this.pollTimer !== null && typeof window !== 'undefined') {
			window.clearInterval(this.pollTimer);
			this.pollTimer = null;
		}
		if (this.listenersBound && typeof window !== 'undefined') {
			this.listenersBound = false;
			window.removeEventListener('focus', this.handleVisibilityRefresh);
			document.removeEventListener('visibilitychange', this.handleVisibilityRefresh);
		}
		if (this.activeAbort) {
			this.activeAbort.abort();
			this.activeAbort = null;
		}
	}

	reset(): void {
		this.stop();
		this.activeUserId = null;
		this.notifications = [];
		this.notificationsLoaded = false;
		this.prefs = createDefaultDynamicIslandPrefs();
		this.prefsLoaded = false;
		this.prefsSaving = false;
		this.prefsError = null;
		this.seenIslandIds.clear();
		this.notifInFlight = false;
		this.prefsFetchInFlight = false;
	}

	private handleVisibilityRefresh = (): void => {
		const isVisible = document.visibilityState === 'visible';
		document.documentElement.classList.toggle('sync-tab-hidden', !isVisible);
		if (isVisible && this.activeUserId) {
			void this.refreshNotifications();
		}
	};

	async refreshNotifications(): Promise<void> {
		const token = SessionManager.token;
		if (!this.activeUserId || !token || this.notifInFlight) return;
		this.notifInFlight = true;
		const controller = new AbortController();
		this.activeAbort = controller;
		try {
			const res = await fetch('/api/v1/sync/notifications/me', {
				method: 'GET',
				headers: {Authorization: token, Accept: 'application/json'},
				signal: controller.signal,
			});
			if (!res.ok) return;
			const data = (await res.json()) as {notifications?: Array<SyncInboxNotification>};
			if (Array.isArray(data.notifications)) {
				runInAction(() => {
					this.notifications = data.notifications!;
					this.notificationsLoaded = true;
				});
			}
		} catch {
			// Ignore transient poll errors / aborts
		} finally {
			this.notifInFlight = false;
			if (this.activeAbort === controller) this.activeAbort = null;
		}
	}

	async markRead(notificationId?: string): Promise<void> {
		const token = SessionManager.token;
		if (!token) return;
		runInAction(() => {
			this.notifications = this.notifications.map((n) =>
				!notificationId || n.id === notificationId ? {...n, read: true} : n,
			);
			if (notificationId) {
				this.seenIslandIds.add(notificationId);
			} else {
				for (const n of this.notifications) this.seenIslandIds.add(n.id);
			}
		});
		await fetch('/api/v1/sync/notifications/read', {
			method: 'POST',
			headers: {Authorization: token, 'Content-Type': 'application/json'},
			body: JSON.stringify(notificationId ? {notification_id: notificationId} : {}),
		}).catch(() => undefined);
	}

	async dismiss(notificationId: string): Promise<void> {
		const token = SessionManager.token;
		runInAction(() => {
			this.notifications = this.notifications.filter((n) => n.id !== notificationId);
			this.seenIslandIds.add(notificationId);
		});
		if (!token) return;
		await fetch('/api/v1/sync/notifications/dismiss', {
			method: 'POST',
			headers: {Authorization: token, 'Content-Type': 'application/json'},
			body: JSON.stringify({notification_id: notificationId}),
		}).catch(() => undefined);
	}

	async fetchPreferences(): Promise<void> {
		const token = SessionManager.token;
		if (!this.activeUserId || !token || this.prefsFetchInFlight) return;
		this.prefsFetchInFlight = true;
		try {
			const res = await fetch('/api/v1/sync/dynamic-island/preferences', {
				method: 'GET',
				headers: {Authorization: token, Accept: 'application/json'},
			});
			if (!res.ok) return;
			const data = (await res.json()) as {preferences?: DynamicIslandPreferences};
			if (data.preferences) {
				runInAction(() => {
					this.prefs = data.preferences!;
					this.prefsLoaded = true;
				});
			}
		} catch {
			// Keep defaults on transient network error
		} finally {
			this.prefsFetchInFlight = false;
		}
	}

	async updatePreferences(patch: DynamicIslandPrefsPatch): Promise<boolean> {
		const token = SessionManager.token;
		// Optimistically update local observable so drag/toggle feels instantaneous
		const prev = this.prefs;
		runInAction(() => {
			this.prefs = {
				...prev,
				...patch,
				...(patch.positionPreset && patch.positionPreset !== 'custom' ? {customX: null, customY: null} : {}),
				activities: {...prev.activities, ...(patch.activities ?? {})},
				adminCategories: {...prev.adminCategories, ...(patch.adminCategories ?? {})},
				updatedAt: new Date().toISOString(),
			};
			this.prefsError = null;
			this.prefsSaving = true;
		});
		if (!token) {
			runInAction(() => {
				this.prefsSaving = false;
			});
			return false;
		}
		try {
			const res = await fetch('/api/v1/sync/dynamic-island/preferences', {
				method: 'PUT',
				headers: {Authorization: token, 'Content-Type': 'application/json'},
				body: JSON.stringify(patch),
			});
			if (!res.ok) {
				runInAction(() => {
					this.prefsError = 'Could not sync Dynamic Island preferences. Check your connection.';
					this.prefsSaving = false;
				});
				return false;
			}
			const data = (await res.json()) as {preferences?: DynamicIslandPreferences};
			runInAction(() => {
				if (data.preferences) this.prefs = data.preferences;
				this.prefsLoaded = true;
				this.prefsSaving = false;
			});
			return true;
		} catch {
			runInAction(() => {
				this.prefsError = 'Network error while saving Dynamic Island preferences.';
				this.prefsSaving = false;
			});
			return false;
		}
	}

	async resetPreferences(): Promise<boolean> {
		const token = SessionManager.token;
		runInAction(() => {
			this.prefs = createDefaultDynamicIslandPrefs();
			this.prefsError = null;
			this.prefsSaving = true;
		});
		if (!token) {
			runInAction(() => {
				this.prefsSaving = false;
			});
			return false;
		}
		try {
			const res = await fetch('/api/v1/sync/dynamic-island/preferences', {
				method: 'DELETE',
				headers: {Authorization: token},
			});
			const data = res.ok ? ((await res.json()) as {preferences?: DynamicIslandPreferences}) : null;
			runInAction(() => {
				if (data?.preferences) this.prefs = data.preferences;
				this.prefsSaving = false;
			});
			return res.ok;
		} catch {
			runInAction(() => {
				this.prefsError = 'Network error while resetting preferences.';
				this.prefsSaving = false;
			});
			return false;
		}
	}
}

export default new SyncNotificationsStore();
