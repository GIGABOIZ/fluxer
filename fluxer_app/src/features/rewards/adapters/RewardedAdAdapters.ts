// SPDX-License-Identifier: AGPL-3.0-or-later

import {hasSyncNativeAndroid, hasSyncNativeDesktop} from '@app/features/platform/SyncNativeBridge';

export type SyncPlatformId = 'web' | 'windows_exe' | 'windows_appx' | 'android_apk' | 'linux_tar_gz';

export interface ClientAdLaunchSession {
	session_id: string;
	provider_id: string;
	provider_name: string;
	platform: SyncPlatformId;
	reward_amount: number;
	expires_at: string;
	launch_config: Record<string, string | null>;
}

export type ClientAdPlayResult =
	| {status: 'submitted_for_verification'; message: string}
	| {status: 'unavailable'; message: string}
	| {status: 'cancelled'; message: string}
	| {status: 'failed'; message: string};

export interface ClientRewardedAdAdapter {
	readonly platform: SyncPlatformId;
	readonly providerId: string;
	isSupported(): boolean;
	showRewardedAd(session: ClientAdLaunchSession, userId: string): Promise<ClientAdPlayResult>;
}

interface NativeAndroidRewardedAdBridge {
	showRewardedAd?: (args: {
		sessionId: string;
		userId: string;
		providerId: string;
		appId?: string | null;
		adUnitId?: string | null;
		gameId?: string | null;
		placementId?: string | null;
	}) => Promise<{completed?: boolean; cancelled?: boolean; error?: string}>;
}

interface ElectronDesktopRewardedBridge {
	isDesktop?: boolean;
	platform?: string;
	isAppx?: boolean;
	showRewardedAd?: (args: {
		sessionId: string;
		providerId: string;
		placementId?: string | null;
		sdkUrl?: string | null;
	}) => Promise<{completed?: boolean; cancelled?: boolean; error?: string}>;
}

export function detectSyncPlatform(): SyncPlatformId {
	if (typeof window === 'undefined') return 'web';
	if (hasSyncNativeAndroid()) return 'android_apk';

	if (hasSyncNativeDesktop()) {
		const bridge = (window as unknown as {syncDesktop?: ElectronDesktopRewardedBridge}).syncDesktop;
		const plat = (bridge?.platform ?? '').toLowerCase();
		if (plat === 'linux') return 'linux_tar_gz';
		if (plat === 'win32' || plat === 'windows') {
			return bridge?.isAppx ? 'windows_appx' : 'windows_exe';
		}
		return 'windows_exe';
	}

	const ua = typeof navigator !== 'undefined' ? navigator.userAgent.toLowerCase() : '';
	if (ua.includes('electron')) {
		if (ua.includes('linux')) return 'linux_tar_gz';
		if (ua.includes('windows')) return 'windows_exe';
	}
	return 'web';
}

export function getSyncPlatformLabel(platform: SyncPlatformId): string {
	switch (platform) {
		case 'windows_exe':
			return 'Windows (.exe)';
		case 'windows_appx':
			return 'Windows (.appx)';
		case 'android_apk':
			return 'Android (.apk)';
		case 'linux_tar_gz':
			return 'Linux (.tar.gz)';
		default:
			return 'Web App';
	}
}

const androidNativeAdAdapter: ClientRewardedAdAdapter = {
	platform: 'android_apk',
	providerId: 'google_admob_ssv',
	isSupported() {
		const cap = (window as unknown as {Capacitor?: {Plugins?: {SyncNative?: NativeAndroidRewardedAdBridge}}}).Capacitor;
		return typeof cap?.Plugins?.SyncNative?.showRewardedAd === 'function';
	},
	async showRewardedAd(session, userId) {
		const cap = (window as unknown as {Capacitor?: {Plugins?: {SyncNative?: NativeAndroidRewardedAdBridge}}}).Capacitor;
		const fn = cap?.Plugins?.SyncNative?.showRewardedAd;
		if (typeof fn !== 'function') {
			return {
				status: 'unavailable',
				message: 'No advertisements are available right now. Please try again later.',
			};
		}
		try {
			const res = await fn({
				sessionId: session.session_id,
				userId,
				providerId: session.provider_id,
				appId: session.launch_config.app_id ?? null,
				adUnitId: session.launch_config.ad_unit_id ?? null,
				gameId: session.launch_config.game_id ?? null,
				placementId: session.launch_config.placement_id ?? null,
			});
			if (res?.cancelled) {
				return {status: 'cancelled', message: 'Advertisement was closed before completion. No Uranium was awarded.'};
			}
			if (res?.completed) {
				// Never credit client-side: wait for backend S2S callback verification.
				return {
					status: 'submitted_for_verification',
					message: 'Ad completed. Waiting for server verification to credit Uranium…',
				};
			}
			return {
				status: 'failed',
				message: res?.error || 'Advertisement could not be completed. Please try again.',
			};
		} catch {
			return {
				status: 'failed',
				message: 'Failed to launch the advertisement SDK on this device.',
			};
		}
	},
};

