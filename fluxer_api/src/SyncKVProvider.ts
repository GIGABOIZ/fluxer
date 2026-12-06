// SPDX-License-Identifier: AGPL-3.0-or-later

import crypto from 'node:crypto';
import type {ISnowflakeService} from '@app/api/infrastructure/ISnowflakeService';
import type {
	IKVPipeline,
	IKVProvider,
	IKVSubscription,
	KVPurgeBatchResult,
	KVRateLimitResult,
} from '@pkgs/kv_client/src/IKVProvider';
import {FLUXER_EPOCH} from '@fluxer/snowflake/src/Snowflake';
import {parseRangeByScoreArguments, parseSetArguments} from '@pkgs/kv_client/src/KVCommandArguments';

/**
 * Generates collision-resistant 64-bit snowflakes across concurrent serverless instances
 * without requiring an external NATS snowflake coordinator.
 */
export class SyncSnowflakeService implements ISnowflakeService {
	private readonly workerBits: bigint;
	private lastTimestampMs = 0n;
	private sequence = 0n;

	constructor() {
		const rand = crypto.randomBytes(2);
		const rawWorkerId = BigInt(((rand[0]! << 8) | rand[1]!) & 0x3ff);
		this.workerBits = rawWorkerId << 12n;
	}

	async initialize(): Promise<void> {}

	async shutdown(): Promise<void> {}

	private nextId(): bigint {
		let now = BigInt(Date.now());
		if (now < this.lastTimestampMs) {
			now = this.lastTimestampMs;
		}
		if (now === this.lastTimestampMs) {
			this.sequence = (this.sequence + 1n) & 0xfffn;
			if (this.sequence === 0n) {
				while (BigInt(Date.now()) <= this.lastTimestampMs) {
					// Wait for next millisecond tick
				}
				now = BigInt(Date.now());
			}
		} else {
			this.sequence = 0n;
		}
		this.lastTimestampMs = now;
		return ((now - FLUXER_EPOCH) << 22n) | this.workerBits | this.sequence;
	}

	async generate(): Promise<bigint> {
		return this.nextId();
	}

	async generateForChannel(_channelId: string | bigint): Promise<bigint> {
		return this.nextId();
	}
}

type MessageCallback = (channel: string, message: string) => void;
type ErrorCallback = (error: Error) => void;

class SyncKVSubscription implements IKVSubscription {
	private readonly messageCallbacks = new Set<MessageCallback>();
	private readonly errorCallbacks = new Set<ErrorCallback>();
	private readonly subscribed = new Set<string>();

	constructor(private readonly owner: SyncKVProvider) {}

	async connect(): Promise<void> {}

	on(event: 'message' | 'error', callback: MessageCallback | ErrorCallback): void {
		if (event === 'message') this.messageCallbacks.add(callback as MessageCallback);
		else this.errorCallbacks.add(callback as ErrorCallback);
	}

	off(event: 'message' | 'error', callback: MessageCallback | ErrorCallback): void {
		if (event === 'message') this.messageCallbacks.delete(callback as MessageCallback);
		else this.errorCallbacks.delete(callback as ErrorCallback);
	}

	deliver(channel: string, message: string): void {
		if (!this.subscribed.has(channel)) return;
		for (const cb of this.messageCallbacks) {
			cb(channel, message);
		}
	}

	async subscribe(...channels: Array<string>): Promise<void> {
		for (const ch of channels) {
			this.subscribed.add(ch);
		}
	}

	async quit(): Promise<void> {
		this.owner.removeSubscription(this);
	}

	async disconnect(): Promise<void> {
		this.owner.removeSubscription(this);
	}
}

function globToRegExp(pattern: string): RegExp {
	const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.');
	return new RegExp(`^${escaped}$`);
}

function parseRangeBound(bound: string | number): {value: number; exclusive: boolean} {
	if (typeof bound === 'number') {
		return {value: bound, exclusive: false};
	}
	const trimmed = bound.trim();
	if (trimmed === '-inf') return {value: Number.NEGATIVE_INFINITY, exclusive: false};
	if (trimmed === '+inf' || trimmed === 'inf') return {value: Number.POSITIVE_INFINITY, exclusive: false};
	if (trimmed.startsWith('(')) {
		return {value: Number(trimmed.slice(1)), exclusive: true};
	}
	return {value: Number(trimmed), exclusive: false};
}

