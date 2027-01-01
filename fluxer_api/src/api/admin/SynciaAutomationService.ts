// SPDX-License-Identifier: AGPL-3.0-or-later

import crypto from 'node:crypto';
import {
	FirebaseCasConflictError,
	getFirebaseTable,
	isFirebaseConfigured,
	putFirebaseTable,
} from '@app/api/database/FirebaseClient';
import {Logger} from '@app/api/Logger';

export const SYNCIA_AUTOMATION_TABLE = 'sync_syncia_automation';
const MAX_CAS_RETRIES = 8;
const MAX_BROADCASTS = 200;
const MAX_DELIVERIES_PER_BROADCAST = 2000;

export interface SynciaAttachment {
	url: string;
	label: string;
	kind: 'image' | 'file';
}

export interface SynciaPollOption {
	id: string;
	label: string;
}

export interface SynciaPollRecord {
	pollId: string;
	broadcastId: string;
	question: string;
	options: Array<SynciaPollOption>;
	multiSelect: boolean;
	closed: boolean;
	closesAt: string | null;
	votesByUser: Record<string, Array<string>>;
	createdAt: string;
}

export interface SynciaSentDelivery {
	userId: string;
	channelId: string;
	messageId: string;
}

export type SynciaBroadcastStatus = 'sent' | 'scheduled' | 'welcome_only' | 'cancelled' | 'deleted';

export interface SynciaAutomationBroadcast {
	broadcastId: string;
	idempotencyKey: string | null;
	status: SynciaBroadcastStatus;
	mode: 'all' | 'test' | 'scheduled' | 'welcome';
	content: string;
	gifUrl: string | null;
	attachments: Array<SynciaAttachment>;
	pollId: string | null;
	actorUserId: string;
	actorUsername: string;
	scheduledAt: string | null;
	sendToNewUsers: boolean;
	/** Timestamp floor: only accounts created at or after this ISO date receive it when sendToNewUsers is true. */
	welcomeActivatedAt: string | null;
	totalEligible: number;
	sentCount: number;
	skippedCount: number;
	failedCount: number;
	deliveries: Array<SynciaSentDelivery>;
	deletedAt: string | null;
	createdAt: string;
	sentAt: string | null;
}

export interface SynciaAutomationDoc {
	version: 1;
	broadcasts: Array<SynciaAutomationBroadcast>;
	pollsById: Record<string, SynciaPollRecord>;
	welcomeSentByUser: Record<string, Array<string>>;
}

export interface AutomationStoreAdapter {
	read(): Promise<{doc: SynciaAutomationDoc; etag: string | null}>;
	write(doc: SynciaAutomationDoc, etag: string | null): Promise<{etag: string | null}>;
}

function emptyDoc(): SynciaAutomationDoc {
	return {
		version: 1,
		broadcasts: [],
		pollsById: {},
		welcomeSentByUser: {},
	};
}

function parseDoc(rawJson: string | null): SynciaAutomationDoc {
	if (!rawJson) return emptyDoc();
	try {
		const p = JSON.parse(rawJson) as Partial<SynciaAutomationDoc>;
		return {
			version: 1,
			broadcasts: Array.isArray(p.broadcasts) ? p.broadcasts.slice(0, MAX_BROADCASTS) : [],
			pollsById: p.pollsById && typeof p.pollsById === 'object' ? p.pollsById : {},
			welcomeSentByUser:
				p.welcomeSentByUser && typeof p.welcomeSentByUser === 'object' ? p.welcomeSentByUser : {},
		};
	} catch (err) {
		Logger.warn({err}, '[Syncia Automation] Failed to parse sync_syncia_automation; resetting');
		return emptyDoc();
	}
}

const memStore = {doc: emptyDoc(), etag: 'mem-0'};

