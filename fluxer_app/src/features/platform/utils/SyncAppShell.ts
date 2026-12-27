// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * Reliable runtime detection for native/installed SYNC app shells across:
 *  - Windows Desktop (.exe / Electron via window.syncDesktop or SYNCDesktop/ UA)
 *  - Linux Desktop (AppImage / .deb / CLI via window.syncDesktop or SYNCDesktop/ UA)
 *  - macOS Desktop (.dmg / .app via window.syncDesktop or SYNCDesktop/ UA)
 *  - Android APK (Capacitor via window.Capacitor or SYNCAndroid/ UA)
 *  - Upstream Electron shells (window.electron or Electron/ UA)
 *  - Installed standalone PWA (display-mode: standalone / iOS navigator.standalone)
 */
export function isRunningInSyncNativeApp(): boolean {
	if (typeof window === 'undefined') return false;
	const w = window as unknown as {
		syncDesktop?: {isDesktop?: boolean; platform?: string};
		syncAndroid?: {isAndroid?: boolean};
		electron?: unknown;
		Capacitor?: {
			isNativePlatform?: () => boolean;
			Plugins?: {SyncNative?: unknown};
		};
	};
	if (w.syncDesktop?.isDesktop) return true;
	if (w.syncAndroid?.isAndroid) return true;
	if (w.electron != null) return true;
	try {
		if (typeof w.Capacitor?.isNativePlatform === 'function' && w.Capacitor.isNativePlatform()) {
			return true;
		}
		if (w.Capacitor?.Plugins?.SyncNative != null) {
			return true;
		}
	} catch {
		// Ignore Capacitor probe errors
	}
	if (typeof navigator !== 'undefined') {
		const ua = navigator.userAgent || '';
		if (/\b(?:SYNCDesktop|SYNCAndroid|Electron)\/\d+/i.test(ua)) {
			return true;
		}
	}
	return false;
}

export function isRunningInSyncNativeOrInstalledApp(): boolean {
	if (isRunningInSyncNativeApp()) return true;
	if (typeof window === 'undefined') return false;
	try {
		if (typeof window.matchMedia === 'function' && window.matchMedia('(display-mode: standalone)').matches) {
			return true;
		}
	} catch {
		// Ignore matchMedia errors
	}
	try {
		if (typeof navigator !== 'undefined' && (navigator as {standalone?: boolean}).standalone === true) {
			return true;
		}
	} catch {
		// Ignore navigator errors
	}
	return false;
}