/**
 * Self-contained in-memory IKVProvider without test framework dependencies.
 */
export class SyncKVProvider implements IKVProvider {
	private readonly stringStore = new Map<string, string>();
	private readonly setStore = new Map<string, Set<string>>();
	private readonly zsetStore = new Map<string, Map<string, number>>();
	private readonly listStore = new Map<string, Array<string>>();
	private readonly hashStore = new Map<string, Map<string, string>>();
	private readonly expiries = new Map<string, number>();
	private readonly locks = new Map<string, {token: string; expiresAt: number}>();
	private readonly rateBuckets = new Map<string, {count: number; resetAtMs: number}>();
	private readonly subscriptions = new Set<SyncKVSubscription>();

	removeSubscription(sub: SyncKVSubscription): void {
		this.subscriptions.delete(sub);
	}

	private evictIfExpired(key: string): boolean {
		const exp = this.expiries.get(key);
		if (exp !== undefined && Date.now() >= exp) {
			this.deleteKeyInternal(key);
			return true;
		}
		return false;
	}

	private deleteKeyInternal(key: string): boolean {
		const existed =
			this.stringStore.delete(key) ||
			this.setStore.delete(key) ||
			this.zsetStore.delete(key) ||
			this.listStore.delete(key) ||
			this.hashStore.delete(key);
		this.expiries.delete(key);
		return existed;
	}

	private keyExists(key: string): boolean {
		this.evictIfExpired(key);
		return (
			this.stringStore.has(key) ||
			this.setStore.has(key) ||
			this.zsetStore.has(key) ||
			this.listStore.has(key) ||
			this.hashStore.has(key)
		);
	}

	async get(key: string): Promise<string | null> {
		this.evictIfExpired(key);
		return this.stringStore.get(key) ?? null;
	}

	async set(key: string, value: string, ...args: Array<string | number>): Promise<string | null> {
		const {ttlSeconds, useNx} = parseSetArguments(args);
		if (useNx && this.keyExists(key)) {
			return null;
		}
		this.stringStore.set(key, value);
		if (ttlSeconds !== undefined) this.expiries.set(key, Date.now() + ttlSeconds * 1000);
		else this.expiries.delete(key);
		return 'OK';
	}

	async setex(key: string, ttlSeconds: number, value: string): Promise<void> {
		this.stringStore.set(key, value);
		this.expiries.set(key, Date.now() + ttlSeconds * 1000);
	}

	async setnx(key: string, value: string, ttlSeconds?: number): Promise<boolean> {
		if (this.keyExists(key)) return false;
		this.stringStore.set(key, value);
		if (ttlSeconds !== undefined) this.expiries.set(key, Date.now() + ttlSeconds * 1000);
		else this.expiries.delete(key);
		return true;
	}

	async mget(...keys: Array<string>): Promise<Array<string | null>> {
		return keys.map((key) => {
			this.evictIfExpired(key);
			return this.stringStore.get(key) ?? null;
		});
	}

	async del(...keys: Array<string>): Promise<number> {
		let deleted = 0;
		for (const key of keys) {
			if (this.deleteKeyInternal(key)) deleted += 1;
		}
		return deleted;
	}

	async exists(key: string): Promise<number> {
		return this.keyExists(key) ? 1 : 0;
	}

	async expire(key: string, ttlSeconds: number): Promise<number> {
		if (!this.keyExists(key)) return 0;
		this.expiries.set(key, Date.now() + ttlSeconds * 1000);
		return 1;
	}

	async ttl(key: string): Promise<number> {
		if (!this.keyExists(key)) return -2;
		const exp = this.expiries.get(key);
		if (exp === undefined) return -1;
		return Math.max(0, Math.ceil((exp - Date.now()) / 1000));
	}

