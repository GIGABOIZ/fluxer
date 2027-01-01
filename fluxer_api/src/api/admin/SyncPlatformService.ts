// SPDX-License-Identifier: AGPL-3.0-or-later

import crypto from 'node:crypto';
import {SYNC_BADGE_CATALOG, type SyncBadgeDefinition} from '@app/SyncBadgeCatalog';
import {
	FirebaseCasConflictError,
	getFirebaseTable,
	isFirebaseConfigured,
	putFirebaseTable,
} from '@app/api/database/FirebaseClient';
import {Logger} from '@app/api/Logger';
import {sha256Hex} from '@app/api/utils/SecretHash';

// ===== ROLES & PERMISSIONS (Server-side Authoritative RBAC) =====

export type StaffRole = 'owner' | 'admin' | 'moderator' | 'reviewer';

export const OWNER_ONLY_FOUNDER_BADGE_ID = '900000000000000002';
export const OWNER_ONLY_ADMIN_BADGE_ID = '900000000000000005';
export const OWNER_ONLY_BADGE_IDS: ReadonlySet<string> = new Set([
	OWNER_ONLY_FOUNDER_BADGE_ID,
	OWNER_ONLY_ADMIN_BADGE_ID,
]);

export function isOwnerOnlyBadgeId(badgeId: string): boolean {
	return OWNER_ONLY_BADGE_IDS.has(badgeId.trim());
}

function readCsvEnvSet(name: string): Set<string> {
	const raw = process.env[name];
	if (!raw) return new Set();
	return new Set(
		raw
			.split(',')
			.map((v) => v.trim().toLowerCase())
			.filter(Boolean),
	);
}

/**
 * Authoritative server-side owner identity check.
 * Initial owner is established via bootstrap configuration (`gigaboiz` founder account,
 * `*` ACL, or optional SYNC_OWNER_USER_IDS / SYNC_OWNER_USERNAMES deployment env vars) —
 * never from any frontend-supplied value.
 */
export function isOwnerAccount(
	username: string,
	acls?: ReadonlySet<string>,
	userId?: string,
): boolean {
	const normalizedName = username.trim().toLowerCase();
	if (normalizedName === 'gigaboiz') return true;
	if (acls?.has('*')) return true;
	if (userId && readCsvEnvSet('SYNC_OWNER_USER_IDS').has(userId.trim().toLowerCase())) return true;
	if (normalizedName && readCsvEnvSet('SYNC_OWNER_USERNAMES').has(normalizedName)) return true;
	return false;
}

export type AdminPermission =
	| 'dashboard:view'
	| 'discovery:review'
	| 'discovery:suspend'
	| 'accounts:view_basic'
	| 'accounts:view_full'
	| 'accounts:moderate'
	| 'accounts:suspend'
	| 'accounts:flags'
	| 'badges:manage'
	| 'friends:view'
	| 'gifts:grant'
	| 'reports:view'
	| 'reports:view_pii'
	| 'reports:resolve'
	| 'connections:view'
	| 'audit:view'
	| 'staff:manage'
	| 'broadcast:send'
	| 'rewards:manage';

export const ROLE_PERMISSIONS: Record<StaffRole, ReadonlyArray<AdminPermission>> = {
	owner: [
		'dashboard:view',
		'discovery:review',
		'discovery:suspend',
		'accounts:view_basic',
		'accounts:view_full',
		'accounts:moderate',
		'accounts:suspend',
		'accounts:flags',
		'badges:manage',
		'friends:view',
		'gifts:grant',
		'reports:view',
		'reports:view_pii',
		'reports:resolve',
		'connections:view',
		'audit:view',
		'staff:manage',
		'broadcast:send',
		'rewards:manage',
	],
	admin: [
		'dashboard:view',
		'discovery:review',
		'discovery:suspend',
		'accounts:view_basic',
		'accounts:view_full',
		'accounts:moderate',
		'accounts:suspend',
		'accounts:flags',
		'badges:manage',
		'friends:view',
		'gifts:grant',
		'reports:view',
		'reports:view_pii',
		'reports:resolve',
		'connections:view',
		'audit:view',
		'rewards:manage',
	],
	moderator: [
		'dashboard:view',
		'discovery:review',
		'discovery:suspend',
		'accounts:view_basic',
		'accounts:view_full',
		'accounts:moderate',
		'accounts:suspend',
		'reports:view',
		'reports:resolve',
		'connections:view',
		'audit:view',
	],
	reviewer: [
		'dashboard:view',
		'discovery:review',
		'accounts:view_basic',
		'connections:view',
	],
};

export function hasPermission(role: StaffRole | null, perm: AdminPermission): boolean {
	if (!role) return false;
	return ROLE_PERMISSIONS[role].includes(perm);
}

// ===== COMMUNITY SUBMISSION TYPES =====

export type CommunitySubmissionStatus =
	| 'pending'
	| 'under_review'
	| 'approved'
	| 'rejected'
	| 'suspended';

export interface CommunityHistoryEntry {
	at: string;
	byUserId: string;
	byUsername: string;
	fromStatus: CommunitySubmissionStatus | 'none';
	toStatus: CommunitySubmissionStatus | 'withdrawn';
	note: string | null;
}

export interface CommunitySubmissionRecord {
	submissionId: string;
	guildId: string;
	submittedByUserId: string;
	submittedByUsername: string;
	guildName: string;
	guildIcon: string | null;
	guildBanner: string | null;
	guildOwnerId: string;
	memberCount: number;
	description: string;
	categoryType: number;
	primaryLanguage: string;
	customTags: Array<string>;
	status: CommunitySubmissionStatus;
	changesRequested: boolean;
	reviewReason: string | null;
	createdAt: string;
	updatedAt: string;
	reviewedAt: string | null;
	reviewedByUserId: string | null;
	reviewedByUsername: string | null;
	history: Array<CommunityHistoryEntry>;
}

// ===== GOVERNANCE TYPES (Staff Roles, Audit Logs, Moderation, Gifts, Notifications, Reports) =====

export interface StaffRoleAssignment {
	userId: string;
	username: string;
	role: Exclude<StaffRole, 'owner'>;
	assignedByUserId: string;
	assignedByUsername: string;
	assignedAt: string;
}

export interface AdminAuditLogEntry {
	id: string;
	at: string;
	actorUserId: string;
	actorUsername: string;
	actorRole: StaffRole;
	action: string;
	targetType: 'user' | 'guild' | 'submission' | 'gift' | 'report' | 'staff' | 'session' | 'system' | 'broadcast';
	targetId: string;
	reason: string | null;
	metadata: Record<string, string | number | boolean | null>;
	ipHash: string | null;
}

export interface ModerationRecord {
	id: string;
	targetUserId: string;
	actorUserId: string;
	actorUsername: string;
	action: 'warn' | 'restrict' | 'unrestrict' | 'suspend' | 'restore' | 'update_flags';
	reason: string;
	durationHours: number | null;
	createdAt: string;
}

export interface GiftRecord {
	giftId: string;
	idempotencyKey: string | null;
	recipientUserId: string;
	recipientUsername: string;
	adminUserId: string;
	adminUsername: string;
	itemType: 'badge' | 'entitlement';
	itemId: string;
	itemName: string;
	message: string | null;
	createdAt: string;
}

export interface BadgeActionRecord {
	id: string;
	action: 'granted' | 'removed';
	badgeId: string;
	badgeName: string;
	badgeCategory: string;
	targetUserId: string;
	targetUsername: string;
	actorUserId: string;
	actorUsername: string;
	actorRole: StaffRole;
	reason: string | null;
	privileged: boolean;
	createdAt: string;
}

export interface UserNotificationItem {
	id: string;
	type: 'gift' | 'warning' | 'community_update' | 'security' | 'system';
	title: string;
	body: string;
	itemId?: string | null;
	submissionId?: string | null;
	actionUrl?: string | null;
	read: boolean;
	dismissed?: boolean;
	createdAt: string;
}

export interface SyncModerationReport {
	reportId: string;
	reportType: 'message' | 'user' | 'guild';
	status: 'open' | 'reviewing' | 'resolved' | 'dismissed';
	category: string;
	reason: string;
	reporterUserId: string;
	reporterUsername: string;
	targetUserId: string | null;
	targetUsername: string | null;
	targetGuildId: string | null;
	targetChannelId: string | null;
	targetMessageId: string | null;
	capturedContext: string | null;
	resolutionNote: string | null;
	resolvedByUserId: string | null;
	resolvedByUsername: string | null;
	resolvedAt: string | null;
	notes: Array<{id: string; at: string; byUserId: string; byUsername: string; body: string}>;
	createdAt: string;
	updatedAt: string;
}

interface CommunitySubmissionsDoc {
	version: 1;
	bySubmissionId: Record<string, CommunitySubmissionRecord>;
	activeSubmissionByGuildId: Record<string, string>;
}

export interface SynciaBroadcastRecord {
	broadcastId: string;
	idempotencyKey: string | null;
	mode: 'all' | 'test';
	content: string;
	actorUserId: string;
	actorUsername: string;
	totalEligible: number;
	sentCount: number;
	skippedCount: number;
	failedCount: number;
	createdAt: string;
}

interface AdminGovernanceDoc {
	version: 1;
	staffRoles: Record<string, StaffRoleAssignment>;
	revokedTokenHashes: Record<string, string>;
	auditLog: Array<AdminAuditLogEntry>;
	moderationByUser: Record<string, Array<ModerationRecord>>;
	restrictedUsers: Record<string, {reason: string; byUserId: string; byUsername: string; at: string}>;
	gifts: Array<GiftRecord>;
	badgeHistory: Array<BadgeActionRecord>;
	broadcasts: Array<SynciaBroadcastRecord>;
	notificationsByUser: Record<string, Array<UserNotificationItem>>;
	reportsById: Record<string, SyncModerationReport>;
}

export interface PlatformStoreAdapter<TDoc> {
	read(): Promise<{doc: TDoc; etag: string | null}>;
	write(doc: TDoc, etag: string | null): Promise<{etag: string | null}>;
}

const SUBMISSIONS_TABLE = 'sync_community_submissions';
const GOVERNANCE_TABLE = 'sync_admin_governance';
const MAX_CAS_RETRIES = 8;
const MAX_AUDIT_ENTRIES = 1500;
const MAX_NOTIFICATIONS_PER_USER = 50;
const MAX_GIFTS_STORED = 1000;
const MAX_BADGE_HISTORY_STORED = 1000;
const MAX_BROADCAST_HISTORY_STORED = 100;
const RATE_WINDOW_MS = 60_000;
const MAX_ADMIN_MUTATIONS_PER_MIN = 60;
const MAX_SUBMISSIONS_PER_MIN = 10;

