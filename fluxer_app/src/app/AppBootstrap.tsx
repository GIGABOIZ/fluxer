// SPDX-License-Identifier: AGPL-3.0-or-later

import 'urlpattern-polyfill';
import {bootstrapSyntheticHistory} from '@app/app/HistoryBootstrap';
import reactiveI18n, {initI18n} from '@app/app/I18n';
import {getConfiguredBackendOrigin} from '@app/features/app/config/BackendRuntimeOrigin';
import {AppErrorBoundary} from '@app/features/app/components/AppErrorBoundary';
import {ErrorFallback} from '@app/features/app/components/ErrorFallback';
import {mountSyncLoadingOverlay, type SyncLoadingController} from '@app/features/app/components/loading/SyncLoadingScreen';
import type {DomainMigrationSide} from '@app/features/app/domain_migration/DomainMigrationCore';
import {installSelfXssNotice} from '@app/features/devtools/utils/SelfXssNotice';
import {AppI18nProvider} from '@app/features/i18n/components/AppI18nProvider';
import {installLocaleSwitchWatchdog} from '@app/features/i18n/utils/LocaleSwitchWatchdog';
import {installTranslationDomGuard} from '@app/features/i18n/utils/TranslationDomGuard';
import {installScrollRestoration} from '@app/features/platform/components/router/ScrollRestoration';
import {isDesktopLocalAppDocument} from '@app/features/platform/DesktopLocalAppRuntime';
import type {
	AppStorageBootstrapHandle,
	AppStorageSessionAccount,
} from '@app/features/platform/state/AppStorageBootstrap';
import type {Account} from '@app/features/platform/state/AuthSession';
import {Logger} from '@app/features/platform/utils/AppLogger';
import {
	getFormattedClientInfo,
	getFormattedClientInfoSync,
	installFluxerConfigDebugApi,
	preloadClientInfo,
} from '@app/features/platform/utils/ClientInfo';
import {loadLazyModule} from '@app/features/platform/utils/LazyModuleLoader';
import {scheduleNonLatinScriptFaces} from '@app/features/theme/fonts/ScriptFontLoader';
import {installVoiceSubscriptionDebugApi} from '@app/features/voice/diagnostics/VoiceSubscriptionDebugApi';
import {PASSKEY_BRIDGE_PATH} from '@fluxer/constants/src/PasskeyConstants';
import {i18n} from '@lingui/core';
import {type ReactNode, startTransition} from 'react';
import ReactDOM from 'react-dom/client';

const logger = new Logger('index');

const SIGNED_OUT_INSTANCE_DISCOVERY_TIMEOUT_MS = 5000;

if (typeof window !== 'undefined' && window.history) {
	bootstrapSyntheticHistory();
	installScrollRestoration();
}

installFluxerConfigDebugApi();
installVoiceSubscriptionDebugApi();

function createRoot(): ReactDOM.Root {
	const container = document.getElementById('root');
	if (!container) {
		throw new Error('Missing #root element');
	}
	return ReactDOM.createRoot(container);
}

function mountRoot(content: ReactNode, dataFlxScope: string): void {
	installTranslationDomGuard();
	const root = createRoot();
	startTransition(() => {
		root.render(
			<AppErrorBoundary
				fallback={(error) => (
					<AppI18nProvider i18n={i18n}>
						<ErrorFallback error={error ?? undefined} data-flx={`${dataFlxScope}.error-fallback`} />
					</AppI18nProvider>
				)}
				data-flx={`${dataFlxScope}.app-error-boundary`}
			>
				{content}
			</AppErrorBoundary>,
		);
	});
	globalThis.window?.electron?.notifyFirstContentPainted?.();
}

async function logClientInfo(): Promise<void> {
	try {
		const info = await getFormattedClientInfo();
		logger.info(`[CLIENT INFO] ${info}`);
	} catch (error) {
		logger.warn('Failed to load full client info:', error);
		logger.info(`[CLIENT INFO] ${getFormattedClientInfoSync()}`);
	}
}

async function preloadMarkdownParser(): Promise<void> {
	try {
		const {preloadMarkdownParserWasm} = await loadLazyModule(
			() => import('@app/features/messaging/utils/markdown/parser/MarkdownParserWasm'),
		);
		await preloadMarkdownParserWasm();
	} catch (error) {
		logger.warn('Failed to preload markdown parser:', error);
	}
}