const desktopBridgeAdAdapter = (platform: 'windows_exe' | 'windows_appx' | 'linux_tar_gz'): ClientRewardedAdAdapter => ({
	platform,
	providerId: 'custom_s2s',
	isSupported() {
		const bridge = (window as unknown as {syncDesktop?: ElectronDesktopRewardedBridge}).syncDesktop;
		return typeof bridge?.showRewardedAd === 'function';
	},
	async showRewardedAd(session) {
		const bridge = (window as unknown as {syncDesktop?: ElectronDesktopRewardedBridge}).syncDesktop;
		const fn = bridge?.showRewardedAd;
		if (typeof fn !== 'function') {
			return {
				status: 'unavailable',
				message: 'No advertisements are available right now. Please try again later.',
			};
		}
		try {
			const res = await fn({
				sessionId: session.session_id,
				providerId: session.provider_id,
				placementId: session.launch_config.placement_id ?? null,
				sdkUrl: session.launch_config.sdk_url ?? null,
			});
			if (res?.cancelled) {
				return {status: 'cancelled', message: 'Advertisement was closed early. No Uranium was awarded.'};
			}
			if (res?.completed) {
				return {
					status: 'submitted_for_verification',
					message: 'Ad completed. Waiting for server verification to credit Uranium…',
				};
			}
			return {
				status: 'failed',
				message: res?.error || 'Advertisement failed to play. Please try again.',
			};
		} catch {
			return {
				status: 'failed',
				message: 'Desktop rewarded ad bridge reported an error.',
			};
		}
	},
});

const webAdAdapter: ClientRewardedAdAdapter = {
	platform: 'web',
	providerId: 'google_gam_web',
	isSupported() {
		// Only active once an approved web ad SDK global is explicitly injected by publisher config.
		const w = window as unknown as {syncRewardedAdSdk?: {show?: unknown}};
		return typeof w.syncRewardedAdSdk?.show === 'function';
	},
	async showRewardedAd(session) {
		const w = window as unknown as {
			syncRewardedAdSdk?: {
				show?: (args: {
					sessionId: string;
					providerId: string;
					launchConfig: Record<string, string | null>;
				}) => Promise<{completed?: boolean; cancelled?: boolean; error?: string}>;
			};
		};
		if (typeof w.syncRewardedAdSdk?.show !== 'function') {
			return {
				status: 'unavailable',
				message: 'No advertisements are available right now. Please try again later.',
			};
		}
		try {
			const res = await w.syncRewardedAdSdk.show({
				sessionId: session.session_id,
				providerId: session.provider_id,
				launchConfig: session.launch_config,
			});
			if (res?.cancelled) {
				return {status: 'cancelled', message: 'Advertisement closed early. No Uranium was awarded.'};
			}
			if (res?.completed) {
				return {
					status: 'submitted_for_verification',
					message: 'Ad completed. Waiting for server verification to credit Uranium…',
				};
			}
			return {
				status: 'failed',
				message: res?.error || 'Advertisement could not be completed.',
			};
		} catch {
			return {
				status: 'failed',
				message: 'Web advertisement provider returned an error.',
			};
		}
	},
};

const PLATFORM_ADAPTERS: Record<SyncPlatformId, ClientRewardedAdAdapter> = {
	web: webAdAdapter,
	android_apk: androidNativeAdAdapter,
	windows_exe: desktopBridgeAdAdapter('windows_exe'),
	windows_appx: desktopBridgeAdAdapter('windows_appx'),
	linux_tar_gz: desktopBridgeAdAdapter('linux_tar_gz'),
};

export function getClientRewardedAdAdapter(platform: SyncPlatformId): ClientRewardedAdAdapter {
	return PLATFORM_ADAPTERS[platform];
}