export const PREMIUM_ENTITLEMENT_ITEM = {
	item_type: 'entitlement' as const,
	item_id: 'sync_premium_override',
	name: 'SYNC Premium Override',
	category: 'Entitlement',
	description: 'Grants active SYNC Premium tier benefits (higher upload limit, custom badges, animated avatars, Punk theme).',
	color: '#FFE600',
};

export interface GiftCatalogItem {
	item_type: 'badge' | 'entitlement';
	item_id: string;
	name: string;
	category: string;
	description: string;
	color: string;
	asset_url: string | null;
	svg: string | null;
	owner_only: boolean;
}

export function getRealGiftCatalog(): Array<GiftCatalogItem> {
	const badges: Array<GiftCatalogItem> = SYNC_BADGE_CATALOG.map((b: SyncBadgeDefinition) => ({
		item_type: 'badge',
		item_id: b.id,
		name: b.name,
		category: b.category,
		description: b.description,
		color: b.color,
		asset_url: `/api/media/${b.asset}`,
		svg: b.svg,
		owner_only: isOwnerOnlyBadgeId(b.id),
	}));
	return [
		{
			...PREMIUM_ENTITLEMENT_ITEM,
			asset_url: null,
			svg: null,
			owner_only: false,
		},
		...badges,
	];
}

export function getBadgeManagementCatalog() {
	return SYNC_BADGE_CATALOG.toSorted((a, b) => a.position - b.position).map((b: SyncBadgeDefinition) => ({
		id: b.id,
		slug: b.slug,
		name: b.name,
		category: b.category,
		description: b.description,
		color: b.color,
		asset_url: `/api/media/${b.asset}`,
		svg: b.svg,
		owner_only: isOwnerOnlyBadgeId(b.id),
	}));
}

function emptySubmissionsDoc(): CommunitySubmissionsDoc {
	return {version: 1, bySubmissionId: {}, activeSubmissionByGuildId: {}};
}

function emptyGovernanceDoc(): AdminGovernanceDoc {
	return {
		version: 1,
		staffRoles: {},
		revokedTokenHashes: {},
		auditLog: [],
		moderationByUser: {},
		restrictedUsers: {},
		gifts: [],
		badgeHistory: [],
		broadcasts: [],
		notificationsByUser: {},
		reportsById: {},
	};
}

function parseSubmissionsDoc(rawJson: string | null): CommunitySubmissionsDoc {
	if (!rawJson) return emptySubmissionsDoc();
	try {
		const p = JSON.parse(rawJson) as Partial<CommunitySubmissionsDoc>;
		return {
			version: 1,
			bySubmissionId: p.bySubmissionId && typeof p.bySubmissionId === 'object' ? p.bySubmissionId : {},
			activeSubmissionByGuildId:
				p.activeSubmissionByGuildId && typeof p.activeSubmissionByGuildId === 'object'
					? p.activeSubmissionByGuildId
					: {},
		};
	} catch (err) {
		Logger.warn({err}, '[SYNC Platform] Failed to parse sync_community_submissions; resetting');
		return emptySubmissionsDoc();
	}
}

function parseGovernanceDoc(rawJson: string | null): AdminGovernanceDoc {
	if (!rawJson) return emptyGovernanceDoc();
	try {
		const p = JSON.parse(rawJson) as Partial<AdminGovernanceDoc>;
		return {
			version: 1,
			staffRoles: p.staffRoles && typeof p.staffRoles === 'object' ? p.staffRoles : {},
			revokedTokenHashes: p.revokedTokenHashes && typeof p.revokedTokenHashes === 'object' ? p.revokedTokenHashes : {},
			auditLog: Array.isArray(p.auditLog) ? p.auditLog.slice(-MAX_AUDIT_ENTRIES) : [],
			moderationByUser: p.moderationByUser && typeof p.moderationByUser === 'object' ? p.moderationByUser : {},
			restrictedUsers: p.restrictedUsers && typeof p.restrictedUsers === 'object' ? p.restrictedUsers : {},
			gifts: Array.isArray(p.gifts) ? p.gifts.slice(-MAX_GIFTS_STORED) : [],
			badgeHistory: Array.isArray(p.badgeHistory) ? p.badgeHistory.slice(0, MAX_BADGE_HISTORY_STORED) : [],
			broadcasts: Array.isArray(p.broadcasts) ? p.broadcasts.slice(0, MAX_BROADCAST_HISTORY_STORED) : [],
			notificationsByUser:
				p.notificationsByUser && typeof p.notificationsByUser === 'object' ? p.notificationsByUser : {},
			reportsById: p.reportsById && typeof p.reportsById === 'object' ? p.reportsById : {},
		};
	} catch (err) {
		Logger.warn({err}, '[SYNC Platform] Failed to parse sync_admin_governance; resetting');
		return emptyGovernanceDoc();
	}
}

const memSubmissions = {doc: emptySubmissionsDoc(), etag: 'mem-0'};
const memGovernance = {doc: emptyGovernanceDoc(), etag: 'mem-0'};

export const firebaseSubmissionsAdapter: PlatformStoreAdapter<CommunitySubmissionsDoc> = {
	async read() {
		if (!isFirebaseConfigured()) {
			return {doc: structuredClone(memSubmissions.doc), etag: memSubmissions.etag};
		}
		const res = await getFirebaseTable(SUBMISSIONS_TABLE);
		return {doc: parseSubmissionsDoc(res.rawJson), etag: res.etag};
	},
	async write(doc, etag) {
		if (!isFirebaseConfigured()) {
			if (etag !== null && etag !== memSubmissions.etag) {
				throw new FirebaseCasConflictError('In-memory CAS conflict');
			}
			memSubmissions.doc = structuredClone(doc);
			memSubmissions.etag = `mem-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
			return {etag: memSubmissions.etag};
		}
		return putFirebaseTable(SUBMISSIONS_TABLE, JSON.stringify(doc), etag);
	},
};

export const firebaseGovernanceAdapter: PlatformStoreAdapter<AdminGovernanceDoc> = {
	async read() {
		if (!isFirebaseConfigured()) {
			return {doc: structuredClone(memGovernance.doc), etag: memGovernance.etag};
		}
		const res = await getFirebaseTable(GOVERNANCE_TABLE);
		return {doc: parseGovernanceDoc(res.rawJson), etag: res.etag};
	},
	async write(doc, etag) {
		if (!isFirebaseConfigured()) {
			if (etag !== null && etag !== memGovernance.etag) {
				throw new FirebaseCasConflictError('In-memory CAS conflict');
			}
			memGovernance.doc = structuredClone(doc);
			memGovernance.etag = `mem-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
			return {etag: memGovernance.etag};
		}
		return putFirebaseTable(GOVERNANCE_TABLE, JSON.stringify(doc), etag);
	},
};

const mutexes = new Map<string, Promise<void>>();
function withMutex<T>(key: string, fn: () => Promise<T>): Promise<T> {
	const prev = mutexes.get(key) ?? Promise.resolve();
	const next = prev.then(fn, fn);
	mutexes.set(
		key,
		next.then(
			() => undefined,
			() => undefined,
		),
	);
	return next;
}

async function mutateTable<TDoc, TResult>(
	mutexKey: string,
	adapter: PlatformStoreAdapter<TDoc>,
	mutator: (doc: TDoc) => TResult | Promise<TResult>,
): Promise<TResult> {
	return withMutex(mutexKey, async () => {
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
		throw new FirebaseCasConflictError(`Exceeded CAS retries on ${mutexKey}`);
	});
}

const rateBuckets = new Map<string, {count: number; resetAt: number}>();
export function checkPlatformRateLimit(bucketKey: string, maxRequests: number, now = Date.now()): boolean {
	const cur = rateBuckets.get(bucketKey);
	if (!cur || now >= cur.resetAt) {
		rateBuckets.set(bucketKey, {count: 1, resetAt: now + RATE_WINDOW_MS});
		if (rateBuckets.size > 5000) {
			for (const [k, v] of rateBuckets) {
				if (now >= v.resetAt) rateBuckets.delete(k);
			}
		}
		return true;
	}
	if (cur.count >= maxRequests) return false;
	cur.count += 1;
	return true;
}

export function hashIpSafe(rawIp: string | null | undefined): string | null {
	if (!rawIp || rawIp === 'unknown') return null;
	return sha256Hex(`sync-audit-ip:${rawIp.trim()}`).slice(0, 16);
}

function pushAudit(doc: AdminGovernanceDoc, entry: Omit<AdminAuditLogEntry, 'id' | 'at'>): AdminAuditLogEntry {
	const row: AdminAuditLogEntry = {
		id: crypto.randomUUID(),
		at: new Date().toISOString(),
		...entry,
	};
	doc.auditLog.push(row);
	if (doc.auditLog.length > MAX_AUDIT_ENTRIES) {
		doc.auditLog = doc.auditLog.slice(-MAX_AUDIT_ENTRIES);
	}
	return row;
}

function pushNotification(
	doc: AdminGovernanceDoc,
	userId: string,
	notif: Omit<UserNotificationItem, 'id' | 'read' | 'createdAt'>,
): UserNotificationItem {
	const list = (doc.notificationsByUser[userId] ??= []);
	const nowMs = Date.now();
	const dup = list.slice(0, 10).find((existing) => {
		const age = nowMs - (Date.parse(existing.createdAt) || 0);
		return (
			age >= 0 &&
			age < 5 * 60_000 &&
			existing.type === notif.type &&
			existing.title === notif.title &&
			existing.body === notif.body &&
			(existing.submissionId ?? null) === (notif.submissionId ?? null) &&
			(existing.itemId ?? null) === (notif.itemId ?? null)
		);
	});
	if (dup) return dup;
	const item: UserNotificationItem = {
		id: crypto.randomUUID(),
		read: false,
		createdAt: new Date(nowMs).toISOString(),
		...notif,
	};
	list.unshift(item);
	if (list.length > MAX_NOTIFICATIONS_PER_USER) {
		doc.notificationsByUser[userId] = list.slice(0, MAX_NOTIFICATIONS_PER_USER);
	}
	return item;
}

