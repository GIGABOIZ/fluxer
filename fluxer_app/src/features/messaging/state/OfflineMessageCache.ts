// SPDX-License-Identifier: AGPL-3.0-or-later

import type {Message as WireMessage} from '@fluxer/schema/src/domains/message/MessageResponseSchemas';

const DB_NAME = 'sync_offline_messages_v1';
const DB_VERSION = 1;
const STORE_NAME = 'channel_messages';
const MAX_MESSAGES_PER_CHANNEL = 100;
const MAX_CHANNELS_PER_USER = 60;

interface CachedChannelRecord {
	key: string;
	userId: string;
	channelId: string;
	updatedAt: number;
	messages: Array<WireMessage>;
}

let dbPromise: Promise<IDBDatabase | null> | null = null;

function isIndexedDbAvailable(): boolean {
	return typeof window !== 'undefined' && typeof window.indexedDB !== 'undefined';
}

function recordKey(userId: string, channelId: string): string {
	return `${userId}::${channelId}`;
}

function compareSnowflakeAsc(a: string, b: string): number {
	if (a === b) return 0;
	if (a.length !== b.length) return a.length - b.length;
	return a < b ? -1 : 1;
}

function openDb(): Promise<IDBDatabase | null> {
	if (!isIndexedDbAvailable()) {
		return Promise.resolve(null);
	}
	if (dbPromise) {
		return dbPromise;
	}
	dbPromise = new Promise<IDBDatabase | null>((resolve) => {
		try {
			const req = window.indexedDB.open(DB_NAME, DB_VERSION);
			req.onupgradeneeded = () => {
				const db = req.result;
				if (!db.objectStoreNames.contains(STORE_NAME)) {
					const store = db.createObjectStore(STORE_NAME, {keyPath: 'key'});
					store.createIndex('by_user', 'userId', {unique: false});
					store.createIndex('by_user_updated', ['userId', 'updatedAt'], {unique: false});
				}
			};
			req.onsuccess = () => {
				resolve(req.result);
			};
			req.onerror = () => {
				dbPromise = null;
				resolve(null);
			};
			req.onblocked = () => {
				resolve(null);
			};
		} catch {
			dbPromise = null;
			resolve(null);
		}
	});
	return dbPromise;
}

function sanitizeWireMessage(msg: WireMessage): WireMessage {
	// Ensure message is cleanly structured-cloneable without MobX proxies or non-cloneable fields.
	return JSON.parse(JSON.stringify(msg)) as WireMessage;
}

function mergeDedupeSort(existing: ReadonlyArray<WireMessage>, incoming: ReadonlyArray<WireMessage>): Array<WireMessage> {
	const map = new Map<string, WireMessage>();
	for (const m of existing) {
		if (m?.id) map.set(m.id, m);
	}
	for (const m of incoming) {
		if (m?.id) map.set(m.id, m);
	}
	const sorted = Array.from(map.values()).sort((a, b) => compareSnowflakeAsc(a.id, b.id));
	return sorted.length > MAX_MESSAGES_PER_CHANNEL ? sorted.slice(sorted.length - MAX_MESSAGES_PER_CHANNEL) : sorted;
}

async function pruneUserChannels(db: IDBDatabase, userId: string): Promise<void> {
	try {
		await new Promise<void>((resolve) => {
			const tx = db.transaction(STORE_NAME, 'readwrite');
			const store = tx.objectStore(STORE_NAME);
			const index = store.index('by_user_updated');
			const range = IDBKeyRange.bound([userId, 0], [userId, Number.MAX_SAFE_INTEGER]);
			const req = index.getAllKeys(range);
			req.onsuccess = () => {
				const keys = req.result;
				if (keys.length > MAX_CHANNELS_PER_USER) {
					const toRemove = keys.slice(0, keys.length - MAX_CHANNELS_PER_USER);
					for (const k of toRemove) {
						store.delete(k);
					}
				}
			};
			tx.oncomplete = () => resolve();
			tx.onerror = () => resolve();
			tx.onabort = () => resolve();
		});
	} catch {}
}

