// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * Unified native platform bridge for SYNC across:
 *  - Windows Desktop (Electron preload: window.syncDesktop)
 *  - Android APK (Capacitor 7 Java plugin: window.Capacitor.Plugins.SyncNative)
 *  - Web fallback (no-op / navigator.vibrate where supported)
 *
 * Zero external npm dependencies and zero fabricated telemetry.
 */

export interface SyncDisplayInfo {
	refreshRate: number;
	supportedRefreshRates?: ReadonlyArray<number>;
	width: number;
	height: number;
	scaleFactor?: number;
	source: 'windows-electron' | 'android-native' | 'web';
}

export interface SyncNativeCallActionEvent {
	action: 'accept' | 'decline' | 'mute' | 'end' | 'return';
	callId: string;
	muted?: boolean;
}

interface ElectronSyncDesktopBridge {
	isDesktop: boolean;
	platform: string;
	getDisplayInfo?: () => Promise<{
		primaryRefreshRate: number;
		scaleFactor: number;
		width: number;
		height: number;
		displays: ReadonlyArray<{displayFrequency: number}>;
	}>;
	isWindowActive?: () => Promise<boolean>;
	setCallState?: (payload: {active: boolean; muted?: boolean; label?: string}) => void;
	notify?: (payload: {id?: string; title: string; body: string; path?: string; silent?: boolean}) => void;
	showIncomingCall?: (payload: {channelId: string; callerName: string}) => void;
	dismissIncomingCall?: () => void;
	onCallAction?: (cb: (payload: {channelId?: string; action?: string}) => void) => () => void;
	onWindowVisibility?: (cb: (payload: {active: boolean}) => void) => () => void;
}

interface CapacitorSyncNativePlugin {
	onCallStart: (args: {callId: string; callerName: string; isVideo?: boolean; muted?: boolean}) => Promise<void>;
	onIncomingCall: (args: {callId: string; callerName: string; isVideo?: boolean}) => Promise<void>;
	onSpeakingChange: (args: {speaking: boolean; speakerName?: string}) => Promise<void>;
	onCallMute: (args: {muted: boolean}) => Promise<void>;
	onCallDurationUpdate: (args: {seconds: number}) => Promise<void>;
	onCallEnd: (args: {callId?: string}) => Promise<void>;
	getDisplayInfo: () => Promise<{
		refreshRate: number;
		supportedRefreshRates: ReadonlyArray<number>;
		width: number;
		height: number;
		sdkInt: number;
	}>;
	hapticImpact: (args: {style: 'light' | 'medium' | 'heavy'}) => Promise<void>;
	showNativeNotification: (args: {
		id?: string;
		title: string;
		body: string;
		channelId?: string;
		path?: string;
	}) => Promise<void>;
	addListener?: (
		eventName: 'callAction' | 'backPressed',
		cb: (data: Record<string, unknown>) => void,
	) =>
		| {remove: () => Promise<void> | void}
		| Promise<{remove: () => Promise<void> | void}>;
}

function getDesktopBridge(): ElectronSyncDesktopBridge | null {
	if (typeof window === 'undefined') return null;
	const bridge = (window as unknown as {syncDesktop?: ElectronSyncDesktopBridge}).syncDesktop;
	return bridge && bridge.isDesktop ? bridge : null;
}

function getAndroidNativePlugin(): CapacitorSyncNativePlugin | null {
	if (typeof window === 'undefined') return null;
	const cap = (window as unknown as {Capacitor?: {Plugins?: {SyncNative?: CapacitorSyncNativePlugin}}}).Capacitor;
	return cap?.Plugins?.SyncNative ?? null;
}

export function hasSyncNativeDesktop(): boolean {
	return getDesktopBridge() !== null;
}

export function hasSyncNativeAndroid(): boolean {
	return getAndroidNativePlugin() !== null;
}

export function syncHaptic(style: 'light' | 'medium' | 'heavy' = 'light'): void {
	const android = getAndroidNativePlugin();
	if (android?.hapticImpact) {
		void android.hapticImpact({style}).catch(() => {});
		return;
	}
	try {
		const ms = style === 'heavy' ? 24 : style === 'medium' ? 16 : 10;
		navigator.vibrate?.(ms);
	} catch {
		// Haptics optional
	}
}

export function notifyNativeMessage(payload: {
	id?: string;
	title: string;
	body: string;
	path?: string;
	isMention?: boolean;
	silent?: boolean;
}): boolean {
	const desktop = getDesktopBridge();
	if (desktop?.notify) {
		desktop.notify({
			id: payload.id,
			title: payload.title,
			body: payload.body,
			path: payload.path,
			silent: payload.silent,
		});
		return true;
	}
	const android = getAndroidNativePlugin();
	if (android?.showNativeNotification) {
		void android
			.showNativeNotification({
				id: payload.id,
				title: payload.title,
				body: payload.body,
				channelId: payload.isMention ? 'sync_mentions' : 'sync_messages',
				path: payload.path ?? '/channels/@me',
			})
			.catch(() => {});
		return true;
	}
	return false;
}

export function subscribeDesktopWindowVisibility(cb: (active: boolean) => void): () => void {
	const desktop = getDesktopBridge();
	if (!desktop?.onWindowVisibility) {
		return () => {};
	}
	return desktop.onWindowVisibility((payload) => {
		cb(Boolean(payload?.active));
	});
}