function storageSessionAccount(account: Account | null): AppStorageSessionAccount | null {
	if (account === null) {
		return null;
	}
	if (account.instance === undefined) {
		throw new Error(`Authenticated account ${account.storageKey} has no instance runtime`);
	}
	return {accountKey: account.storageKey, userId: account.userId, token: account.token, instance: account.instance};
}

export async function runPasskeyBridge(side: DomainMigrationSide): Promise<void> {
	const hash = window.location.hash;
	const opensInOwnTab = window.history.length === 1;
	window.history.replaceState(null, '', PASSKEY_BRIDGE_PATH);
	const [{PasskeyBridgePage}] = await Promise.all([
		loadLazyModule(() => import('@app/features/auth/passkey_migration/PasskeyBridgePage')),
		initI18n(),
	]);
	mountRoot(
		<AppI18nProvider i18n={i18n}>
			<PasskeyBridgePage
				side={side}
				hash={hash}
				opensInOwnTab={opensInOwnTab}
				data-flx="index.passkey-bridge.passkey-bridge-page"
			/>
		</AppI18nProvider>,
		'index.passkey-bridge',
	);
}

async function probeSignedOutDomainMigration(): Promise<void> {
	try {
		const {probeSignedOutDeviceEnrollment} = await loadLazyModule(
			() => import('@app/features/app/domain_migration/DomainMigrationTrigger'),
		);
		probeSignedOutDeviceEnrollment();
	} catch (error) {
		logger.warn('Failed to start the signed-out domain migration probe:', error);
	}
}

async function activateSignedOutDocumentInstance(): Promise<void> {
	if (isDesktopLocalAppDocument()) {
		return;
	}
	try {
		const {default: RuntimeConfig} = await loadLazyModule(() => import('@app/features/app/state/RuntimeConfig'));
		if (RuntimeConfig.getSnapshotOrNull() !== null) {
			return;
		}
		const resolution = await RuntimeConfig.resolveEndpoint({
			input: getConfiguredBackendOrigin(),
			signal: AbortSignal.timeout(SIGNED_OUT_INSTANCE_DISCOVERY_TIMEOUT_MS),
		});
		if (RuntimeConfig.getSnapshotOrNull() === null) {
			RuntimeConfig.applySnapshot(resolution.snapshot);
		}
	} catch (error) {
		logger.warn('Failed to activate the instance this page belongs to:', error);
	}
}

async function prepareSignedOutFirstScreen(): Promise<void> {
	try {
		const {prepareSignedOutFirstScreen: prepare} = await loadLazyModule(
			() => import('@app/features/auth/flow/AuthFirstScreen'),
		);
		await prepare();
	} catch (error) {
		logger.warn('Failed to prepare the signed-out first screen:', error);
	}
}

async function loadAuthenticatedPreMountHelpers(): Promise<void> {
	const [
		{default: ChannelDisplayName},
		_channelFrecency,
		_geoIp,
		{default: Keybind},
		{default: NewDeviceMonitoring},
		{default: Notification},
	] = await Promise.all([
		loadLazyModule(() => import('@app/features/channel/state/ChannelDisplayName')),
		loadLazyModule(() => import('@app/features/channel/state/ChannelFrecency')),
		loadLazyModule(() => import('@app/features/app/state/GeoIP')),
		loadLazyModule(() => import('@app/features/input/state/InputKeybind')),
		loadLazyModule(() => import('@app/features/auth/state/NewDeviceMonitoring')),
		loadLazyModule(() => import('@app/features/ui/state/Notification')),
	]);
	ChannelDisplayName.setI18n(reactiveI18n);
	Keybind.setI18n(reactiveI18n);
	NewDeviceMonitoring.setI18n(reactiveI18n);
	Notification.setI18n(reactiveI18n);
}