// ===== RBAC & SESSION REVOCATION =====

export async function resolveStaffRole(params: {
	userId: string;
	username: string;
	acls: ReadonlySet<string>;
	tokenRaw: string;
	adapter?: PlatformStoreAdapter<AdminGovernanceDoc>;
}): Promise<{role: StaffRole | null; revoked: boolean; permissions: ReadonlyArray<AdminPermission>}> {
	const adapter = params.adapter ?? firebaseGovernanceAdapter;
	const {doc} = await adapter.read();
	const tokenHash = sha256Hex(params.tokenRaw);
	if (doc.revokedTokenHashes[tokenHash]) {
		return {role: null, revoked: true, permissions: []};
	}
	const isFounder = isOwnerAccount(params.username, params.acls, params.userId);
	if (isFounder) {
		return {role: 'owner', revoked: false, permissions: ROLE_PERMISSIONS.owner};
	}
	const assigned = doc.staffRoles[params.userId];
	if (assigned) {
		return {role: assigned.role, revoked: false, permissions: ROLE_PERMISSIONS[assigned.role]};
	}
	if (
		params.acls.has('admin:authenticate') ||
		params.acls.has('user:update:flags') ||
		params.acls.has('user:update:badges')
	) {
		return {role: 'admin', revoked: false, permissions: ROLE_PERMISSIONS.admin};
	}
	if (params.acls.has('discovery:review') || params.acls.has('report:resolve')) {
		return {role: 'moderator', revoked: false, permissions: ROLE_PERMISSIONS.moderator};
	}
	return {role: null, revoked: false, permissions: []};
}

export async function revokeAdminToken(params: {
	tokenRaw: string;
	actorUserId: string;
	actorUsername: string;
	actorRole: StaffRole;
	ipHash: string | null;
	adapter?: PlatformStoreAdapter<AdminGovernanceDoc>;
}): Promise<void> {
	const adapter = params.adapter ?? firebaseGovernanceAdapter;
	const tokenHash = sha256Hex(params.tokenRaw);
	await mutateTable('gov', adapter, (doc) => {
		doc.revokedTokenHashes[tokenHash] = new Date().toISOString();
		// Keep bounded (latest 500 revoked hashes)
		const keys = Object.keys(doc.revokedTokenHashes);
		if (keys.length > 500) {
			for (const old of keys.slice(0, keys.length - 500)) {
				delete doc.revokedTokenHashes[old];
			}
		}
		pushAudit(doc, {
			actorUserId: params.actorUserId,
			actorUsername: params.actorUsername,
			actorRole: params.actorRole,
			action: 'admin_session_revoked',
			targetType: 'session',
			targetId: tokenHash.slice(0, 16),
			reason: 'Explicit logout / revocation',
			metadata: {},
			ipHash: params.ipHash,
		});
	});
}

export async function setStaffRoleAssignment(params: {
	actor: {userId: string; username: string; role: StaffRole; ipHash: string | null};
	targetUserId: string;
	targetUsername: string;
	targetIsOwner?: boolean;
	role: Exclude<StaffRole, 'owner'> | null;
	adapter?: PlatformStoreAdapter<AdminGovernanceDoc>;
}): Promise<{ok: true; staffRoles: Array<StaffRoleAssignment>} | {ok: false; status: number; message: string}> {
	if (!hasPermission(params.actor.role, 'staff:manage')) {
		return {ok: false, status: 403, message: 'Only the SYNC owner can manage staff roles.'};
	}
	if (params.targetUserId === params.actor.userId || params.targetIsOwner || isOwnerAccount(params.targetUsername)) {
		return {ok: false, status: 403, message: 'Cannot alter a SYNC owner account role.'};
	}
	const adapter = params.adapter ?? firebaseGovernanceAdapter;
	return mutateTable('gov', adapter, (doc) => {
		if (params.role === null) {
			delete doc.staffRoles[params.targetUserId];
		} else {
			doc.staffRoles[params.targetUserId] = {
				userId: params.targetUserId,
				username: params.targetUsername,
				role: params.role,
				assignedByUserId: params.actor.userId,
				assignedByUsername: params.actor.username,
				assignedAt: new Date().toISOString(),
			};
		}
		pushAudit(doc, {
			actorUserId: params.actor.userId,
			actorUsername: params.actor.username,
			actorRole: params.actor.role,
			action: params.role ? 'staff_role_assigned' : 'staff_role_revoked',
			targetType: 'staff',
			targetId: params.targetUserId,
			reason: params.role ? `Role set to ${params.role}` : 'Staff role removed',
			metadata: {target_username: params.targetUsername, role: params.role},
			ipHash: params.actor.ipHash,
		});
		return {ok: true as const, staffRoles: Object.values(doc.staffRoles)};
	});
}

export async function listStaffRoles(
	adapter: PlatformStoreAdapter<AdminGovernanceDoc> = firebaseGovernanceAdapter,
): Promise<Array<StaffRoleAssignment>> {
	const {doc} = await adapter.read();
	return Object.values(doc.staffRoles).sort((a, b) => a.username.localeCompare(b.username));
}

// ===== COMMUNITY SUBMISSION & APPROVAL WORKFLOW =====

function sanitizeTags(raw: unknown): Array<string> {
	if (!Array.isArray(raw)) return [];
	const seen = new Set<string>();
	const out: Array<string> = [];
	for (const item of raw) {
		if (typeof item !== 'string') continue;
		const clean = item.trim().toLowerCase().replace(/\s+/g, ' ');
		if (clean.length < 2 || clean.length > 30 || seen.has(clean)) continue;
		if (!/^[\p{L}\p{N}][\p{L}\p{N} \-_+&]*$/u.test(clean)) continue;
		seen.add(clean);
		out.push(clean);
		if (out.length >= 10) break;
	}
	return out;
}

export async function getGuildSubmissionStatus(
	guildId: string,
	adapter: PlatformStoreAdapter<CommunitySubmissionsDoc> = firebaseSubmissionsAdapter,
): Promise<CommunitySubmissionRecord | null> {
	const {doc} = await adapter.read();
	const activeId = doc.activeSubmissionByGuildId[guildId];
	if (activeId && doc.bySubmissionId[activeId]) {
		return doc.bySubmissionId[activeId]!;
	}
	// Return most recent submission for this guild (e.g. rejected/suspended history)
	const matches = Object.values(doc.bySubmissionId)
		.filter((s) => s.guildId === guildId)
		.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
	return matches[0] ?? null;
}

export async function submitCommunityServer(params: {
	guildId: string;
	guildName: string;
	guildIcon: string | null;
	guildBanner: string | null;
	guildOwnerId: string;
	memberCount: number;
	submitterUserId: string;
	submitterUsername: string;
	description: string;
	categoryType: number;
	primaryLanguage?: string;
	customTags?: unknown;
	adapter?: PlatformStoreAdapter<CommunitySubmissionsDoc>;
	bypassRateLimit?: boolean;
}): Promise<{ok: true; submission: CommunitySubmissionRecord} | {ok: false; status: number; code: string; message: string}> {
	const adapter = params.adapter ?? firebaseSubmissionsAdapter;
	const description = params.description.trim();
	if (description.length < 10 || description.length > 300) {
		return {
			ok: false,
			status: 400,
			code: 'INVALID_DESCRIPTION',
			message: 'Description must be between 10 and 300 characters.',
		};
	}
	const categoryType = Number.isInteger(params.categoryType) && params.categoryType >= 0 && params.categoryType <= 8
		? params.categoryType
		: 8;
	const primaryLanguage = typeof params.primaryLanguage === 'string' && params.primaryLanguage.trim()
		? params.primaryLanguage.trim().slice(0, 16)
		: 'en-US';
	const customTags = sanitizeTags(params.customTags);

	if (!params.bypassRateLimit && !checkPlatformRateLimit(`submit:${params.submitterUserId}`, MAX_SUBMISSIONS_PER_MIN)) {
		return {
			ok: false,
			status: 429,
			code: 'RATE_LIMITED',
			message: 'Too many community submission attempts. Please wait a minute.',
		};
	}

	return mutateTable('submissions', adapter, (doc) => {
		const activeId = doc.activeSubmissionByGuildId[params.guildId];
		const existingActive = activeId ? doc.bySubmissionId[activeId] : undefined;
		if (
			existingActive &&
			(existingActive.status === 'pending' ||
				existingActive.status === 'under_review' ||
				existingActive.status === 'approved')
		) {
			return {
				ok: false as const,
				status: 409,
				code: 'DUPLICATE_SUBMISSION',
				message:
					existingActive.status === 'approved'
						? 'This server is already approved and listed in SYNC Communities.'
						: 'This server already has an active submission awaiting review.',
			};
		}

		const nowIso = new Date().toISOString();
		const submissionId = crypto.randomUUID();
		const record: CommunitySubmissionRecord = {
			submissionId,
			guildId: params.guildId,
			submittedByUserId: params.submitterUserId,
			submittedByUsername: params.submitterUsername,
			guildName: params.guildName,
			guildIcon: params.guildIcon,
			guildBanner: params.guildBanner,
			guildOwnerId: params.guildOwnerId,
			memberCount: params.memberCount,
			description,
			categoryType,
			primaryLanguage,
			customTags,
			status: 'pending',
			changesRequested: false,
			reviewReason: null,
			createdAt: nowIso,
			updatedAt: nowIso,
			reviewedAt: null,
			reviewedByUserId: null,
			reviewedByUsername: null,
			history: [
				{
					at: nowIso,
					byUserId: params.submitterUserId,
					byUsername: params.submitterUsername,
					fromStatus: 'none',
					toStatus: 'pending',
					note: 'Submitted to SYNC Community directory',
				},
			],
		};
		doc.bySubmissionId[submissionId] = record;
		doc.activeSubmissionByGuildId[params.guildId] = submissionId;
		return {ok: true as const, submission: record};
	});
}

