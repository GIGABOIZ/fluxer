// SPDX-License-Identifier: AGPL-3.0-or-later

import {makeAutoObservable, runInAction} from 'mobx';

class OfflineManager {
	isOffline = typeof navigator !== 'undefined' ? !navigator.onLine : false;
	isReconnecting = false;
	lastOnlineAt: number | null = typeof navigator !== 'undefined' && navigator.onLine ? Date.now() : null;
	private listenersInstalled = false;
	private reconnectInFlight = false;
	private reconnectCallbacks = new Set<() => Promise<void> | void>();

	constructor() {
		makeAutoObservable(this, {}, {autoBind: true});
		this.installListeners();
	}

	private installListeners(): void {
		if (this.listenersInstalled || typeof window === 'undefined') {
			return;
		}
		this.listenersInstalled = true;
		window.addEventListener('offline', this.handleOffline);
		window.addEventListener('online', this.handleOnline);
	}

	registerReconnectHandler(handler: () => Promise<void> | void): () => void {
		this.reconnectCallbacks.add(handler);
		return () => {
			this.reconnectCallbacks.delete(handler);
		};
	}

	private handleOffline = (): void => {
		runInAction(() => {
			this.isOffline = true;
			this.isReconnecting = false;
		});
	};

	private handleOnline = (): void => {
		runInAction(() => {
			this.isOffline = false;
			this.lastOnlineAt = Date.now();
		});
		void this.triggerReconnectSync();
	};

	async triggerReconnectSync(): Promise<void> {
		if (this.reconnectInFlight || this.isOffline) return;
		this.reconnectInFlight = true;
		runInAction(() => {
			this.isReconnecting = true;
		});
		try {
			await Promise.allSettled(Array.from(this.reconnectCallbacks, (fn) => Promise.resolve().then(() => fn())));
		} finally {
			this.reconnectInFlight = false;
			runInAction(() => {
				this.isReconnecting = false;
			});
		}
	}

	async checkConnectivityNow(): Promise<boolean> {
		if (typeof navigator !== 'undefined' && !navigator.onLine) {
			runInAction(() => {
				this.isOffline = true;
			});
			return false;
		}
		try {
			const res = await fetch('/_health', {method: 'GET', cache: 'no-store'});
			const ok = res.ok;
			runInAction(() => {
				this.isOffline = !ok;
				if (ok) this.lastOnlineAt = Date.now();
			});
			if (ok) {
				void this.triggerReconnectSync();
			}
			return ok;
		} catch {
			runInAction(() => {
				this.isOffline = true;
			});
			return false;
		}
	}

	destroy(): void {
		if (!this.listenersInstalled || typeof window === 'undefined') return;
		window.removeEventListener('offline', this.handleOffline);
		window.removeEventListener('online', this.handleOnline);
		this.listenersInstalled = false;
	}
}

export default new OfflineManager();