	async incr(key: string): Promise<number> {
		this.evictIfExpired(key);
		const current = Number(this.stringStore.get(key) ?? '0');
		const next = (Number.isFinite(current) ? current : 0) + 1;
		this.stringStore.set(key, String(next));
		return next;
	}

	async getdel(key: string): Promise<string | null> {
		this.evictIfExpired(key);
		const val = this.stringStore.get(key) ?? null;
		this.deleteKeyInternal(key);
		return val;
	}

	async sadd(key: string, ...members: Array<string>): Promise<number> {
		this.evictIfExpired(key);
		let set = this.setStore.get(key);
		if (!set) {
			set = new Set();
			this.setStore.set(key, set);
		}
		let added = 0;
		for (const member of members) {
			if (!set.has(member)) {
				set.add(member);
				added += 1;
			}
		}
		return added;
	}

	async srem(key: string, ...members: Array<string>): Promise<number> {
		this.evictIfExpired(key);
		const set = this.setStore.get(key);
		if (!set) return 0;
		let removed = 0;
		for (const member of members) {
			if (set.delete(member)) removed += 1;
		}
		return removed;
	}

	async smembers(key: string): Promise<Array<string>> {
		this.evictIfExpired(key);
		return Array.from(this.setStore.get(key) ?? []);
	}

	async sismember(key: string, member: string): Promise<number> {
		this.evictIfExpired(key);
		return this.setStore.get(key)?.has(member) ? 1 : 0;
	}

	async scard(key: string): Promise<number> {
		this.evictIfExpired(key);
		return this.setStore.get(key)?.size ?? 0;
	}

	async zadd(key: string, ...scoreMembers: Array<number | string>): Promise<number> {
		this.evictIfExpired(key);
		let zset = this.zsetStore.get(key);
		if (!zset) {
			zset = new Map();
			this.zsetStore.set(key, zset);
		}
		let added = 0;
		for (let i = 0; i + 1 < scoreMembers.length; i += 2) {
			const score = Number(scoreMembers[i]);
			const member = String(scoreMembers[i + 1]);
			if (!zset.has(member)) added += 1;
			zset.set(member, score);
		}
		return added;
	}

	async zrem(key: string, ...members: Array<string>): Promise<number> {
		this.evictIfExpired(key);
		const zset = this.zsetStore.get(key);
		if (!zset) return 0;
		let removed = 0;
		for (const member of members) {
			if (zset.delete(member)) removed += 1;
		}
		return removed;
	}

	async zcard(key: string): Promise<number> {
		this.evictIfExpired(key);
		return this.zsetStore.get(key)?.size ?? 0;
	}

	async zrangebyscore(
		key: string,
		min: string | number,
		max: string | number,
		...args: Array<string | number>
	): Promise<Array<string>> {
		this.evictIfExpired(key);
		const zset = this.zsetStore.get(key);
		if (!zset) return [];
		const minBound = parseRangeBound(min);
		const maxBound = parseRangeBound(max);
		const withScores = args.some((arg) => typeof arg === 'string' && arg.toUpperCase() === 'WITHSCORES');
		const filteredArgs = withScores
			? args.filter((arg) => !(typeof arg === 'string' && arg.toUpperCase() === 'WITHSCORES'))
			: args;
		const {limit} = parseRangeByScoreArguments(filteredArgs);
		const filtered = [...zset.entries()]
			.filter(([, score]) => {
				const aboveMin = minBound.exclusive ? score > minBound.value : score >= minBound.value;
				const belowMax = maxBound.exclusive ? score < maxBound.value : score <= maxBound.value;
				return aboveMin && belowMax;
			})
			.sort((a, b) => a[1] - b[1] || a[0].localeCompare(b[0]));
		const sliced = limit ? filtered.slice(limit.offset, limit.offset + limit.count) : filtered;
		if (!withScores) return sliced.map(([member]) => member);
		const result: Array<string> = [];
		for (const [member, score] of sliced) {
			result.push(member, String(score));
		}
		return result;
	}