export async function getDesktopWindowActive(): Promise<boolean> {
	const desktop = getDesktopBridge();
	if (!desktop?.isWindowActive) {
		if (typeof document === 'undefined') return true;
		return !document.hidden && (typeof document.hasFocus !== 'function' || document.hasFocus());
	}
	try {
		return await desktop.isWindowActive();
	} catch {
		return !document.hidden && (typeof document.hasFocus !== 'function' || document.hasFocus());
	}
}

export function notifyNativeIncomingCall(payload: {
	channelId: string;
	callerName: string;
	isVideo?: boolean;
}): boolean {
	const desktop = getDesktopBridge();
	if (desktop?.showIncomingCall) {
		desktop.showIncomingCall({channelId: payload.channelId, callerName: payload.callerName});
		return true;
	}
	const android = getAndroidNativePlugin();
	if (android?.onIncomingCall) {
		void android
			.onIncomingCall({
				callId: payload.channelId,
				callerName: payload.callerName,
				isVideo: payload.isVideo ?? false,
			})
			.catch(() => {});
		return true;
	}
	return false;
}

export function dismissNativeIncomingCall(): void {
	const desktop = getDesktopBridge();
	if (desktop?.dismissIncomingCall) {
		desktop.dismissIncomingCall();
	}
}

export function syncNativeCallStart(payload: {
	callId: string;
	callerName: string;
	isVideo?: boolean;
	muted?: boolean;
}): void {
	const desktop = getDesktopBridge();
	if (desktop?.setCallState) {
		desktop.setCallState({active: true, muted: payload.muted, label: payload.callerName});
	}
	const android = getAndroidNativePlugin();
	if (android?.onCallStart) {
		void android.onCallStart(payload).catch(() => {});
	}
}

export function syncNativeCallMute(muted: boolean, label?: string): void {
	const desktop = getDesktopBridge();
	if (desktop?.setCallState) {
		desktop.setCallState({active: true, muted, label});
	}
	const android = getAndroidNativePlugin();
	if (android?.onCallMute) {
		void android.onCallMute({muted}).catch(() => {});
	}
}

export function syncNativeSpeakingChange(speaking: boolean, speakerName?: string): void {
	const android = getAndroidNativePlugin();
	if (android?.onSpeakingChange) {
		void android.onSpeakingChange({speaking, speakerName}).catch(() => {});
	}
}

export function syncNativeCallEnd(callId?: string): void {
	const desktop = getDesktopBridge();
	if (desktop?.setCallState) {
		desktop.setCallState({active: false});
	}
	const android = getAndroidNativePlugin();
	if (android?.onCallEnd) {
		void android.onCallEnd({callId}).catch(() => {});
	}
}

export function subscribeNativeCallActions(cb: (event: SyncNativeCallActionEvent) => void): () => void {
	const unsubscribers: Array<() => void> = [];
	const desktop = getDesktopBridge();
	if (desktop?.onCallAction) {
		unsubscribers.push(
			desktop.onCallAction((payload) => {
				if (payload?.action === 'accept' || payload?.action === 'decline') {
					cb({action: payload.action, callId: String(payload.channelId ?? '')});
				}
			}),
		);
	}
	const android = getAndroidNativePlugin();
	if (android?.addListener) {
		let disposed = false;
		let handle: {remove: () => Promise<void> | void} | null = null;
		const cleanupHandle = (h: {remove: () => Promise<void> | void} | null | undefined) => {
			if (!h || typeof h.remove !== 'function') return;
			try {
				void Promise.resolve(h.remove()).catch(() => {});
			} catch {
				// Ignore listener teardown errors
			}
		};
		try {
			const maybeHandle = android.addListener('callAction', (data) => {
				const action = String(data.action ?? '');
				if (action === 'accept' || action === 'decline' || action === 'mute' || action === 'end' || action === 'return') {
					cb({
						action,
						callId: String(data.callId ?? ''),
						muted: typeof data.muted === 'boolean' ? data.muted : undefined,
					});
				}
			});
			void Promise.resolve(maybeHandle)
				.then((h) => {
					if (disposed) {
						cleanupHandle(h);
					} else {
						handle = h;
					}
				})
				.catch(() => {});
		} catch {
			// Ignore unavailable native listener registration
		}
		unsubscribers.push(() => {
			disposed = true;
			cleanupHandle(handle);
			handle = null;
		});
	}
	return () => {
		for (const unsub of unsubscribers) {
			unsub();
		}
	};
}

export async function getRealDisplayInfo(): Promise<SyncDisplayInfo> {
	const desktop = getDesktopBridge();
	if (desktop?.getDisplayInfo) {
		const info = await desktop.getDisplayInfo();
		return {
			refreshRate: info.primaryRefreshRate,
			supportedRefreshRates: info.displays.map((d) => d.displayFrequency),
			width: info.width,
			height: info.height,
			scaleFactor: info.scaleFactor,
			source: 'windows-electron',
		};
	}
	const android = getAndroidNativePlugin();
	if (android?.getDisplayInfo) {
		const info = await android.getDisplayInfo();
		return {
			refreshRate: info.refreshRate,
			supportedRefreshRates: info.supportedRefreshRates,
			width: info.width,
			height: info.height,
			source: 'android-native',
		};
	}
	return {
		refreshRate: 0,
		width: typeof window !== 'undefined' ? window.innerWidth : 0,
		height: typeof window !== 'undefined' ? window.innerHeight : 0,
		scaleFactor: typeof window !== 'undefined' ? window.devicePixelRatio : 1,
		source: 'web',
	};
}