class OfflineMessageCache {
	async getChannelMessages(userId: string | null | undefined, channelId: string): Promise<Array<WireMessage>> {
		if (!userId || !channelId) return [];
		const db = await openDb();
		if (!db) return [];
		try {
			return await new Promise<Array<WireMessage>>((resolve) => {
				const tx = db.transaction(STORE_NAME, 'readonly');
				const store = tx.objectStore(STORE_NAME);
				const req = store.get(recordKey(userId, channelId));
				req.onsuccess = () => {
					const record = req.result as CachedChannelRecord | undefined;
					if (!record || record.userId !== userId || !Array.isArray(record.messages)) {
						resolve([]);
						return;
					}
					resolve([...record.messages].sort((a, b) => compareSnowflakeAsc(a.id, b.id)));
				};
				req.onerror = () => resolve([]);
			});
		} catch {
			return [];
		}
	}

	async saveChannelMessages(
		userId: string | null | undefined,
		channelId: string,
		incoming: ReadonlyArray<WireMessage>,
	): Promise<void> {
		if (!userId || !channelId || incoming.length === 0) return;
		const db = await openDb();
		if (!db) return;
		try {
			const safeIncoming = incoming.map(sanitizeWireMessage);
			const existing = await this.getChannelMessages(userId, channelId);
			const merged = mergeDedupeSort(existing, safeIncoming);
			const record: CachedChannelRecord = {
				key: recordKey(userId, channelId),
				userId,
				channelId,
				updatedAt: Date.now(),
				messages: merged,
			};
			await new Promise<void>((resolve) => {
				const tx = db.transaction(STORE_NAME, 'readwrite');
				tx.objectStore(STORE_NAME).put(record);
				tx.oncomplete = () => resolve();
				tx.onerror = () => resolve();
				tx.onabort = () => resolve();
			});
			void pruneUserChannels(db, userId);
		} catch {}
	}

	async appendMessage(
		userId: string | null | undefined,
		channelId: string,
		message: WireMessage,
	): Promise<void> {
		if (!userId || !channelId || !message?.id) return;
		await this.saveChannelMessages(userId, channelId, [message]);
	}

	async deleteMessage(userId: string | null | undefined, channelId: string, messageId: string): Promise<void> {
		if (!userId || !channelId || !messageId) return;
		const db = await openDb();
		if (!db) return;
		try {
			const existing = await this.getChannelMessages(userId, channelId);
			if (existing.length === 0) return;
			const filtered = existing.filter((m) => m.id !== messageId);
			if (filtered.length === existing.length) return;
			const record: CachedChannelRecord = {
				key: recordKey(userId, channelId),
				userId,
				channelId,
				updatedAt: Date.now(),
				messages: filtered,
			};
			await new Promise<void>((resolve) => {
				const tx = db.transaction(STORE_NAME, 'readwrite');
				tx.objectStore(STORE_NAME).put(record);
				tx.oncomplete = () => resolve();
				tx.onerror = () => resolve();
				tx.onabort = () => resolve();
			});
		} catch {}
	}

	async clearForUser(userId: string | null | undefined): Promise<void> {
		if (!userId) return;
		const db = await openDb();
		if (!db) return;
		try {
			await new Promise<void>((resolve) => {
				const tx = db.transaction(STORE_NAME, 'readwrite');
				const store = tx.objectStore(STORE_NAME);
				const index = store.index('by_user');
				const req = index.getAllKeys(IDBKeyRange.only(userId));
				req.onsuccess = () => {
					for (const key of req.result) {
						store.delete(key);
					}
				};
				tx.oncomplete = () => resolve();
				tx.onerror = () => resolve();
				tx.onabort = () => resolve();
			});
		} catch {}
	}

	async clearAll(): Promise<void> {
		const db = await openDb();
		if (!db) return;
		try {
			await new Promise<void>((resolve) => {
				const tx = db.transaction(STORE_NAME, 'readwrite');
				tx.objectStore(STORE_NAME).clear();
				tx.oncomplete = () => resolve();
				tx.onerror = () => resolve();
				tx.onabort = () => resolve();
			});
		} catch {}
	}
}

export default new OfflineMessageCache();