export const firebaseAutomationAdapter: AutomationStoreAdapter = {
	async read() {
		if (!isFirebaseConfigured()) {
			return {doc: structuredClone(memStore.doc), etag: memStore.etag};
		}
		const res = await getFirebaseTable(SYNCIA_AUTOMATION_TABLE);
		return {doc: parseDoc(res.rawJson), etag: res.etag};
	},
	async write(doc, etag) {
		if (!isFirebaseConfigured()) {
			if (etag !== null && etag !== memStore.etag) {
				throw new FirebaseCasConflictError('In-memory CAS conflict');
			}
			memStore.doc = structuredClone(doc);
			memStore.etag = `mem-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
			return {etag: memStore.etag};
		}
		return putFirebaseTable(SYNCIA_AUTOMATION_TABLE, JSON.stringify(doc), etag);
	},
};

let mutexChain: Promise<void> = Promise.resolve();
function withMutex<T>(fn: () => Promise<T>): Promise<T> {
	const next = mutexChain.then(fn, fn);
	mutexChain = next.then(
		() => undefined,
		() => undefined,
	);
	return next;
}

async function mutateAutomation<T>(
	adapter: AutomationStoreAdapter,
	mutator: (doc: SynciaAutomationDoc) => T | Promise<T>,
): Promise<T> {
	return withMutex(async () => {
		for (let attempt = 0; attempt < MAX_CAS_RETRIES; attempt += 1) {
			const {doc, etag} = await adapter.read();
			const result = await mutator(doc);
			try {
				await adapter.write(doc, etag);
				return result;
			} catch (err) {
				if (err instanceof FirebaseCasConflictError && attempt < MAX_CAS_RETRIES - 1) {
					continue;
				}
				throw err;
			}
		}
		throw new FirebaseCasConflictError('Exceeded CAS retries on sync_syncia_automation');
	});
}

// ===== SAFE URL & MEDIA VALIDATION =====

export function isSafeMediaUrl(raw: string | null | undefined): boolean {
	if (!raw) return false;
	const trimmed = raw.trim();
	if (!trimmed || trimmed.length > 1000) return false;
	if (trimmed.startsWith('/api/media/') || trimmed.startsWith('/media/')) return true;
	try {
		const u = new URL(trimmed);
		return u.protocol === 'https:' || u.protocol === 'http:';
	} catch {
		return false;
	}
}

export function sanitizeAttachments(raw: unknown): Array<SynciaAttachment> {
	if (!Array.isArray(raw)) return [];
	const out: Array<SynciaAttachment> = [];
	for (const item of raw) {
		if (!item || typeof item !== 'object') continue;
		const rec = item as Record<string, unknown>;
		const url = typeof rec.url === 'string' ? rec.url.trim() : '';
		if (!isSafeMediaUrl(url)) continue;
		const labelRaw = typeof rec.label === 'string' ? rec.label.trim() : '';
		const safeLabel = labelRaw.replace(/[|\[\]\r\n]/g, ' ').slice(0, 80) || 'Attachment';
		const kind: 'image' | 'file' = rec.kind === 'image' ? 'image' : 'file';
		out.push({url, label: safeLabel, kind});
		if (out.length >= 5) break;
	}
	return out;
}

// ===== TEMPLATE SHORTCUTS =====

export const SYNCIA_SHORTCUTS = [
	{token: '[username]', description: "Recipient's username"},
	{token: '[displayname]', description: "Recipient's display name"},
	{token: '[mention]', description: 'Mentions the recipient'},
	{token: '[userid]', description: "Recipient's account ID"},
	{token: '[date]', description: 'Current date (YYYY-MM-DD)'},
	{token: '[usercount]', description: 'Total SYNC users'},
	{token: '[servercount]', description: 'Total SYNC servers'},
] as const;

export function applySynciaShortcuts(
	template: string,
	ctx: {
		username: string;
		displayName?: string | null;
		userId: string;
		userCount?: number;
		serverCount?: number;
		date?: Date;
	},
): string {
	const d = ctx.date ?? new Date();
	const dateStr = d.toISOString().slice(0, 10);
	const display = (ctx.displayName?.trim() || ctx.username).trim();
	const map: Record<string, string> = {
		username: ctx.username,
		displayname: display,
		mention: `<@${ctx.userId}>`,
		userid: ctx.userId,
		date: dateStr,
		usercount: String(ctx.userCount ?? 0),
		servercount: String(ctx.serverCount ?? 0),
	};
	return template.replace(/\[(username|displayname|mention|userid|date|usercount|servercount)\]/gi, (_, key: string) => {
		return map[key.toLowerCase()] ?? '';
	});
}

export function composeSynciaRichMessage(params: {
	renderedText: string;
	gifUrl?: string | null;
	attachments?: Array<SynciaAttachment>;
	pollId?: string | null;
}): string {
	const parts: Array<string> = [];
	const body = params.renderedText.trim();
	if (body) parts.push(body);
	if (params.gifUrl && isSafeMediaUrl(params.gifUrl)) {
		parts.push(`[[SYNC_GIF:${params.gifUrl.trim()}]]`);
	}
	for (const att of params.attachments ?? []) {
		if (isSafeMediaUrl(att.url)) {
			parts.push(`[[SYNC_ATT:${att.kind}|${att.url}|${att.label}]]`);
		}
	}
	if (params.pollId) {
		parts.push(`[[SYNC_POLL:${params.pollId}]]`);
	}
	return parts.join('\n');
}

// ===== POLL TALLY & VOTING =====

export interface SynciaPollView {
	poll_id: string;
	broadcast_id: string;
	question: string;
	multi_select: boolean;
	closed: boolean;
	closes_at: string | null;
	total_voters: number;
	total_votes: number;
	options: Array<{id: string; label: string; votes: number; percentage: number}>;
	my_votes: Array<string>;
	created_at: string;
}

export function buildPollView(poll: SynciaPollRecord, viewerUserId?: string | null): SynciaPollView {
	const counts = new Map<string, number>();
	for (const opt of poll.options) counts.set(opt.id, 0);
	let totalVoters = 0;
	let totalVotes = 0;
	for (const chosen of Object.values(poll.votesByUser ?? {})) {
		if (!Array.isArray(chosen) || chosen.length === 0) continue;
		totalVoters += 1;
		for (const optId of chosen) {
			if (counts.has(optId)) {
				counts.set(optId, (counts.get(optId) ?? 0) + 1);
				totalVotes += 1;
			}
		}
	}
	const isExpired = Boolean(poll.closesAt && Date.now() > Date.parse(poll.closesAt));
	const denom = poll.multiSelect ? Math.max(1, totalVoters) : Math.max(1, totalVotes);
	return {
		poll_id: poll.pollId,
		broadcast_id: poll.broadcastId,
		question: poll.question,
		multi_select: poll.multiSelect,
		closed: poll.closed || isExpired,
		closes_at: poll.closesAt,
		total_voters: totalVoters,
		total_votes: totalVotes,
		options: poll.options.map((o) => {
			const v = counts.get(o.id) ?? 0;
			return {
				id: o.id,
				label: o.label,
				votes: v,
				percentage: totalVoters === 0 ? 0 : Math.round((v / denom) * 1000) / 10,
			};
		}),
		my_votes: viewerUserId ? [...(poll.votesByUser[viewerUserId] ?? [])] : [],
		created_at: poll.createdAt,
	};
}

export async function getSynciaPollView(
	pollId: string,
	viewerUserId?: string | null,
	adapter: AutomationStoreAdapter = firebaseAutomationAdapter,
): Promise<SynciaPollView | null> {
	const {doc} = await adapter.read();
	const poll = doc.pollsById[pollId];
	return poll ? buildPollView(poll, viewerUserId) : null;
}

export async function voteSynciaPoll(
	params: {pollId: string; userId: string; optionIds: Array<string>},
	adapter: AutomationStoreAdapter = firebaseAutomationAdapter,
): Promise<{ok: true; poll: SynciaPollView} | {ok: false; status: number; code: string; message: string}> {
	return mutateAutomation(adapter, (doc) => {
		const poll = doc.pollsById[params.pollId];
		if (!poll) return {ok: false as const, status: 404, code: 'UNKNOWN_POLL', message: 'Poll not found.'};
		const isExpired = Boolean(poll.closesAt && Date.now() > Date.parse(poll.closesAt));
		if (poll.closed || isExpired) {
			return {ok: false as const, status: 409, code: 'POLL_CLOSED', message: 'This poll is closed.'};
		}
		const validIds = new Set(poll.options.map((o) => o.id));
		const uniqueChosen = Array.from(new Set(params.optionIds.filter((id) => validIds.has(id))));
		if (!poll.multiSelect && uniqueChosen.length > 1) {
			return {
				ok: false as const,
				status: 400,
				code: 'SINGLE_CHOICE_ONLY',
				message: 'Select only one option for this poll.',
			};
		}
		if (uniqueChosen.length === 0) {
			delete poll.votesByUser[params.userId];
		} else {
			poll.votesByUser[params.userId] = uniqueChosen;
		}
		return {ok: true as const, poll: buildPollView(poll, params.userId)};
	});
}

export async function listAllSynciaPolls(
	adapter: AutomationStoreAdapter = firebaseAutomationAdapter,
): Promise<Array<SynciaPollView>> {
	const {doc} = await adapter.read();
	return Object.values(doc.pollsById)
		.sort((a, b) => (Date.parse(b.createdAt) || 0) - (Date.parse(a.createdAt) || 0))
		.map((p) => buildPollView(p, null));
}

export async function setSynciaPollClosed(
	pollId: string,
	closed: boolean,
	adapter: AutomationStoreAdapter = firebaseAutomationAdapter,
): Promise<{ok: true; poll: SynciaPollView} | {ok: false; status: number; message: string}> {
	return mutateAutomation(adapter, (doc) => {
		const poll = doc.pollsById[pollId];
		if (!poll) return {ok: false as const, status: 404, message: 'Poll not found.'};
		poll.closed = closed;
		return {ok: true as const, poll: buildPollView(poll, null)};
	});
}

// ===== BROADCAST RECORDS, SCHEDULER & WELCOME REPLAY =====

export function createPollInputFromRaw(raw: unknown): {
	question: string;
	options: Array<SynciaPollOption>;
	multiSelect: boolean;
	closesAt: string | null;
} | null {
	if (!raw || typeof raw !== 'object') return null;
	const rec = raw as Record<string, unknown>;
	const question = typeof rec.question === 'string' ? rec.question.trim().slice(0, 240) : '';
	if (!question) return null;
	const rawOpts = Array.isArray(rec.options) ? rec.options : [];
	const options: Array<SynciaPollOption> = [];
	for (const o of rawOpts) {
		const label = typeof o === 'string' ? o.trim().slice(0, 120) : '';
		if (!label) continue;
		options.push({id: `opt_${options.length + 1}`, label});
		if (options.length >= 6) break;
	}
	if (options.length < 2) return null;
	let closesAt: string | null = null;
	if (typeof rec.closes_at === 'string' && rec.closes_at.trim()) {
		const ms = Date.parse(rec.closes_at);
		if (Number.isFinite(ms) && ms > Date.now()) closesAt = new Date(ms).toISOString();
	}
	return {
		question,
		options,
		multiSelect: rec.multi_select === true,
		closesAt,
	};
}

export async function createAutomationBroadcast(
	params: {
		idempotencyKey?: string | null;
		status: SynciaBroadcastStatus;
		mode: 'all' | 'test' | 'scheduled' | 'welcome';
		content: string;
		gifUrl?: string | null;
		attachments?: Array<SynciaAttachment>;
		pollInput?: ReturnType<typeof createPollInputFromRaw>;
		actorUserId: string;
		actorUsername: string;
		scheduledAt?: string | null;
		sendToNewUsers?: boolean;
		totalEligible?: number;
		sentCount?: number;
		skippedCount?: number;
		failedCount?: number;
		deliveries?: Array<SynciaSentDelivery>;
	},
	adapter: AutomationStoreAdapter = firebaseAutomationAdapter,
): Promise<{broadcast: SynciaAutomationBroadcast; poll: SynciaPollRecord | null}> {
	return mutateAutomation(adapter, (doc) => {
		const nowIso = new Date().toISOString();
		const broadcastId = crypto.randomUUID();
		let poll: SynciaPollRecord | null = null;
		if (params.pollInput) {
			const pollId = crypto.randomUUID().slice(0, 12);
			poll = {
				pollId,
				broadcastId,
				question: params.pollInput.question,
				options: params.pollInput.options,
				multiSelect: params.pollInput.multiSelect,
				closed: false,
				closesAt: params.pollInput.closesAt,
				votesByUser: {},
				createdAt: nowIso,
			};
			doc.pollsById[pollId] = poll;
		}
		const record: SynciaAutomationBroadcast = {
			broadcastId,
			idempotencyKey: params.idempotencyKey?.trim() || null,
			status: params.status,
			mode: params.mode,
			content: params.content,
			gifUrl: params.gifUrl && isSafeMediaUrl(params.gifUrl) ? params.gifUrl.trim() : null,
			attachments: params.attachments ?? [],
			pollId: poll?.pollId ?? null,
			actorUserId: params.actorUserId,
			actorUsername: params.actorUsername,
			scheduledAt: params.scheduledAt ?? null,
			sendToNewUsers: Boolean(params.sendToNewUsers),
			welcomeActivatedAt: params.sendToNewUsers ? nowIso : null,
			totalEligible: params.totalEligible ?? 0,
			sentCount: params.sentCount ?? 0,
			skippedCount: params.skippedCount ?? 0,
			failedCount: params.failedCount ?? 0,
			deliveries: (params.deliveries ?? []).slice(0, MAX_DELIVERIES_PER_BROADCAST),
			deletedAt: null,
			createdAt: nowIso,
			sentAt: params.status === 'sent' ? nowIso : null,
		};
		doc.broadcasts.unshift(record);
		if (doc.broadcasts.length > MAX_BROADCASTS) {
			doc.broadcasts = doc.broadcasts.slice(0, MAX_BROADCASTS);
		}
		return {broadcast: record, poll};
	});
}

export async function listAutomationBroadcasts(
	adapter: AutomationStoreAdapter = firebaseAutomationAdapter,
): Promise<Array<SynciaAutomationBroadcast>> {
	const {doc} = await adapter.read();
	return [...doc.broadcasts];
}

export async function getAutomationBroadcast(
	broadcastId: string,
	adapter: AutomationStoreAdapter = firebaseAutomationAdapter,
): Promise<SynciaAutomationBroadcast | null> {
	const {doc} = await adapter.read();
	return doc.broadcasts.find((b) => b.broadcastId === broadcastId) ?? null;
}

export async function findAutomationBroadcastByIdempotencyKey(
	key: string,
	adapter: AutomationStoreAdapter = firebaseAutomationAdapter,
): Promise<SynciaAutomationBroadcast | null> {
	const trimmed = key.trim();
	if (!trimmed) return null;
	const {doc} = await adapter.read();
	return doc.broadcasts.find((b) => b.idempotencyKey === trimmed) ?? null;
}

export async function toggleWelcomeForBroadcast(
	broadcastId: string,
	enabled: boolean,
	adapter: AutomationStoreAdapter = firebaseAutomationAdapter,
): Promise<SynciaAutomationBroadcast | null> {
	return mutateAutomation(adapter, (doc) => {
		const b = doc.broadcasts.find((item) => item.broadcastId === broadcastId);
		if (!b || b.status === 'deleted' || b.status === 'cancelled') return null;
		b.sendToNewUsers = enabled;
		if (enabled && !b.welcomeActivatedAt) {
			b.welcomeActivatedAt = new Date().toISOString();
		} else if (!enabled) {
			b.welcomeActivatedAt = null;
		}
		return {...b};
	});
}

export async function markBroadcastSent(
	broadcastId: string,
	stats: {
		totalEligible: number;
		sentCount: number;
		skippedCount: number;
		failedCount: number;
		deliveries: Array<SynciaSentDelivery>;
	},
	adapter: AutomationStoreAdapter = firebaseAutomationAdapter,
): Promise<SynciaAutomationBroadcast | null> {
	return mutateAutomation(adapter, (doc) => {
		const b = doc.broadcasts.find((item) => item.broadcastId === broadcastId);
		if (!b) return null;
		b.status = 'sent';
		b.sentAt = new Date().toISOString();
		b.totalEligible = stats.totalEligible;
		b.sentCount = stats.sentCount;
		b.skippedCount = stats.skippedCount;
		b.failedCount = stats.failedCount;
		b.deliveries = stats.deliveries.slice(0, MAX_DELIVERIES_PER_BROADCAST);
		return {...b};
	});
}

export async function cancelScheduledBroadcast(
	broadcastId: string,
	adapter: AutomationStoreAdapter = firebaseAutomationAdapter,
): Promise<SynciaAutomationBroadcast | null> {
	return mutateAutomation(adapter, (doc) => {
		const b = doc.broadcasts.find((item) => item.broadcastId === broadcastId);
		if (!b || b.status !== 'scheduled') return null;
		b.status = 'cancelled';
		return {...b};
	});
}

export async function markBroadcastDeleted(
	broadcastId: string,
	adapter: AutomationStoreAdapter = firebaseAutomationAdapter,
): Promise<{broadcast: SynciaAutomationBroadcast; deliveries: Array<SynciaSentDelivery>} | null> {
	return mutateAutomation(adapter, (doc) => {
		const b = doc.broadcasts.find((item) => item.broadcastId === broadcastId);
		if (!b) return null;
		const deliveries = [...b.deliveries];
		b.status = 'deleted';
		b.sendToNewUsers = false;
		b.deletedAt = new Date().toISOString();
		b.deliveries = [];
		if (b.pollId && doc.pollsById[b.pollId]) {
			doc.pollsById[b.pollId]!.closed = true;
		}
		return {broadcast: {...b}, deliveries};
	});
}

export async function getDueScheduledBroadcasts(
	nowMs = Date.now(),
	adapter: AutomationStoreAdapter = firebaseAutomationAdapter,
): Promise<Array<SynciaAutomationBroadcast>> {
	const {doc} = await adapter.read();
	return doc.broadcasts.filter(
		(b) => b.status === 'scheduled' && b.scheduledAt && Date.parse(b.scheduledAt) <= nowMs,
	);
}

/**
 * Returns active welcome broadcasts that a newly created user has not yet received.
 * Only broadcasts where `welcomeActivatedAt <= userCreatedAt` (new upcoming users) are included.
 */
export async function claimPendingWelcomeBroadcastsForUser(
	params: {userId: string; userCreatedAtIso: string},
	adapter: AutomationStoreAdapter = firebaseAutomationAdapter,
): Promise<Array<SynciaAutomationBroadcast>> {
	const userCreatedMs = Date.parse(params.userCreatedAtIso);
	if (!Number.isFinite(userCreatedMs)) return [];
	return mutateAutomation(adapter, (doc) => {
		const already = new Set(doc.welcomeSentByUser[params.userId] ?? []);
		const eligible = doc.broadcasts.filter((b) => {
			if (!b.sendToNewUsers || b.status === 'deleted' || b.status === 'cancelled' || b.status === 'scheduled') {
				return false;
			}
			if (already.has(b.broadcastId)) return false;
			const floorMs = b.welcomeActivatedAt ? Date.parse(b.welcomeActivatedAt) : 0;
			return userCreatedMs >= floorMs - 60_000;
		});
		if (eligible.length === 0) return [];
		const nextList = Array.from(new Set([...already, ...eligible.map((b) => b.broadcastId)]));
		doc.welcomeSentByUser[params.userId] = nextList;
		return eligible.map((b) => ({...b}));
	});
}

export function appendWelcomeDelivery(
	broadcastId: string,
	delivery: SynciaSentDelivery,
	adapter: AutomationStoreAdapter = firebaseAutomationAdapter,
): Promise<void> {
	return mutateAutomation(adapter, (doc) => {
		const b = doc.broadcasts.find((item) => item.broadcastId === broadcastId);
		if (!b) return;
		b.sentCount += 1;
		if (b.deliveries.length < MAX_DELIVERIES_PER_BROADCAST) {
			b.deliveries.push(delivery);
		}
	});
}

export function resetSynciaAutomationTestState(): void {
	memStore.doc = emptyDoc();
	memStore.etag = 'mem-0';
}