export async function editCommunitySubmissionByOwner(params: {
	guildId: string;
	editorUserId: string;
	editorUsername: string;
	description?: string;
	categoryType?: number;
	primaryLanguage?: string;
	customTags?: unknown;
	resubmit?: boolean;
	guildSnapshot?: {name: string; icon: string | null; banner: string | null; memberCount: number};
	adapter?: PlatformStoreAdapter<CommunitySubmissionsDoc>;
}): Promise<{ok: true; submission: CommunitySubmissionRecord} | {ok: false; status: number; code: string; message: string}> {
	const adapter = params.adapter ?? firebaseSubmissionsAdapter;
	return mutateTable('submissions', adapter, (doc) => {
		const activeId = doc.activeSubmissionByGuildId[params.guildId];
		const rec = activeId ? doc.bySubmissionId[activeId] : undefined;
		if (!rec) {
			return {ok: false as const, status: 404, code: 'NOT_FOUND', message: 'No submission found for this server.'};
		}
		if (rec.status === 'suspended') {
			return {
				ok: false as const,
				status: 403,
				code: 'SUSPENDED',
				message: 'Suspended listings cannot be edited by owners. Contact SYNC staff.',
			};
		}
		if (params.description !== undefined) {
			const clean = params.description.trim();
			if (clean.length < 10 || clean.length > 300) {
				return {
					ok: false as const,
					status: 400,
					code: 'INVALID_DESCRIPTION',
					message: 'Description must be between 10 and 300 characters.',
				};
			}
			rec.description = clean;
		}
		if (params.categoryType !== undefined && Number.isInteger(params.categoryType) && params.categoryType >= 0 && params.categoryType <= 8) {
			rec.categoryType = params.categoryType;
		}
		if (typeof params.primaryLanguage === 'string' && params.primaryLanguage.trim()) {
			rec.primaryLanguage = params.primaryLanguage.trim().slice(0, 16);
		}
		if (params.customTags !== undefined) {
			rec.customTags = sanitizeTags(params.customTags);
		}
		if (params.guildSnapshot) {
			rec.guildName = params.guildSnapshot.name;
			rec.guildIcon = params.guildSnapshot.icon;
			rec.guildBanner = params.guildSnapshot.banner;
			rec.memberCount = params.guildSnapshot.memberCount;
		}
		const prevStatus = rec.status;
		const nowIso = new Date().toISOString();
		rec.updatedAt = nowIso;
		if ((params.resubmit || rec.changesRequested) && rec.status !== 'approved') {
			rec.status = 'pending';
			rec.changesRequested = false;
			rec.history.push({
				at: nowIso,
				byUserId: params.editorUserId,
				byUsername: params.editorUsername,
				fromStatus: prevStatus,
				toStatus: 'pending',
				note: 'Updated and resubmitted by owner',
			});
		} else {
			rec.history.push({
				at: nowIso,
				byUserId: params.editorUserId,
				byUsername: params.editorUsername,
				fromStatus: prevStatus,
				toStatus: rec.status,
				note: 'Listing details updated by owner',
			});
		}
		return {ok: true as const, submission: rec};
	});
}

export async function withdrawCommunitySubmission(params: {
	guildId: string;
	userId: string;
	username: string;
	adapter?: PlatformStoreAdapter<CommunitySubmissionsDoc>;
}): Promise<{ok: true; previousStatus: CommunitySubmissionStatus} | {ok: false; status: number; message: string}> {
	const adapter = params.adapter ?? firebaseSubmissionsAdapter;
	return mutateTable('submissions', adapter, (doc) => {
		const activeId = doc.activeSubmissionByGuildId[params.guildId];
		const rec = activeId ? doc.bySubmissionId[activeId] : undefined;
		if (!rec) {
			return {ok: false as const, status: 404, message: 'No active submission found for this server.'};
		}
		const previousStatus = rec.status;
		rec.history.push({
			at: new Date().toISOString(),
			byUserId: params.userId,
			byUsername: params.username,
			fromStatus: previousStatus,
			toStatus: 'withdrawn',
			note: 'Withdrawn by server owner',
		});
		delete doc.activeSubmissionByGuildId[params.guildId];
		delete doc.bySubmissionId[rec.submissionId];
		return {ok: true as const, previousStatus};
	});
}