	async rpush(key: string, ...values: Array<string>): Promise<number> {
		this.evictIfExpired(key);
		let list = this.listStore.get(key);
		if (!list) {
			list = [];
			this.listStore.set(key, list);
		}
		list.push(...values);
		return list.length;
	}

	async lpop(key: string, count?: number): Promise<Array<string>> {
		this.evictIfExpired(key);
		const list = this.listStore.get(key);
		if (!list || list.length === 0) return [];
		return list.splice(0, count ?? 1);
	}

	async llen(key: string): Promise<number> {
		this.evictIfExpired(key);
		return this.listStore.get(key)?.length ?? 0;
	}

	async lrange(key: string, start: number, stop: number): Promise<Array<string>> {
		this.evictIfExpired(key);
		const list = this.listStore.get(key);
		if (!list || list.length === 0) return [];
		const len = list.length;
		const normStart = Math.max(0, start < 0 ? len + start : start);
		const normStop = Math.min(len - 1, stop < 0 ? len + stop : stop);
		if (normStart > normStop) return [];
		return list.slice(normStart, normStop + 1);
	}

	async ltrim(key: string, start: number, stop: number): Promise<void> {
		this.evictIfExpired(key);
		const list = this.listStore.get(key);
		if (!list) return;
		const len = list.length;
		const normStart = Math.max(0, start < 0 ? len + start : start);
		const normStop = Math.min(len - 1, stop < 0 ? len + stop : stop);
		if (normStart > normStop) {
			list.length = 0;
			return;
		}
		const trimmed = list.slice(normStart, normStop + 1);
		list.length = 0;
		list.push(...trimmed);
	}

	async hset(key: string, field: string, value: string): Promise<number> {
		this.evictIfExpired(key);
		let hash = this.hashStore.get(key);
		if (!hash) {
			hash = new Map();
			this.hashStore.set(key, hash);
		}
		const isNew = !hash.has(field);
		hash.set(field, value);
		return isNew ? 1 : 0;
	}

	async hdel(key: string, ...fields: Array<string>): Promise<number> {
		this.evictIfExpired(key);
		const hash = this.hashStore.get(key);
		if (!hash) return 0;
		let removed = 0;
		for (const field of fields) {
			if (hash.delete(field)) removed += 1;
		}
		return removed;
	}

	async hgetall(key: string): Promise<Record<string, string>> {
		this.evictIfExpired(key);
		const hash = this.hashStore.get(key);
		if (!hash) return {};
		return Object.fromEntries(hash.entries());
	}

	async publish(channel: string, message: string): Promise<number> {
		for (const sub of this.subscriptions) {
			sub.deliver(channel, message);
		}
		return this.subscriptions.size;
	}

	duplicate(): IKVSubscription {
		const sub = new SyncKVSubscription(this);
		this.subscriptions.add(sub);
		return sub;
	}

	async acquireLock(key: string, token: string, ttlSeconds: number): Promise<boolean> {
		const current = this.locks.get(key);
		if (current && current.expiresAt > Date.now() && current.token !== token) {
			return false;
		}
		this.locks.set(key, {token, expiresAt: Date.now() + ttlSeconds * 1000});
		return true;
	}

	async releaseLock(key: string, token: string): Promise<boolean> {
		const current = this.locks.get(key);
		if (!current || current.token !== token) return false;
		this.locks.delete(key);
		return true;
	}

	async extendLock(key: string, token: string, ttlSeconds: number): Promise<boolean> {
		const current = this.locks.get(key);
		if (!current || current.token !== token) return false;
		current.expiresAt = Date.now() + ttlSeconds * 1000;
		return true;
	}

	async checkLeakyBucketLimit(key: string, limit: number, windowMs: number, cost: number): Promise<KVRateLimitResult> {
		const now = Date.now();
		let bucket = this.rateBuckets.get(key);
		if (!bucket || bucket.resetAtMs <= now) {
			bucket = {count: 0, resetAtMs: now + windowMs};
			this.rateBuckets.set(key, bucket);
		}
		if (bucket.count + cost > limit) {
			const resetAfterMs = Math.max(0, bucket.resetAtMs - now);
			return {
				allowed: false,
				limit,
				remaining: Math.max(0, limit - bucket.count),
				resetAfterMs,
				resetAtMs: bucket.resetAtMs,
				retryAfterMs: resetAfterMs,
			};
		}
		bucket.count += cost;
		return {
			allowed: true,
			limit,
			remaining: Math.max(0, limit - bucket.count),
			resetAfterMs: Math.max(0, bucket.resetAtMs - now),
			resetAtMs: bucket.resetAtMs,
			retryAfterMs: 0,
		};
	}

