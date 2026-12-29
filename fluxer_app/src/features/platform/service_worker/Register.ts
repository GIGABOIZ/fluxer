// SPDX-License-Identifier: AGPL-3.0-or-later

import Config from '@app/features/app/config/Config';
import {isDesktopLocalAppDocument} from '@app/features/platform/DesktopLocalAppRuntime';
import {getProtectedCacheStorage} from '@app/features/platform/state/ProtectedWebStorage';
import {resolveDocumentURLFromRoot} from '@app/features/platform/URLOriginUtils';
import {Logger} from '@app/features/platform/utils/AppLogger';
import {hasUnavailableElectronNativeContext, isElectron} from '@app/features/ui/utils/NativeUtils';

const logger = new Logger('ServiceWorkerRegister');
const FLUXER_SERVICE_WORKER_CACHE_PREFIX = 'fluxer-';

function isNativeDesktopClient(): boolean {
	if (isElectron() || hasUnavailableElectronNativeContext()) return true;
	if (typeof window !== 'undefined' && (window as {syncDesktop?: {isDesktop?: boolean}}).syncDesktop?.isDesktop) {
		return true;
	}
	if (typeof navigator !== 'undefined' && /\bSYNCDesktop\/\d+(?:\.\d+)*/.test(navigator.userAgent)) {
		return true;
	}
	return false;
}

async function cleanupNativeDesktopPushState(reason: string): Promise<void> {
	try {
		const {cleanupNativeDesktopWebPushSubscriptions} = await import(
			'@app/features/platform/push/PushSubscriptionService'
		);
		await cleanupNativeDesktopWebPushSubscriptions(reason);
	} catch (error) {
		logger.error('Failed to clean up native desktop Web Push state before disabling service workers', error);
	}
}

async function clearFluxerServiceWorkerCaches(): Promise<Array<string>> {
	const browserCaches = getProtectedCacheStorage();
	if (!browserCaches) return [];
	const cacheNames = await browserCaches.keys();
	const deleted: Array<string> = [];
	await Promise.all(
		cacheNames.map(async (cacheName) => {
			if (!cacheName.startsWith(FLUXER_SERVICE_WORKER_CACHE_PREFIX)) return;
			if (await browserCaches.delete(cacheName)) {
				deleted.push(cacheName);
			}
		}),
	);
	return deleted;
}

export function shouldDisableServiceWorkersForLocalDev(): boolean {
	return import.meta.env.MODE === 'development' || (Config.BUILD_VERSION ?? 'dev').trim().toLowerCase() === 'dev';
}

async function unregisterFluxerServiceWorkers({
	cleanupPushState,
	logContext,
	reason,
}: {
	cleanupPushState: boolean;
	logContext: string;
	reason: string;
}): Promise<void> {
	if (isDesktopLocalAppDocument()) return;
	if (!('serviceWorker' in navigator)) return;
	if (cleanupPushState) {
		await cleanupNativeDesktopPushState(reason);
	}
	try {
		const registrations = await navigator.serviceWorker.getRegistrations();
		const unregistered = await Promise.all(
			registrations.map(async (registration) => ({
				scope: registration.scope,
				ok: await registration.unregister(),
			})),
		);
		const deletedCaches = await clearFluxerServiceWorkerCaches();
		logger.debug(`Disabled service workers for ${logContext}`, {
			reason,
			registrations: unregistered,
			deletedCaches,
		});
	} catch (error) {
		logger.error(`Failed to unregister service workers for ${logContext}`, error);
	}
}

export async function unregisterServiceWorkersForNativeDesktop(reason = 'native-desktop'): Promise<void> {
	await unregisterFluxerServiceWorkers({
		cleanupPushState: true,
		logContext: 'native desktop client',
		reason,
	});
}

export async function registerServiceWorker(): Promise<ServiceWorkerRegistration | undefined> {
	if (isDesktopLocalAppDocument()) {
		return;
	}
	if (!('serviceWorker' in navigator)) {
		return;
	}
	if (isNativeDesktopClient()) {
		await unregisterServiceWorkersForNativeDesktop('native-desktop-service-worker-disabled');
		return;
	}
	if (shouldDisableServiceWorkersForLocalDev()) {
		await unregisterFluxerServiceWorkers({
			cleanupPushState: false,
			logContext: 'local development',
			reason: 'local-dev-service-worker-disabled',
		});
		return;
	}
	try {
		const versionParam = String(Config.BUILD_VERSION || 'dev');
		const swUrl = resolveDocumentURLFromRoot('/sw.js');
		swUrl.searchParams.set('v', versionParam);
		const hadController = Boolean(navigator.serviceWorker.controller);
		let notifiedUpdate = false;
		const notifyUpdateAvailable = (targetVersion: string) => {
			if (notifiedUpdate) return;
			notifiedUpdate = true;
			try {
				window.sessionStorage.setItem('fluxer:sw-update-available', targetVersion);
			} catch {
				// Ignore storage errors in restricted contexts.
			}
			// Never force-reload the user's open session/call/drafts; the new version activates cleanly on the next manual reload.
			logger.info('Service worker update ready for next reload', {targetVersion});
		};
		if (hadController) {
			navigator.serviceWorker.addEventListener('controllerchange', () => {
				notifyUpdateAvailable(`controller:${versionParam}`);
			});
			navigator.serviceWorker.addEventListener('message', (event: MessageEvent) => {
				const data = event.data as {type?: unknown; version?: unknown} | null;
				if (data?.type === 'SW_ACTIVATED' && typeof data.version === 'string' && data.version !== versionParam) {
					notifyUpdateAvailable(`activated:${data.version}`);
				}
			});
		}
		const registration = await navigator.serviceWorker.register(`${swUrl.pathname}${swUrl.search}`, {
			updateViaCache: 'none',
		});
		void registration.update().catch(() => {});
		let lastUpdateCheckAt = Date.now();
		const checkForSwUpdate = () => {
			const now = Date.now();
			if (now - lastUpdateCheckAt < 60_000) return;
			lastUpdateCheckAt = now;
			void registration.update().catch(() => {});
		};
		window.addEventListener('online', checkForSwUpdate);
		document.addEventListener('visibilitychange', () => {
			if (document.visibilityState === 'visible') checkForSwUpdate();
		});
		return registration;
	} catch (error) {
		logger.error('Registration failed', error);
		return;
	}
}
