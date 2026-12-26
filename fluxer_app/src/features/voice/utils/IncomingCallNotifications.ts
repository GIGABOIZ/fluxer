// SPDX-License-Identifier: AGPL-3.0-or-later

import {dismissNativeIncomingCall, notifyNativeIncomingCall} from '@app/features/platform/SyncNativeBridge';
import {Logger} from '@app/features/platform/utils/AppLogger';
import {registerPushSubscription} from '@app/features/platform/push/PushSubscriptionService';
import * as SoundUtils from '@app/features/notification/utils/SoundUtils';
import Sound from '@app/features/ui/state/Sound';
import {unlockSharedVoiceAudioContext} from '@app/features/voice/engine/VoiceSharedAudioContext';

const logger = new Logger('IncomingCallNotifications');

const CALL_NOTIFICATION_CHANNEL = 'sync-call-notifications';
const NOTIFIED_CALL_STORAGE_PREFIX = 'sync:call_notified:';
const OUTGOING_CALL_STORAGE_PREFIX = 'sync:call_outgoing:';
const DISMISS_ACTION_STORAGE_KEY = 'sync:call_dismiss_action';
const CLAIM_TTL_MS = 60_000;
const OUTGOING_TTL_MS = 90_000;

export interface IncomingCallNotificationParams {
	channelId: string;
	messageId?: string | null;
	callerName: string;
	iconUrl?: string | null;
}

export type CallNotificationTabMessage =
	| {type: 'call-dismiss'; channelId: string; messageId?: string | null; timestamp: number}
	| {type: 'call-outgoing-started'; channelId: string; timestamp: number};

const activeWindowNotifications = new Map<string, Notification>();
const locallyNotifiedKeys = new Set<string>();
const locallyNotifiedMissedKeys = new Set<string>();
const outgoingCallDeadlines = new Map<string, number>();

let broadcastChannel: BroadcastChannel | null = null;
const tabEventListeners = new Set<(message: CallNotificationTabMessage) => void>();
let tabBridgeInitialized = false;

function buildCallKey(channelId: string, messageId?: string | null): string {
	return `${channelId}:${messageId || 'active'}`;
}

export function buildCallNotificationTag(channelId: string, messageId?: string | null): string {
	return `call:${buildCallKey(channelId, messageId)}`;
}

function getBroadcastChannel(): BroadcastChannel | null {
	if (typeof BroadcastChannel === 'undefined') return null;
	if (!broadcastChannel) {
		try {
			broadcastChannel = new BroadcastChannel(CALL_NOTIFICATION_CHANNEL);
		} catch {
			return null;
		}
	}
	return broadcastChannel;
}

function emitToLocalListeners(message: CallNotificationTabMessage): void {
	if (message.type === 'call-outgoing-started') {
		outgoingCallDeadlines.set(message.channelId, message.timestamp + OUTGOING_TTL_MS);
	} else if (message.type === 'call-dismiss') {
		Sound.stopIncomingRing();
		void closeBrowserCallNotifications(message.channelId, message.messageId);
	}
	for (const listener of tabEventListeners) {
		try {
			listener(message);
		} catch (error) {
			logger.debug('Call notification tab listener threw', {error});
		}
	}
}

function ensureTabBridgeInitialized(): void {
	if (tabBridgeInitialized || typeof window === 'undefined') return;
	tabBridgeInitialized = true;

	const channel = getBroadcastChannel();
	if (channel) {
		channel.addEventListener('message', (event: MessageEvent<unknown>) => {
			const msg = event.data as CallNotificationTabMessage | null;
			if (!msg || typeof msg.type !== 'string') return;
			emitToLocalListeners(msg);
		});
	}

	window.addEventListener('storage', (event: StorageEvent) => {
		if (!event.newValue) return;
		if (event.key === DISMISS_ACTION_STORAGE_KEY) {
			try {
				const parsed = JSON.parse(event.newValue) as CallNotificationTabMessage;
				if (parsed && parsed.type === 'call-dismiss') {
					emitToLocalListeners(parsed);
				}
			} catch {
				// Ignore malformed cross-tab storage payloads
			}
			return;
		}
		if (event.key?.startsWith(OUTGOING_CALL_STORAGE_PREFIX)) {
			const channelId = event.key.slice(OUTGOING_CALL_STORAGE_PREFIX.length);
			const ts = Number(event.newValue);
			if (channelId && Number.isFinite(ts)) {
				emitToLocalListeners({type: 'call-outgoing-started', channelId, timestamp: ts});
			}
		}
	});
}