	async scheduleBulkDeletion(queueKey: string, secondaryKey: string, score: number, value: string): Promise<void> {
		await this.zadd(queueKey, score, value);
		await this.hset(secondaryKey, value, String(score));
	}

	async claimBulkDeletion(queueKey: string, member: string, maxScore: number, leaseScore: number): Promise<boolean> {
		const zset = this.zsetStore.get(queueKey);
		const current = zset?.get(member);
		if (current === undefined || current > maxScore) return false;
		zset!.set(member, leaseScore);
		return true;
	}

	async removeBulkDeletion(queueKey: string, secondaryKey: string, member?: string): Promise<boolean> {
		if (!member) return false;
		const removed = await this.zrem(queueKey, member);
		await this.hdel(secondaryKey, member);
		return removed > 0;
	}

	async scan(pattern: string, _count: number): Promise<Array<string>> {
		const regex = globToRegExp(pattern);
		const keys = new Set<string>();
		for (const map of [this.stringStore, this.setStore, this.zsetStore, this.listStore, this.hashStore]) {
			for (const key of map.keys()) {
				if (regex.test(key) && this.keyExists(key)) keys.add(key);
			}
		}
		return [...keys];
	}

	async dequeuePurgeBatch(
		queueKey: string,
		_bucketKey: string,
		maxItems: number,
		maxTokens: number,
	): Promise<KVPurgeBatchResult> {
		const count = Math.min(maxItems, maxTokens);
		const entries = await this.lpop(queueKey, count);
		return {entries, tokensConsumed: entries.length};
	}

	pipeline(): IKVPipeline {
		return this.createPipeline();
	}

	multi(): IKVPipeline {
		return this.createPipeline();
	}

	private createPipeline(): IKVPipeline {
		const ops: Array<() => Promise<unknown>> = [];
		const pipe: IKVPipeline = {
			setex: (key, ttlSeconds, value) => {
				ops.push(() => this.setex(key, ttlSeconds, value));
				return pipe;
			},
			del: (key) => {
				ops.push(() => this.del(key));
				return pipe;
			},
			expire: (key, ttlSeconds) => {
				ops.push(() => this.expire(key, ttlSeconds));
				return pipe;
			},
			sadd: (key, ...members) => {
				ops.push(() => this.sadd(key, ...members));
				return pipe;
			},
			hgetall: (key) => {
				ops.push(() => this.hgetall(key));
				return pipe;
			},
			exec: async () => {
				const results: Array<[Error | null, unknown]> = [];
				for (const op of ops) {
					try {
						results.push([null, await op()]);
					} catch (error) {
						results.push([error instanceof Error ? error : new Error(String(error)), null]);
					}
				}
				return results;
			},
		};
		return pipe;
	}

	isClustered(): boolean {
		return false;
	}

	async evalScript(
		command: string,
		_script: string,
		keyCount: number,
		...args: Array<string | number>
	): Promise<unknown> {
		if (keyCount !== 1) {
			throw new Error(`Unsupported script key count: ${keyCount}`);
		}
		const key = String(args[0]);
		if (command === 'emailOwnerClaim') {
			return this.evalEmailOwnerClaim(key, String(args[1]), String(args[2]), Number(args[3]), Number(args[4]));
		}
		if (command === 'emailOwnerFinalize') {
			return this.evalEmailOwnerFinalize(key, String(args[1]), String(args[2]), Number(args[3]));
		}
		if (command === 'emailOwnerRelease') {
			return this.evalEmailOwnerRelease(key, String(args[1]), String(args[2] ?? ''));
		}
		throw new Error(`Unsupported script command: ${command}`);
	}