function schedulePostMountBootstrap(isAuthenticated: boolean): void {
	const runAuthenticatedSetup = () => {
		void preloadMarkdownParser();
		void Promise.all([
			isAuthenticated ? Promise.resolve() : loadAuthenticatedPreMountHelpers(),
			loadLazyModule(() => import('@app/features/messaging/utils/markdown/EmojiProviderSetup')).then(
				({initializeEmojiParser}) => {
					initializeEmojiParser();
				},
			),
			loadLazyModule(() => import('@app/features/search/state/QuickSwitcher')).then(({default: QuickSwitcher}) => {
				QuickSwitcher.setI18n(reactiveI18n);
				QuickSwitcher.preloadModal();
			}),
		]);
	};
	const runDeferred = () => {
		installLocaleSwitchWatchdog();
		installSelfXssNotice();
		scheduleNonLatinScriptFaces();
		void preloadClientInfo();
		void logClientInfo();
		if (isAuthenticated) {
			runAuthenticatedSetup();
		} else {
			void loadLazyModule(() => import('@app/features/auth/state/Authentication')).then(
				({default: Authentication}) => {
					if (Authentication.isAuthenticated) {
						runAuthenticatedSetup();
						return;
					}
					void loadLazyModule(() => import('mobx')).then(({when}) => {
						void when(() => Authentication.isAuthenticated).then(runAuthenticatedSetup);
					});
				},
			);
		}
		void Promise.all([
			loadLazyModule(() => import('@app/features/user/state/StatusPage')).then(({default: StatusPage}) => {
				void StatusPage.checkIncidents();
				StatusPage.startPolling();
			}),
			loadLazyModule(() => import('@app/features/platform/service_worker/Register')).then(({registerServiceWorker}) => {
				registerServiceWorker();
			}),
		]);
	};
	window.setTimeout(runDeferred, isAuthenticated ? 0 : 250);
}

async function bootstrapApp(
	storageBootstrap: AppStorageBootstrapHandle,
	i18nReady: Promise<unknown>,
	loadingOverlay: SyncLoadingController,
): Promise<void> {
	loadingOverlay.setStage(0, 'Loading core modules');
	const [
		{App},
		{setupHttp},
		{default: CaptchaInterceptor},
		{default: Accounts},
		_runtimeConfig,
		{installMigratedDeviceRemap},
		{migrateThemeProfiles},
	] = await Promise.all([
		loadLazyModule(() => import(/* webpackChunkName: "boot-app" */ '@app/app/App')),
		loadLazyModule(() => import('@app/app/SetupHttp')),
		loadLazyModule(() => import('@app/features/auth/altcha/CaptchaInterceptor')),
		loadLazyModule(() => import('@app/features/auth/state/Accounts')),
		loadLazyModule(() => import('@app/features/app/state/RuntimeConfig')),
		loadLazyModule(() => import('@app/features/app/domain_migration/DomainMigrationDeviceRemap')),
		loadLazyModule(() => import('@app/features/theme/state/ThemeProfileMigration')),
	]);
	loadingOverlay.setStage(1, 'Restoring session & language');
	await Promise.all([Accounts.bootstrap(), installMigratedDeviceRemap(), i18nReady]);
	CaptchaInterceptor.setI18n(reactiveI18n);
	await storageBootstrap.finalizeAfterSessionResolution(storageSessionAccount(Accounts.currentAccount));
	loadingOverlay.setStage(2, 'Preparing workspace');
	const isSignedOut = Accounts.currentAccount === null;
	const sessionHelpersPromise = isSignedOut ? Promise.resolve() : loadAuthenticatedPreMountHelpers();
	await Promise.all([
		migrateThemeProfiles(Accounts.orderedAccounts.map((account) => account.storageKey)),
		sessionHelpersPromise,
		isSignedOut
			? Promise.all([activateSignedOutDocumentInstance(), prepareSignedOutFirstScreen()])
			: Promise.resolve(),
	]);
	if (Accounts.currentUserId === null) {
		void probeSignedOutDomainMigration();
	}
	loadingOverlay.setStage(3, 'Launching SYNC');
	setupHttp();
	mountRoot(<App data-flx="index.bootstrap.app" />, 'index.bootstrap');
	schedulePostMountBootstrap(!isSignedOut);
	loadingOverlay.finish();
}

export async function runApp(storageBootstrap: AppStorageBootstrapHandle): Promise<void> {
	const loadingOverlay = mountSyncLoadingOverlay(4, 'Starting SYNC');
	try {
		const i18nReady = initI18n();
		await bootstrapApp(storageBootstrap, i18nReady, loadingOverlay);
	} catch (error) {
		loadingOverlay.finish({immediate: true});
		throw error;
	}
}