export async function listCommunitySubmissionsAdmin(params: {
	status?: CommunitySubmissionStatus | 'all';
	query?: string;
	adapter?: PlatformStoreAdapter<CommunitySubmissionsDoc>;
}): Promise<Array<CommunitySubmissionRecord>> {
	const adapter = params.adapter ?? firebaseSubmissionsAdapter;
	const {doc} = await adapter.read();
	const q = (params.query ?? '').trim().toLowerCase();
	return Object.values(doc.bySubmissionId)
		.filter((rec) => {
			if (params.status && params.status !== 'all' && rec.status !== params.status) return false;
			if (!q) return true;
			return (
				rec.submissionId.toLowerCase().includes(q) ||
				rec.guildId.toLowerCase().includes(q) ||
				rec.guildName.toLowerCase().includes(q) ||
				rec.submittedByUsername.toLowerCase().includes(q) ||
				rec.description.toLowerCase().includes(q)
			);
		})
		.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export async function reviewCommunitySubmission(params: {
	submissionId: string;
	action: 'under_review' | 'approve' | 'reject' | 'request_changes' | 'suspend' | 'restore';
	reason?: string | null;
	actor: {userId: string; username: string; role: StaffRole; ipHash: string | null};
	submissionsAdapter?: PlatformStoreAdapter<CommunitySubmissionsDoc>;
	governanceAdapter?: PlatformStoreAdapter<AdminGovernanceDoc>;
}): Promise<{ok: true; submission: CommunitySubmissionRecord} | {ok: false; status: number; message: string}> {
	const requiredPerm: AdminPermission =
		params.action === 'suspend' || params.action === 'restore' ? 'discovery:suspend' : 'discovery:review';
	if (!hasPermission(params.actor.role, requiredPerm)) {
		return {ok: false, status: 403, message: 'Missing permission for this community moderation action.'};
	}
	if (!checkPlatformRateLimit(`adm:${params.actor.userId}`, MAX_ADMIN_MUTATIONS_PER_MIN)) {
		return {ok: false, status: 429, message: 'Rate limit exceeded. Slow down and retry.'};
	}
	const cleanReason = typeof params.reason === 'string' && params.reason.trim() ? params.reason.trim().slice(0, 500) : null;
	if ((params.action === 'reject' || params.action === 'suspend' || params.action === 'request_changes') && !cleanReason) {
		return {ok: false, status: 400, message: 'Provide a clear reason for this action.'};
	}

	const subAdapter = params.submissionsAdapter ?? firebaseSubmissionsAdapter;
	const govAdapter = params.governanceAdapter ?? firebaseGovernanceAdapter;

	const result = await mutateTable('submissions', subAdapter, (doc) => {
		const rec = doc.bySubmissionId[params.submissionId];
		if (!rec) {
			return {ok: false as const, status: 404, message: 'Submission not found.'};
		}
		const prevStatus = rec.status;
		const nowIso = new Date().toISOString();
		let nextStatus: CommunitySubmissionStatus = prevStatus;
		let changesRequested = false;

		switch (params.action) {
			case 'under_review':
				nextStatus = 'under_review';
				break;
			case 'approve':
			case 'restore':
				nextStatus = 'approved';
				break;
			case 'reject':
				nextStatus = 'rejected';
				break;
			case 'request_changes':
				nextStatus = 'pending';
				changesRequested = true;
				break;
			case 'suspend':
				nextStatus = 'suspended';
				break;
		}

		rec.status = nextStatus;
		rec.changesRequested = changesRequested;
		rec.reviewReason = cleanReason ?? (nextStatus === 'approved' ? null : rec.reviewReason);
		rec.reviewedAt = nowIso;
		rec.reviewedByUserId = params.actor.userId;
		rec.reviewedByUsername = params.actor.username;
		rec.updatedAt = nowIso;
		rec.history.push({
			at: nowIso,
			byUserId: params.actor.userId,
			byUsername: params.actor.username,
			fromStatus: prevStatus,
			toStatus: nextStatus,
			note:
				params.action === 'request_changes'
					? `Changes requested: ${cleanReason}`
					: cleanReason ?? `Marked ${nextStatus}`,
		});
		return {ok: true as const, submission: structuredClone(rec)};
	});

	if (!result.ok) return result;

	// Record audit log + notify server owner
	await mutateTable('gov', govAdapter, (doc) => {
		pushAudit(doc, {
			actorUserId: params.actor.userId,
			actorUsername: params.actor.username,
			actorRole: params.actor.role,
			action: `community_${params.action}`,
			targetType: 'submission',
			targetId: params.submissionId,
			reason: cleanReason,
			metadata: {
				guild_id: result.submission.guildId,
				guild_name: result.submission.guildName,
				new_status: result.submission.status,
			},
			ipHash: params.actor.ipHash,
		});
		const titleMap: Record<typeof params.action, string> = {
			under_review: `Community review started: ${result.submission.guildName}`,
			approve: `Community approved: ${result.submission.guildName}`,
			restore: `Community restored: ${result.submission.guildName}`,
			reject: `Community submission rejected: ${result.submission.guildName}`,
			request_changes: `Changes requested: ${result.submission.guildName}`,
			suspend: `Community suspended: ${result.submission.guildName}`,
		};
		pushNotification(doc, result.submission.submittedByUserId, {
			type: 'community_update',
			title: titleMap[params.action],
			body:
				cleanReason ??
				(result.submission.status === 'approved'
					? 'Your server is now listed in SYNC Communities.'
					: `Submission status changed to ${result.submission.status}.`),
			submissionId: result.submission.submissionId,
			actionUrl: 'sync://communities',
		});
	});

	return result;
}

// ===== GIFTS & REAL ENTITLEMENTS =====

export async function grantGiftToUser(params: {
	actor: {userId: string; username: string; role: StaffRole; ipHash: string | null};
	recipientUserId: string;
	recipientUsername: string;
	recipientIsOwner?: boolean;
	itemType: 'badge' | 'entitlement';
	itemId: string;
	message?: string | null;
	idempotencyKey?: string | null;
	alreadyOwned: boolean;
	confirmPrivileged?: boolean;
	applyGrant: () => Promise<void>;
	adapter?: PlatformStoreAdapter<AdminGovernanceDoc>;
}): Promise<{ok: true; gift: GiftRecord} | {ok: false; status: number; code: string; message: string}> {
	if (!hasPermission(params.actor.role, 'gifts:grant')) {
		return {ok: false, status: 403, code: 'FORBIDDEN', message: 'You do not have permission to grant gifts.'};
	}
	if (!checkPlatformRateLimit(`adm:${params.actor.userId}`, MAX_ADMIN_MUTATIONS_PER_MIN)) {
		return {ok: false, status: 429, code: 'RATE_LIMITED', message: 'Too many requests. Please wait a moment.'};
	}
	const catalog = getRealGiftCatalog();
	const item = catalog.find((entry) => entry.item_type === params.itemType && entry.item_id === params.itemId);
	if (!item) {
		return {ok: false, status: 404, code: 'UNKNOWN_ITEM', message: 'Selected item does not exist in SYNC catalog.'};
	}
	const adapter = params.adapter ?? firebaseGovernanceAdapter;
	if (item.item_type === 'badge' && isOwnerOnlyBadgeId(item.item_id) && params.actor.role !== 'owner') {
		await mutateTable('gov', adapter, (doc) => {
			pushAudit(doc, {
				actorUserId: params.actor.userId,
				actorUsername: params.actor.username,
				actorRole: params.actor.role,
				action: 'privileged_badge_denied',
				targetType: 'gift',
				targetId: params.recipientUserId,
				reason: `Blocked non-owner attempt to grant privileged badge ${item.name}`,
				metadata: {badge_id: item.item_id, badge_name: item.name, recipient_username: params.recipientUsername},
				ipHash: params.actor.ipHash,
			});
		});
		return {
			ok: false,
			status: 403,
			code: 'OWNER_ONLY_BADGE',
			message: `Only the verified SYNC Owner can grant the ${item.name} badge.`,
		};
	}
	if ((params.recipientIsOwner || isOwnerAccount(params.recipientUsername)) && params.actor.role !== 'owner') {
		return {
			ok: false,
			status: 403,
			code: 'OWNER_PROTECTED',
			message: 'Only the verified SYNC Owner can modify the owner account.',
		};
	}
	if (params.alreadyOwned) {
		return {
			ok: false,
			status: 409,
			code: 'ALREADY_OWNED',
			message: `${params.recipientUsername} already owns ${item.name}.`,
		};
	}

	const cleanMsg = typeof params.message === 'string' && params.message.trim() ? params.message.trim().slice(0, 280) : null;
	const idemKey = typeof params.idempotencyKey === 'string' && params.idempotencyKey.trim()
		? params.idempotencyKey.trim().slice(0, 128)
		: null;

	// Check idempotency key before mutating target user
	const pre = await adapter.read();
	if (idemKey && pre.doc.gifts.some((g) => g.idempotencyKey === idemKey)) {
		return {ok: false, status: 409, code: 'DUPLICATE_GIFT', message: 'This gift request was already processed.'};
	}

	// Apply real entitlement/badge grant on user record first
	await params.applyGrant();

	return mutateTable('gov', adapter, (doc) => {
		if (idemKey && doc.gifts.some((g) => g.idempotencyKey === idemKey)) {
			return {ok: false as const, status: 409, code: 'DUPLICATE_GIFT', message: 'This gift request was already processed.'};
		}
		const gift: GiftRecord = {
			giftId: crypto.randomUUID(),
			idempotencyKey: idemKey,
			recipientUserId: params.recipientUserId,
			recipientUsername: params.recipientUsername,
			adminUserId: params.actor.userId,
			adminUsername: params.actor.username,
			itemType: item.item_type,
			itemId: item.item_id,
			itemName: item.name,
			message: cleanMsg,
			createdAt: new Date().toISOString(),
		};
		doc.gifts.unshift(gift);
		if (doc.gifts.length > MAX_GIFTS_STORED) doc.gifts = doc.gifts.slice(0, MAX_GIFTS_STORED);

		pushNotification(doc, params.recipientUserId, {
			type: 'gift',
			title: `You received ${item.name}!`,
			body: cleanMsg
				? `${params.actor.username} gifted you ${item.name}: "${cleanMsg}"`
				: `${params.actor.username} gifted you ${item.name} on SYNC.`,
			itemId: item.item_id,
			actionUrl: 'sync://settings/profile',
		});
		if (item.item_type === 'badge') {
			const rec: BadgeActionRecord = {
				id: crypto.randomUUID(),
				action: 'granted',
				badgeId: item.item_id,
				badgeName: item.name,
				badgeCategory: item.category,
				targetUserId: params.recipientUserId,
				targetUsername: params.recipientUsername,
				actorUserId: params.actor.userId,
				actorUsername: params.actor.username,
				actorRole: params.actor.role,
				reason: cleanMsg ?? `Granted via Gifts`,
				privileged: isOwnerOnlyBadgeId(item.item_id),
				createdAt: gift.createdAt,
			};
			doc.badgeHistory.unshift(rec);
			if (doc.badgeHistory.length > MAX_BADGE_HISTORY_STORED) {
				doc.badgeHistory = doc.badgeHistory.slice(0, MAX_BADGE_HISTORY_STORED);
			}
		}
		pushAudit(doc, {
			actorUserId: params.actor.userId,
			actorUsername: params.actor.username,
			actorRole: params.actor.role,
			action: 'gift_granted',
			targetType: 'gift',
			targetId: params.recipientUserId,
			reason: cleanMsg ?? `Granted ${item.name}`,
			metadata: {
				gift_id: gift.giftId,
				recipient_username: params.recipientUsername,
				item_type: item.item_type,
				item_id: item.item_id,
				item_name: item.name,
			},
			ipHash: params.actor.ipHash,
		});
		return {ok: true as const, gift};
	});
}

// ===== MODERATION RECORDS & NOTIFICATIONS =====

export async function recordAccountModeration(params: {
	actor: {userId: string; username: string; role: StaffRole; ipHash: string | null};
	targetUserId: string;
	targetUsername: string;
	action: ModerationRecord['action'];
	reason: string;
	durationHours?: number | null;
	adapter?: PlatformStoreAdapter<AdminGovernanceDoc>;
}): Promise<ModerationRecord> {
	const adapter = params.adapter ?? firebaseGovernanceAdapter;
	return mutateTable('gov', adapter, (doc) => {
		const rec: ModerationRecord = {
			id: crypto.randomUUID(),
			targetUserId: params.targetUserId,
			actorUserId: params.actor.userId,
			actorUsername: params.actor.username,
			action: params.action,
			reason: params.reason.slice(0, 500),
			durationHours: params.durationHours ?? null,
			createdAt: new Date().toISOString(),
		};
		const list = (doc.moderationByUser[params.targetUserId] ??= []);
		list.unshift(rec);
		if (params.action === 'restrict') {
			doc.restrictedUsers[params.targetUserId] = {
				reason: rec.reason,
				byUserId: params.actor.userId,
				byUsername: params.actor.username,
				at: rec.createdAt,
			};
		} else if (params.action === 'unrestrict') {
			delete doc.restrictedUsers[params.targetUserId];
		}
		if (params.action === 'warn' || params.action === 'restrict') {
			pushNotification(doc, params.targetUserId, {
				type: 'warning',
				title: params.action === 'warn' ? 'Moderation Warning from SYNC' : 'Account Restriction Notice',
				body: rec.reason,
				actionUrl: 'sync://settings/account',
			});
		} else if (params.action === 'unrestrict' || params.action === 'restore') {
			pushNotification(doc, params.targetUserId, {
				type: 'system',
				title: params.action === 'restore' ? 'Account Restored' : 'Account Restriction Lifted',
				body: rec.reason,
				actionUrl: 'sync://settings/account',
			});
		}
		pushAudit(doc, {
			actorUserId: params.actor.userId,
			actorUsername: params.actor.username,
			actorRole: params.actor.role,
			action: `account_${params.action}`,
			targetType: 'user',
			targetId: params.targetUserId,
			reason: rec.reason,
			metadata: {
				target_username: params.targetUsername,
				duration_hours: params.durationHours ?? null,
			},
			ipHash: params.actor.ipHash,
		});
		return rec;
	});
}

export async function getAccountModerationState(
	userId: string,
	adapter: PlatformStoreAdapter<AdminGovernanceDoc> = firebaseGovernanceAdapter,
): Promise<{
	history: Array<ModerationRecord>;
	restriction: {reason: string; byUserId: string; byUsername: string; at: string} | null;
	gifts: Array<GiftRecord>;
}> {
	const {doc} = await adapter.read();
	return {
		history: doc.moderationByUser[userId] ?? [],
		restriction: doc.restrictedUsers[userId] ?? null,
		gifts: doc.gifts.filter((g) => g.recipientUserId === userId),
	};
}

export async function getUserNotifications(
	userId: string,
	adapter: PlatformStoreAdapter<AdminGovernanceDoc> = firebaseGovernanceAdapter,
): Promise<Array<UserNotificationItem>> {
	const {doc} = await adapter.read();
	return (doc.notificationsByUser[userId] ?? []).filter((n) => !n.dismissed);
}

export async function markUserNotificationsRead(
	userId: string,
	notificationId?: string,
	adapter: PlatformStoreAdapter<AdminGovernanceDoc> = firebaseGovernanceAdapter,
): Promise<void> {
	await mutateTable('gov', adapter, (doc) => {
		const list = doc.notificationsByUser[userId];
		if (!list) return;
		for (const item of list) {
			if (!notificationId || item.id === notificationId) item.read = true;
		}
	});
}

export async function dismissUserNotification(
	userId: string,
	notificationId?: string,
	adapter: PlatformStoreAdapter<AdminGovernanceDoc> = firebaseGovernanceAdapter,
): Promise<void> {
	await mutateTable('gov', adapter, (doc) => {
		const list = doc.notificationsByUser[userId];
		if (!list) return;
		for (const item of list) {
			if (!notificationId || item.id === notificationId) {
				item.read = true;
				item.dismissed = true;
			}
		}
	});
}

export async function pushUserSecurityNotification(params: {
	userId: string;
	title: string;
	body: string;
	actionUrl?: string | null;
	adapter?: PlatformStoreAdapter<AdminGovernanceDoc>;
}): Promise<void> {
	const adapter = params.adapter ?? firebaseGovernanceAdapter;
	await mutateTable('gov', adapter, (doc) => {
		pushNotification(doc, params.userId, {
			type: 'security',
			title: params.title.slice(0, 120),
			body: params.body.slice(0, 400),
			actionUrl: params.actionUrl ?? 'sync://settings/devices',
		});
	});
}

// ===== BADGE MANAGEMENT (GRANT, REMOVE, OWNER-ONLY ENFORCEMENT, HISTORY) =====

export async function grantBadgeToUser(params: {
	actor: {userId: string; username: string; role: StaffRole; ipHash: string | null};
	targetUserId: string;
	targetUsername: string;
	targetIsOwner?: boolean;
	badgeId: string;
	reason?: string | null;
	confirmPrivileged?: boolean;
	alreadyOwned: boolean;
	applyGrant: () => Promise<void>;
	adapter?: PlatformStoreAdapter<AdminGovernanceDoc>;
}): Promise<{ok: true; record: BadgeActionRecord} | {ok: false; status: number; code: string; message: string}> {
	if (!hasPermission(params.actor.role, 'badges:manage')) {
		return {ok: false, status: 403, code: 'FORBIDDEN', message: 'You do not have permission to manage badges.'};
	}
	if (!checkPlatformRateLimit(`adm:${params.actor.userId}`, MAX_ADMIN_MUTATIONS_PER_MIN)) {
		return {ok: false, status: 429, code: 'RATE_LIMITED', message: 'Too many requests. Please wait a moment.'};
	}
	const badge = SYNC_BADGE_CATALOG.find((b) => b.id === params.badgeId);
	if (!badge) {
		return {ok: false, status: 404, code: 'UNKNOWN_BADGE', message: 'Badge does not exist in SYNC catalog.'};
	}
	const privileged = isOwnerOnlyBadgeId(badge.id);
	const adapter = params.adapter ?? firebaseGovernanceAdapter;

	if (privileged && params.actor.role !== 'owner') {
		await mutateTable('gov', adapter, (doc) => {
			pushAudit(doc, {
				actorUserId: params.actor.userId,
				actorUsername: params.actor.username,
				actorRole: params.actor.role,
				action: 'privileged_badge_denied',
				targetType: 'user',
				targetId: params.targetUserId,
				reason: `Blocked non-owner attempt to grant ${badge.name}`,
				metadata: {badge_id: badge.id, badge_name: badge.name, target_username: params.targetUsername, op: 'grant'},
				ipHash: params.actor.ipHash,
			});
		});
		return {
			ok: false,
			status: 403,
			code: 'OWNER_ONLY_BADGE',
			message: `Only the verified SYNC Owner can grant the ${badge.name} badge.`,
		};
	}
	if ((params.targetIsOwner || isOwnerAccount(params.targetUsername)) && params.actor.role !== 'owner') {
		return {
			ok: false,
			status: 403,
			code: 'OWNER_PROTECTED',
			message: 'Only the verified SYNC Owner can modify badges on the owner account.',
		};
	}
	if (privileged && !params.confirmPrivileged) {
		return {
			ok: false,
			status: 400,
			code: 'CONFIRMATION_REQUIRED',
			message: `Explicit confirmation is required to grant the privileged ${badge.name} badge.`,
		};
	}
	if (params.alreadyOwned) {
		return {
			ok: false,
			status: 409,
			code: 'ALREADY_OWNED',
			message: `${params.targetUsername} already owns the ${badge.name} badge.`,
		};
	}

	const cleanReason = typeof params.reason === 'string' && params.reason.trim() ? params.reason.trim().slice(0, 280) : null;
	await params.applyGrant();

	return mutateTable('gov', adapter, (doc) => {
		const record: BadgeActionRecord = {
			id: crypto.randomUUID(),
			action: 'granted',
			badgeId: badge.id,
			badgeName: badge.name,
			badgeCategory: badge.category,
			targetUserId: params.targetUserId,
			targetUsername: params.targetUsername,
			actorUserId: params.actor.userId,
			actorUsername: params.actor.username,
			actorRole: params.actor.role,
			reason: cleanReason,
			privileged,
			createdAt: new Date().toISOString(),
		};
		doc.badgeHistory.unshift(record);
		if (doc.badgeHistory.length > MAX_BADGE_HISTORY_STORED) {
			doc.badgeHistory = doc.badgeHistory.slice(0, MAX_BADGE_HISTORY_STORED);
		}
		pushNotification(doc, params.targetUserId, {
			type: 'gift',
			title: `New Badge: ${badge.name}`,
			body: cleanReason
				? `${params.actor.username} granted you the ${badge.name} badge: "${cleanReason}"`
				: `${params.actor.username} granted you the ${badge.name} badge on SYNC.`,
			itemId: badge.id,
			actionUrl: 'sync://settings/profile',
		});
		pushAudit(doc, {
			actorUserId: params.actor.userId,
			actorUsername: params.actor.username,
			actorRole: params.actor.role,
			action: privileged ? 'privileged_badge_granted' : 'badge_granted',
			targetType: 'user',
			targetId: params.targetUserId,
			reason: cleanReason ?? `Granted ${badge.name} badge`,
			metadata: {
				badge_id: badge.id,
				badge_name: badge.name,
				target_username: params.targetUsername,
				privileged,
			},
			ipHash: params.actor.ipHash,
		});
		return {ok: true as const, record};
	});
}

export async function removeBadgeFromUser(params: {
	actor: {userId: string; username: string; role: StaffRole; ipHash: string | null};
	targetUserId: string;
	targetUsername: string;
	targetIsOwner?: boolean;
	badgeId: string;
	reason?: string | null;
	confirmPrivileged?: boolean;
	currentlyOwned: boolean;
	applyRemove: () => Promise<void>;
	adapter?: PlatformStoreAdapter<AdminGovernanceDoc>;
}): Promise<{ok: true; record: BadgeActionRecord} | {ok: false; status: number; code: string; message: string}> {
	if (!hasPermission(params.actor.role, 'badges:manage')) {
		return {ok: false, status: 403, code: 'FORBIDDEN', message: 'You do not have permission to manage badges.'};
	}
	if (!checkPlatformRateLimit(`adm:${params.actor.userId}`, MAX_ADMIN_MUTATIONS_PER_MIN)) {
		return {ok: false, status: 429, code: 'RATE_LIMITED', message: 'Too many requests. Please wait a moment.'};
	}
	const badge = SYNC_BADGE_CATALOG.find((b) => b.id === params.badgeId);
	if (!badge) {
		return {ok: false, status: 404, code: 'UNKNOWN_BADGE', message: 'Badge does not exist in SYNC catalog.'};
	}
	const privileged = isOwnerOnlyBadgeId(badge.id);
	const adapter = params.adapter ?? firebaseGovernanceAdapter;

	if (privileged && params.actor.role !== 'owner') {
		await mutateTable('gov', adapter, (doc) => {
			pushAudit(doc, {
				actorUserId: params.actor.userId,
				actorUsername: params.actor.username,
				actorRole: params.actor.role,
				action: 'privileged_badge_denied',
				targetType: 'user',
				targetId: params.targetUserId,
				reason: `Blocked non-owner attempt to remove ${badge.name}`,
				metadata: {badge_id: badge.id, badge_name: badge.name, target_username: params.targetUsername, op: 'remove'},
				ipHash: params.actor.ipHash,
			});
		});
		return {
			ok: false,
			status: 403,
			code: 'OWNER_ONLY_BADGE',
			message: `Only the verified SYNC Owner can remove the ${badge.name} badge.`,
		};
	}
	if ((params.targetIsOwner || isOwnerAccount(params.targetUsername)) && params.actor.role !== 'owner') {
		return {
			ok: false,
			status: 403,
			code: 'OWNER_PROTECTED',
			message: 'Only the verified SYNC Owner can remove badges from the owner account.',
		};
	}
	if (privileged && !params.confirmPrivileged) {
		return {
			ok: false,
			status: 400,
			code: 'CONFIRMATION_REQUIRED',
			message: `Explicit confirmation is required to remove the privileged ${badge.name} badge.`,
		};
	}
	if (!params.currentlyOwned) {
		return {
			ok: false,
			status: 404,
			code: 'NOT_OWNED',
			message: `${params.targetUsername} does not currently own the ${badge.name} badge.`,
		};
	}

	const cleanReason = typeof params.reason === 'string' && params.reason.trim() ? params.reason.trim().slice(0, 280) : null;
	await params.applyRemove();

	return mutateTable('gov', adapter, (doc) => {
		const record: BadgeActionRecord = {
			id: crypto.randomUUID(),
			action: 'removed',
			badgeId: badge.id,
			badgeName: badge.name,
			badgeCategory: badge.category,
			targetUserId: params.targetUserId,
			targetUsername: params.targetUsername,
			actorUserId: params.actor.userId,
			actorUsername: params.actor.username,
			actorRole: params.actor.role,
			reason: cleanReason,
			privileged,
			createdAt: new Date().toISOString(),
		};
		doc.badgeHistory.unshift(record);
		if (doc.badgeHistory.length > MAX_BADGE_HISTORY_STORED) {
			doc.badgeHistory = doc.badgeHistory.slice(0, MAX_BADGE_HISTORY_STORED);
		}
		pushAudit(doc, {
			actorUserId: params.actor.userId,
			actorUsername: params.actor.username,
			actorRole: params.actor.role,
			action: privileged ? 'privileged_badge_removed' : 'badge_removed',
			targetType: 'user',
			targetId: params.targetUserId,
			reason: cleanReason ?? `Removed ${badge.name} badge`,
			metadata: {
				badge_id: badge.id,
				badge_name: badge.name,
				target_username: params.targetUsername,
				privileged,
			},
			ipHash: params.actor.ipHash,
		});
		return {ok: true as const, record};
	});
}

export async function getBadgeHistory(
	targetUserId?: string | null,
	adapter: PlatformStoreAdapter<AdminGovernanceDoc> = firebaseGovernanceAdapter,
): Promise<Array<BadgeActionRecord>> {
	const {doc} = await adapter.read();
	if (targetUserId) {
		return doc.badgeHistory.filter((entry) => entry.targetUserId === targetUserId);
	}
	return doc.badgeHistory;
}

export async function auditExternalAdminEvent(params: {
	actor: {userId: string; username: string; role: StaffRole; ipHash: string | null};
	action: string;
	targetType: AdminAuditLogEntry['targetType'];
	targetId: string;
	reason: string | null;
	metadata?: Record<string, string | number | boolean | null>;
	badgeRecord?: Omit<BadgeActionRecord, 'id' | 'createdAt'>;
	adapter?: PlatformStoreAdapter<AdminGovernanceDoc>;
}): Promise<void> {
	const adapter = params.adapter ?? firebaseGovernanceAdapter;
	await mutateTable('gov', adapter, (doc) => {
		if (params.badgeRecord) {
			doc.badgeHistory.unshift({
				id: crypto.randomUUID(),
				createdAt: new Date().toISOString(),
				...params.badgeRecord,
			});
			if (doc.badgeHistory.length > MAX_BADGE_HISTORY_STORED) {
				doc.badgeHistory = doc.badgeHistory.slice(0, MAX_BADGE_HISTORY_STORED);
			}
		}
		pushAudit(doc, {
			actorUserId: params.actor.userId,
			actorUsername: params.actor.username,
			actorRole: params.actor.role,
			action: params.action,
			targetType: params.targetType,
			targetId: params.targetId,
			reason: params.reason,
			metadata: params.metadata ?? {},
			ipHash: params.actor.ipHash,
		});
	});
}

// ===== PRIVACY-SAFE CASE-BASED REPORTS =====

export async function fileSyncReport(params: {
	reporterUserId: string;
	reporterUsername: string;
	reportType: 'message' | 'user' | 'guild';
	category: string;
	reason: string;
	targetUserId?: string | null;
	targetUsername?: string | null;
	targetGuildId?: string | null;
	targetChannelId?: string | null;
	targetMessageId?: string | null;
	capturedContext?: string | null;
	adapter?: PlatformStoreAdapter<AdminGovernanceDoc>;
}): Promise<{ok: true; report: SyncModerationReport} | {ok: false; status: number; message: string}> {
	const cleanReason = params.reason.trim();
	if (cleanReason.length < 5 || cleanReason.length > 1000) {
		return {ok: false, status: 400, message: 'Provide a report description between 5 and 1000 characters.'};
	}
	if (!checkPlatformRateLimit(`report:${params.reporterUserId}`, 10)) {
		return {ok: false, status: 429, message: 'Too many reports submitted recently.'};
	}
	const adapter = params.adapter ?? firebaseGovernanceAdapter;
	return mutateTable('gov', adapter, (doc) => {
		const nowIso = new Date().toISOString();
		const report: SyncModerationReport = {
			reportId: crypto.randomUUID(),
			reportType: params.reportType,
			status: 'open',
			category: params.category.trim().slice(0, 64) || 'other',
			reason: cleanReason,
			reporterUserId: params.reporterUserId,
			reporterUsername: params.reporterUsername,
			targetUserId: params.targetUserId ?? null,
			targetUsername: params.targetUsername ?? null,
			targetGuildId: params.targetGuildId ?? null,
			targetChannelId: params.targetChannelId ?? null,
			targetMessageId: params.targetMessageId ?? null,
			capturedContext: params.capturedContext ? params.capturedContext.slice(0, 2000) : null,
			resolutionNote: null,
			resolvedByUserId: null,
			resolvedByUsername: null,
			resolvedAt: null,
			notes: [],
			createdAt: nowIso,
			updatedAt: nowIso,
		};
		doc.reportsById[report.reportId] = report;
		return {ok: true as const, report};
	});
}

export async function listSyncReports(params: {
	actorRole: StaffRole;
	status?: string;
	reportType?: string;
	adapter?: PlatformStoreAdapter<AdminGovernanceDoc>;
}): Promise<Array<Omit<SyncModerationReport, 'capturedContext'> & {hasCapturedContext: boolean}>> {
	const adapter = params.adapter ?? firebaseGovernanceAdapter;
	const {doc} = await adapter.read();
	const includeReporter = hasPermission(params.actorRole, 'reports:view_pii');
	return Object.values(doc.reportsById)
		.filter((r) => {
			if (params.status && params.status !== 'all' && r.status !== params.status) return false;
			if (params.reportType && params.reportType !== 'all' && r.reportType !== params.reportType) return false;
			return true;
		})
		.sort((a, b) => b.createdAt.localeCompare(a.createdAt))
		.map(({capturedContext, ...rest}) => ({
			...rest,
			reporterUsername: includeReporter ? rest.reporterUsername : 'Protected reporter',
			reporterUserId: includeReporter ? rest.reporterUserId : 'redacted',
			hasCapturedContext: Boolean(capturedContext),
		}));
}

export async function accessSyncReportCase(params: {
	reportId: string;
	accessReason: string;
	actor: {userId: string; username: string; role: StaffRole; ipHash: string | null};
	adapter?: PlatformStoreAdapter<AdminGovernanceDoc>;
}): Promise<{ok: true; report: SyncModerationReport} | {ok: false; status: number; message: string}> {
	if (!hasPermission(params.actor.role, 'reports:view')) {
		return {ok: false, status: 403, message: 'Missing reports:view permission.'};
	}
	const cleanReason = params.accessReason.trim();
	if (cleanReason.length < 4) {
		return {
			ok: false,
			status: 400,
			message: 'Provide an investigation reason (at least 4 characters) to open a reported case.',
		};
	}
	const adapter = params.adapter ?? firebaseGovernanceAdapter;
	const includeReporter = hasPermission(params.actor.role, 'reports:view_pii');
	return mutateTable('gov', adapter, (doc) => {
		const report = doc.reportsById[params.reportId];
		if (!report) {
			return {ok: false as const, status: 404, message: 'Report case not found.'};
		}
		pushAudit(doc, {
			actorUserId: params.actor.userId,
			actorUsername: params.actor.username,
			actorRole: params.actor.role,
			action: 'report_case_accessed',
			targetType: 'report',
			targetId: params.reportId,
			reason: cleanReason.slice(0, 300),
			metadata: {report_type: report.reportType, status: report.status},
			ipHash: params.actor.ipHash,
		});
		return {
			ok: true as const,
			report: {
				...report,
				reporterUsername: includeReporter ? report.reporterUsername : 'Protected reporter',
				reporterUserId: includeReporter ? report.reporterUserId : 'redacted',
			},
		};
	});
}

export async function updateSyncReportCase(params: {
	reportId: string;
	status?: SyncModerationReport['status'];
	resolutionNote?: string | null;
	addNote?: string | null;
	actor: {userId: string; username: string; role: StaffRole; ipHash: string | null};
	adapter?: PlatformStoreAdapter<AdminGovernanceDoc>;
}): Promise<{ok: true; report: SyncModerationReport} | {ok: false; status: number; message: string}> {
	if (!hasPermission(params.actor.role, 'reports:resolve')) {
		return {ok: false, status: 403, message: 'Missing reports:resolve permission.'};
	}
	const adapter = params.adapter ?? firebaseGovernanceAdapter;
	return mutateTable('gov', adapter, (doc) => {
		const report = doc.reportsById[params.reportId];
		if (!report) {
			return {ok: false as const, status: 404, message: 'Report case not found.'};
		}
		const nowIso = new Date().toISOString();
		if (params.addNote && params.addNote.trim()) {
			report.notes.push({
				id: crypto.randomUUID(),
				at: nowIso,
				byUserId: params.actor.userId,
				byUsername: params.actor.username,
				body: params.addNote.trim().slice(0, 1000),
			});
		}
		if (params.status && ['open', 'reviewing', 'resolved', 'dismissed'].includes(params.status)) {
			report.status = params.status;
			if (params.status === 'resolved' || params.status === 'dismissed') {
				report.resolvedAt = nowIso;
				report.resolvedByUserId = params.actor.userId;
				report.resolvedByUsername = params.actor.username;
			}
		}
		if (params.resolutionNote !== undefined) {
			report.resolutionNote = params.resolutionNote ? params.resolutionNote.trim().slice(0, 1000) : null;
		}
		report.updatedAt = nowIso;
		pushAudit(doc, {
			actorUserId: params.actor.userId,
			actorUsername: params.actor.username,
			actorRole: params.actor.role,
			action: 'report_case_updated',
			targetType: 'report',
			targetId: params.reportId,
			reason: report.resolutionNote ?? params.addNote ?? `Status -> ${report.status}`,
			metadata: {status: report.status},
			ipHash: params.actor.ipHash,
		});
		return {ok: true as const, report: structuredClone(report)};
	});
}

// ===== READ HELPERS =====

export async function getGovernanceSnapshot(
	adapter: PlatformStoreAdapter<AdminGovernanceDoc> = firebaseGovernanceAdapter,
): Promise<{
	auditLog: Array<AdminAuditLogEntry>;
	gifts: Array<GiftRecord>;
	staffRoles: Array<StaffRoleAssignment>;
	openReportsCount: number;
	totalReportsCount: number;
	restrictedCount: number;
}> {
	const {doc} = await adapter.read();
	const reports = Object.values(doc.reportsById);
	return {
		auditLog: [...doc.auditLog].reverse(),
		gifts: doc.gifts,
		staffRoles: Object.values(doc.staffRoles),
		openReportsCount: reports.filter((r) => r.status === 'open' || r.status === 'reviewing').length,
		totalReportsCount: reports.length,
		restrictedCount: Object.keys(doc.restrictedUsers).length,
	};
}

export async function recordAdminAuditEvent(params: {
	actor: {userId: string; username: string; role: StaffRole; ipHash: string | null};
	action: string;
	targetType: AdminAuditLogEntry['targetType'];
	targetId: string;
	reason?: string | null;
	metadata?: Record<string, string | number | boolean | null>;
	adapter?: PlatformStoreAdapter<AdminGovernanceDoc>;
}): Promise<void> {
	const adapter = params.adapter ?? firebaseGovernanceAdapter;
	await mutateTable('gov', adapter, (doc) => {
		pushAudit(doc, {
			actorUserId: params.actor.userId,
			actorUsername: params.actor.username,
			actorRole: params.actor.role,
			action: params.action,
			targetType: params.targetType,
			targetId: params.targetId,
			reason: params.reason ?? null,
			metadata: params.metadata ?? {},
			ipHash: params.actor.ipHash,
		});
	});
}

// ===== DYNAMIC ISLAND SYNCED USER PREFERENCES =====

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

const USER_PREFS_TABLE = 'sync_user_preferences';
const VALID_POSITION_PRESETS = new Set<DynamicIslandPositionPreset>([
	'top-center',
	'top-left',
	'top-right',
	'bottom-center',
	'bottom-left',
	'bottom-right',
	'custom',
]);

interface UserPreferencesDoc {
	version: 1;
	dynamicIslandByUser: Record<string, DynamicIslandPreferences>;
}

export function defaultDynamicIslandPreferences(): DynamicIslandPreferences {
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

function sanitizeUnitCoord(v: unknown): number | null {
	if (typeof v !== 'number' || !Number.isFinite(v)) return null;
	return Math.max(0.02, Math.min(0.98, Math.round(v * 1000) / 1000));
}

export function sanitizeDynamicIslandPatch(
	base: DynamicIslandPreferences,
	raw: Record<string, unknown>,
): DynamicIslandPreferences {
	const next: DynamicIslandPreferences = {
		...base,
		activities: {...base.activities},
		adminCategories: {...base.adminCategories},
		updatedAt: new Date().toISOString(),
	};
	if (typeof raw.enabled === 'boolean') next.enabled = raw.enabled;
	if (typeof raw.positionPreset === 'string' && VALID_POSITION_PRESETS.has(raw.positionPreset as DynamicIslandPositionPreset)) {
		next.positionPreset = raw.positionPreset as DynamicIslandPositionPreset;
		if (next.positionPreset !== 'custom') {
			next.customX = null;
			next.customY = null;
		}
	}
	if (raw.customX === null) next.customX = null;
	else if (raw.customX !== undefined) next.customX = sanitizeUnitCoord(raw.customX);
	if (raw.customY === null) next.customY = null;
	else if (raw.customY !== undefined) next.customY = sanitizeUnitCoord(raw.customY);
	if (raw.collapsedStyle === 'pill' || raw.collapsedStyle === 'compact' || raw.collapsedStyle === 'minimal') {
		next.collapsedStyle = raw.collapsedStyle;
	}
	if (raw.animationIntensity === 'smooth' || raw.animationIntensity === 'subtle' || raw.animationIntensity === 'off') {
		next.animationIntensity = raw.animationIntensity;
	}
	if (typeof raw.autoCollapseSeconds === 'number' && Number.isFinite(raw.autoCollapseSeconds)) {
		const n = Math.round(raw.autoCollapseSeconds);
		next.autoCollapseSeconds = n <= 0 ? 0 : Math.min(30, Math.max(3, n));
	}
	if (typeof raw.tempDurationSeconds === 'number' && Number.isFinite(raw.tempDurationSeconds)) {
		next.tempDurationSeconds = Math.min(20, Math.max(3, Math.round(raw.tempDurationSeconds)));
	}
	if (raw.activities && typeof raw.activities === 'object') {
		const a = raw.activities as Record<string, unknown>;
		if (typeof a.calls === 'boolean') next.activities.calls = a.calls;
		if (typeof a.incomingCalls === 'boolean') next.activities.incomingCalls = a.incomingCalls;
		if (typeof a.uploads === 'boolean') next.activities.uploads = a.uploads;
		if (typeof a.unreads === 'boolean') next.activities.unreads = a.unreads;
		if (typeof a.adminUpdates === 'boolean') next.activities.adminUpdates = a.adminUpdates;
	}
	if (raw.adminCategories && typeof raw.adminCategories === 'object') {
		const c = raw.adminCategories as Record<string, unknown>;
		if (typeof c.community === 'boolean') next.adminCategories.community = c.community;
		if (typeof c.gift === 'boolean') next.adminCategories.gift = c.gift;
		if (typeof c.warning === 'boolean') next.adminCategories.warning = c.warning;
		if (typeof c.security === 'boolean') next.adminCategories.security = c.security;
		if (typeof c.system === 'boolean') next.adminCategories.system = c.system;
	}
	return next;
}

function emptyUserPrefsDoc(): UserPreferencesDoc {
	return {version: 1, dynamicIslandByUser: {}};
}

function parseUserPrefsDoc(rawJson: string | null): UserPreferencesDoc {
	if (!rawJson) return emptyUserPrefsDoc();
	try {
		const p = JSON.parse(rawJson) as Partial<UserPreferencesDoc>;
		return {
			version: 1,
			dynamicIslandByUser:
				p.dynamicIslandByUser && typeof p.dynamicIslandByUser === 'object' ? p.dynamicIslandByUser : {},
		};
	} catch (err) {
		Logger.warn({err}, '[SYNC Platform] Failed to parse sync_user_preferences; resetting');
		return emptyUserPrefsDoc();
	}
}

const memUserPrefs = {doc: emptyUserPrefsDoc(), etag: 'mem-0'};

export const firebaseUserPrefsAdapter: PlatformStoreAdapter<UserPreferencesDoc> = {
	async read() {
		if (!isFirebaseConfigured()) {
			return {doc: structuredClone(memUserPrefs.doc), etag: memUserPrefs.etag};
		}
		const res = await getFirebaseTable(USER_PREFS_TABLE);
		return {doc: parseUserPrefsDoc(res.rawJson), etag: res.etag};
	},
	async write(doc, etag) {
		if (!isFirebaseConfigured()) {
			if (etag !== null && etag !== memUserPrefs.etag) {
				throw new FirebaseCasConflictError('In-memory CAS conflict');
			}
			memUserPrefs.doc = structuredClone(doc);
			memUserPrefs.etag = `mem-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
			return {etag: memUserPrefs.etag};
		}
		return putFirebaseTable(USER_PREFS_TABLE, JSON.stringify(doc), etag);
	},
};

export async function getDynamicIslandPreferences(
	userId: string,
	adapter: PlatformStoreAdapter<UserPreferencesDoc> = firebaseUserPrefsAdapter,
): Promise<DynamicIslandPreferences> {
	const {doc} = await adapter.read();
	const stored = doc.dynamicIslandByUser[userId];
	if (!stored) return defaultDynamicIslandPreferences();
	return sanitizeDynamicIslandPatch(defaultDynamicIslandPreferences(), stored as unknown as Record<string, unknown>);
}

export async function saveDynamicIslandPreferences(
	userId: string,
	patch: Record<string, unknown>,
	adapter: PlatformStoreAdapter<UserPreferencesDoc> = firebaseUserPrefsAdapter,
): Promise<DynamicIslandPreferences> {
	return mutateTable('user-prefs', adapter, (doc) => {
		const current = doc.dynamicIslandByUser[userId]
			? sanitizeDynamicIslandPatch(
					defaultDynamicIslandPreferences(),
					doc.dynamicIslandByUser[userId] as unknown as Record<string, unknown>,
				)
			: defaultDynamicIslandPreferences();
		const updated = sanitizeDynamicIslandPatch(current, patch);
		doc.dynamicIslandByUser[userId] = updated;
		return updated;
	});
}

export async function resetDynamicIslandPreferences(
	userId: string,
	adapter: PlatformStoreAdapter<UserPreferencesDoc> = firebaseUserPrefsAdapter,
): Promise<DynamicIslandPreferences> {
	return mutateTable('user-prefs', adapter, (doc) => {
		delete doc.dynamicIslandByUser[userId];
		return defaultDynamicIslandPreferences();
	});
}

export async function listSynciaBroadcasts(
	adapter: PlatformStoreAdapter<AdminGovernanceDoc> = firebaseGovernanceAdapter,
): Promise<Array<SynciaBroadcastRecord>> {
	const {doc} = await adapter.read();
	return [...doc.broadcasts];
}

export async function findSynciaBroadcastByIdempotencyKey(
	idempotencyKey: string,
	adapter: PlatformStoreAdapter<AdminGovernanceDoc> = firebaseGovernanceAdapter,
): Promise<SynciaBroadcastRecord | null> {
	const trimmed = idempotencyKey.trim();
	if (!trimmed) return null;
	const {doc} = await adapter.read();
	return doc.broadcasts.find((b) => b.idempotencyKey === trimmed) ?? null;
}

export async function recordSynciaBroadcast(
	params: {
		actor: {userId: string; username: string; role: StaffRole; ipHash: string | null};
		mode: 'all' | 'test';
		content: string;
		idempotencyKey?: string | null;
		totalEligible: number;
		sentCount: number;
		skippedCount: number;
		failedCount: number;
	},
	adapter: PlatformStoreAdapter<AdminGovernanceDoc> = firebaseGovernanceAdapter,
): Promise<SynciaBroadcastRecord> {
	return mutateTable('governance', adapter, (doc) => {
		const record: SynciaBroadcastRecord = {
			broadcastId: crypto.randomUUID(),
			idempotencyKey: params.idempotencyKey?.trim() || null,
			mode: params.mode,
			content: params.content,
			actorUserId: params.actor.userId,
			actorUsername: params.actor.username,
			totalEligible: params.totalEligible,
			sentCount: params.sentCount,
			skippedCount: params.skippedCount,
			failedCount: params.failedCount,
			createdAt: new Date().toISOString(),
		};
		doc.broadcasts.unshift(record);
		if (doc.broadcasts.length > MAX_BROADCAST_HISTORY_STORED) {
			doc.broadcasts = doc.broadcasts.slice(0, MAX_BROADCAST_HISTORY_STORED);
		}
		pushAudit(doc, {
			actorUserId: params.actor.userId,
			actorUsername: params.actor.username,
			actorRole: params.actor.role,
			action: params.mode === 'test' ? 'syncia_broadcast_test' : 'syncia_broadcast_sent',
			targetType: 'broadcast',
			targetId: record.broadcastId,
			reason: params.content.length > 140 ? `${params.content.slice(0, 140)}…` : params.content,
			metadata: {
				mode: params.mode,
				total_eligible: params.totalEligible,
				sent_count: params.sentCount,
				skipped_count: params.skippedCount,
				failed_count: params.failedCount,
			},
			ipHash: params.actor.ipHash,
		});
		return record;
	});
}

export async function recordRewardsAuditEvent(
	params: {
		actor: {userId: string; username: string; role: StaffRole; ipHash: string | null};
		action: string;
		targetType: AdminAuditLogEntry['targetType'];
		targetId: string;
		reason: string;
		metadata?: Record<string, string | number | boolean | null>;
	},
	adapter: PlatformStoreAdapter<AdminGovernanceDoc> = firebaseGovernanceAdapter,
): Promise<AdminAuditLogEntry> {
	return mutateTable('governance', adapter, (doc) =>
		pushAudit(doc, {
			actorUserId: params.actor.userId,
			actorUsername: params.actor.username,
			actorRole: params.actor.role,
			action: params.action,
			targetType: params.targetType,
			targetId: params.targetId,
			reason: params.reason,
			metadata: params.metadata ?? {},
			ipHash: params.actor.ipHash,
		}),
	);
}

export function resetPlatformTestState(): void {
	memSubmissions.doc = emptySubmissionsDoc();
	memSubmissions.etag = 'mem-0';
	memGovernance.doc = emptyGovernanceDoc();
	memGovernance.etag = 'mem-0';
	memUserPrefs.doc = emptyUserPrefsDoc();
	memUserPrefs.etag = 'mem-0';
	rateBuckets.clear();
}