	private parseEmailOwnerRecord(key: string): Record<string, unknown> | null {
		this.evictIfExpired(key);
		const raw = this.stringStore.get(key);
		if (raw === undefined) return null;
		try {
			const parsed: unknown = JSON.parse(raw);
			return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
				? (parsed as Record<string, unknown>)
				: null;
		} catch {
			return null;
		}
	}

	private writeEmailOwnerRecord(key: string, value: Record<string, unknown>): void {
		this.stringStore.set(key, JSON.stringify(value));
		this.expiries.delete(key);
	}

	private evalEmailOwnerClaim(key: string, userId: string, token: string, nowMs: number, pendingUntil: number): string {
		const pendingState = (epoch: number): Record<string, unknown> => ({
			version: 1,
			status: 'pending',
			userId,
			token,
			epoch,
			pendingUntil,
			updatedAt: nowMs,
		});
		const state = this.parseEmailOwnerRecord(key);
		if (state) {
			const ownerUserId = String(state.userId ?? '');
			const status = String(state.status ?? '');
			if (status === 'claimed') {
				return ownerUserId === userId
					? JSON.stringify({
							status: 'already_owner',
							token: String(state.token ?? ''),
							epoch: Number(state.epoch ?? 0),
						})
					: JSON.stringify({status: 'conflict', ownerUserId});
			}
			if (status === 'pending') {
				const currentPendingUntil = Number(state.pendingUntil ?? 0);
				if (currentPendingUntil > nowMs && ownerUserId !== userId) {
					return JSON.stringify({status: 'conflict', ownerUserId});
				}
				if (currentPendingUntil > nowMs && ownerUserId === userId) {
					state.pendingUntil = pendingUntil;
					state.updatedAt = nowMs;
					this.writeEmailOwnerRecord(key, state);
					return JSON.stringify({
						status: 'pending',
						token: String(state.token ?? ''),
						epoch: Number(state.epoch ?? 0),
					});
				}
				const epoch = Number(state.epoch ?? 0) + 1;
				this.writeEmailOwnerRecord(key, pendingState(epoch));
				return JSON.stringify({status: 'pending', token, epoch});
			}
		}
		this.writeEmailOwnerRecord(key, pendingState(1));
		return JSON.stringify({status: 'pending', token, epoch: 1});
	}

	private evalEmailOwnerFinalize(key: string, userId: string, expectedToken: string, nowMs: number): string {
		this.evictIfExpired(key);
		const raw = this.stringStore.get(key);
		if (raw === undefined) return JSON.stringify({status: 'missing'});
		const state = this.parseEmailOwnerRecord(key);
		if (!state) return JSON.stringify({status: 'mismatch'});
		const ownerUserId = String(state.userId ?? '');
		if (ownerUserId !== userId || String(state.token ?? '') !== expectedToken) {
			return JSON.stringify({status: 'mismatch', ownerUserId});
		}
		this.writeEmailOwnerRecord(key, {
			version: 1,
			status: 'claimed',
			userId,
			token: expectedToken,
			epoch: Number(state.epoch ?? 1),
			claimedAt: nowMs,
			updatedAt: nowMs,
		});
		return JSON.stringify({status: 'finalized', ownerUserId});
	}

	private evalEmailOwnerRelease(key: string, userId: string, expectedToken: string): string {
		this.evictIfExpired(key);
		const raw = this.stringStore.get(key);
		if (raw === undefined) return JSON.stringify({status: 'missing'});
		const state = this.parseEmailOwnerRecord(key);
		if (!state) {
			this.deleteKeyInternal(key);
			return JSON.stringify({status: 'released'});
		}
		const ownerUserId = String(state.userId ?? '');
		if (ownerUserId !== userId) {
			return JSON.stringify({status: 'not_owner', ownerUserId});
		}
		if (expectedToken !== '' && String(state.token ?? '') !== expectedToken) {
			return JSON.stringify({status: 'token_mismatch', ownerUserId});
		}
		this.deleteKeyInternal(key);
		return JSON.stringify({status: 'released'});
	}
}