function postTabMessage(message: CallNotificationTabMessage): void {
	ensureTabBridgeInitialized();
	try {
		getBroadcastChannel()?.postMessage(message);
	} catch {
		// Ignore BroadcastChannel send failures
	}
	try {
		if (message.type === 'call-dismiss') {
			window.localStorage.setItem(DISMISS_ACTION_STORAGE_KEY, JSON.stringify(message));
		} else if (message.type === 'call-outgoing-started') {
			window.localStorage.setItem(`${OUTGOING_CALL_STORAGE_PREFIX}${message.channelId}`, String(message.timestamp));
		}
	} catch {
		// Ignore localStorage quota/private mode errors
	}
}

export function subscribeCallNotificationTabEvents(
	listener: (message: CallNotificationTabMessage) => void,
): () => void {
	ensureTabBridgeInitialized();
	tabEventListeners.add(listener);
	return () => {
		tabEventListeners.delete(listener);
	};
}

export function broadcastOutgoingCallStarted(channelId: string): void {
	if (!channelId) return;
	const timestamp = Date.now();
	outgoingCallDeadlines.set(channelId, timestamp + OUTGOING_TTL_MS);
	postTabMessage({type: 'call-outgoing-started', channelId, timestamp});
}

export function isOutgoingCallFromAnyTab(channelId: string): boolean {
	ensureTabBridgeInitialized();
	const deadline = outgoingCallDeadlines.get(channelId);
	if (deadline && Date.now() < deadline) return true;
	try {
		const raw = window.localStorage.getItem(`${OUTGOING_CALL_STORAGE_PREFIX}${channelId}`);
		if (!raw) return false;
		const ts = Number(raw);
		return Number.isFinite(ts) && Date.now() - ts < OUTGOING_TTL_MS;
	} catch {
		return false;
	}
}

export function isTabInBackground(): boolean {
	if (typeof document === 'undefined') return false;
	return document.hidden || !document.hasFocus();
}

export function getBrowserNotificationPermission(): NotificationPermission | 'unsupported' {
	if (typeof Notification === 'undefined') return 'unsupported';
	return Notification.permission;
}

export async function requestCallNotificationPermissions(): Promise<NotificationPermission | 'unsupported'> {
	await Promise.allSettled([
		SoundUtils.acquireOutputAudioContext(),
		unlockSharedVoiceAudioContext(),
	]);
	if (typeof Notification === 'undefined') return 'unsupported';
	try {
		const permission =
			Notification.permission === 'granted' ? 'granted' : await Notification.requestPermission();
		if (permission === 'granted') {
			void registerPushSubscription();
		}
		return permission;
	} catch (error) {
		logger.debug('Notification permission request failed', {error});
		return Notification.permission;
	}
}

function tryClaimCrossTabNotification(key: string): boolean {
	if (locallyNotifiedKeys.has(key)) return false;
	const now = Date.now();
	const storageKey = `${NOTIFIED_CALL_STORAGE_PREFIX}${key}`;
	try {
		const existing = window.localStorage.getItem(storageKey);
		if (existing) {
			const ts = Number(existing);
			if (Number.isFinite(ts) && now - ts < CLAIM_TTL_MS) {
				return false;
			}
		}
		window.localStorage.setItem(storageKey, String(now));
	} catch {
		// Fall back to per-tab deduplication
	}
	locallyNotifiedKeys.add(key);
	return true;
}

function releaseCrossTabNotificationClaim(key: string): void {
	locallyNotifiedKeys.delete(key);
	try {
		window.localStorage.removeItem(`${NOTIFIED_CALL_STORAGE_PREFIX}${key}`);
	} catch {
		// Ignore localStorage failures
	}
}

export async function closeBrowserCallNotifications(channelId: string, messageId?: string | null): Promise<void> {
	const prefix = `call:${channelId}:`;
	const exactTag = messageId ? buildCallNotificationTag(channelId, messageId) : null;

	for (const [key, notification] of Array.from(activeWindowNotifications.entries())) {
		if (exactTag ? key === exactTag : key.startsWith(prefix)) {
			try {
				notification.close();
			} catch {
				// Ignore Notification.close errors
			}
			activeWindowNotifications.delete(key);
		}
	}

	if (exactTag) {
		releaseCrossTabNotificationClaim(buildCallKey(channelId, messageId));
	} else {
		for (const key of Array.from(locallyNotifiedKeys.values())) {
			if (key.startsWith(`${channelId}:`)) {
				releaseCrossTabNotificationClaim(key);
			}
		}
	}

	if (typeof navigator !== 'undefined' && typeof navigator.serviceWorker !== 'undefined') {
		try {
			const registration = await navigator.serviceWorker.getRegistration();
			if (registration && typeof registration.getNotifications === 'function') {
				const shown = await registration.getNotifications();
				for (const item of shown) {
					if (exactTag ? item.tag === exactTag : item.tag?.startsWith(prefix)) {
						item.close();
					}
				}
			}
		} catch (error) {
			logger.debug('Failed to close service-worker call notifications', {channelId, error});
		}
	}
}

export function broadcastCallDismiss(channelId: string, messageId?: string | null): void {
	Sound.stopIncomingRing();
	dismissNativeIncomingCall();
	void closeBrowserCallNotifications(channelId, messageId);
	postTabMessage({type: 'call-dismiss', channelId, messageId, timestamp: Date.now()});
}

async function showNotificationViaSwOrWindow(params: {
	title: string;
	body: string;
	tag: string;
	iconUrl?: string | null;
	requireInteraction: boolean;
	channelId: string;
	messageId?: string | null;
	includeCallActions: boolean;
}): Promise<boolean> {
	if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return false;

	const url = `/channels/@me/${params.channelId}`;
	const data = {
		type: params.includeCallActions ? 'call' : 'missed_call',
		channel_id: params.channelId,
		message_id: params.messageId ?? null,
		url,
		tag: params.tag,
	};

	if (typeof navigator !== 'undefined' && typeof navigator.serviceWorker !== 'undefined') {
		try {
			const registration = await navigator.serviceWorker.getRegistration();
			if (registration && registration.active) {
				if (typeof registration.getNotifications === 'function') {
					const existing = await registration.getNotifications({tag: params.tag});
					if (params.includeCallActions && existing.length > 0) {
						return true;
					}
				}
				const options: NotificationOptions & {
					actions?: Array<{action: string; title: string}>;
					renotify?: boolean;
				} = {
					body: params.body,
					tag: params.tag,
					renotify: true,
					requireInteraction: params.requireInteraction,
					data,
					...(params.iconUrl ? {icon: params.iconUrl} : {}),
					...(params.includeCallActions
						? {
								actions: [
									{action: 'accept', title: 'Accept'},
									{action: 'decline', title: 'Decline'},
								],
							}
						: {}),
				};
				await registration.showNotification(params.title, options);
				return true;
			}
		} catch (error) {
			logger.debug('SW call notification failed; falling back to window Notification', {error});
		}
	}

	try {
		const existingWin = activeWindowNotifications.get(params.tag);
		if (params.includeCallActions && existingWin) {
			return true;
		}
		const notification = new Notification(params.title, {
			body: params.body,
			tag: params.tag,
			requireInteraction: params.requireInteraction,
			...(params.iconUrl ? {icon: params.iconUrl} : {}),
		});
		notification.addEventListener('click', (event) => {
			event.preventDefault();
			try {
				window.focus();
			} catch {}
			notification.close();
			activeWindowNotifications.delete(params.tag);
		});
		notification.addEventListener('close', () => {
			activeWindowNotifications.delete(params.tag);
		});
		activeWindowNotifications.set(params.tag, notification);
		return true;
	} catch (error) {
		logger.debug('Window Notification failed for call', {error});
		return false;
	}
}

export async function notifyIncomingCallBackground(params: IncomingCallNotificationParams): Promise<boolean> {
	const callKey = buildCallKey(params.channelId, params.messageId);
	if (!isTabInBackground()) {
		dismissNativeIncomingCall();
		return false;
	}
	if (
		notifyNativeIncomingCall({
			channelId: params.channelId,
			callerName: params.callerName || 'Someone',
		})
	) {
		return true;
	}
	if (!tryClaimCrossTabNotification(callKey)) return false;

	const shown = await showNotificationViaSwOrWindow({
		title: `Incoming call from ${params.callerName || 'Someone'}`,
		body: 'Click to answer or decline in SYNC',
		tag: buildCallNotificationTag(params.channelId, params.messageId),
		iconUrl: params.iconUrl,
		requireInteraction: true,
		channelId: params.channelId,
		messageId: params.messageId,
		includeCallActions: true,
	});
	if (!shown) {
		releaseCrossTabNotificationClaim(callKey);
	}
	return shown;
}

export async function notifyMissedCall(params: IncomingCallNotificationParams): Promise<boolean> {
	const key = buildCallKey(params.channelId, params.messageId);
	await closeBrowserCallNotifications(params.channelId, params.messageId);
	if (locallyNotifiedMissedKeys.has(key)) return false;
	locallyNotifiedMissedKeys.add(key);

	if (!isTabInBackground()) return false;
	return showNotificationViaSwOrWindow({
		title: `Missed call from ${params.callerName || 'Someone'}`,
		body: 'Open SYNC to call back',
		tag: `missed-call:${key}`,
		iconUrl: params.iconUrl,
		requireInteraction: false,
		channelId: params.channelId,
		messageId: params.messageId,
		includeCallActions: false,
	});
}
