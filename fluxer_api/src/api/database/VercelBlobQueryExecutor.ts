// SPDX-License-Identifier: AGPL-3.0-or-later

import type {CassandraParams, KvQueryMeta, PreparedQuery} from '@app/api/database/CassandraTypes';
import {
	deserializeReviver,
	serializeReplacer,
} from '@app/api/database/PersistentDevQueryExecutor';
import {
	BlobPreconditionFailedError,
	getBlobBuffer,
	headBlob,
	listBlobs,
	putBlob,
	VercelBlobError,
} from '@app/api/infrastructure/VercelBlobClient';
import {Logger} from '@app/api/Logger';
import {InMemoryCassandraQueryExecutor} from '@app/api/test/InMemoryCassandraQueryExecutor';

type Row = Record<string, unknown>;

interface TableSyncMeta {
	etag: string | null;
	lastSyncedAt: number;
}

const TABLE_PREFIX = '_sync_db/v1/table/';
const READ_FRESHNESS_MS = 250;
const MAX_CAS_RETRIES = 6;
const MAX_PRELOAD_PAGES = 10;

function sleep(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

function tableBlobPath(tableName: string): string {
	return `${TABLE_PREFIX}${tableName}.json`;
}

function tableNameFromBlobPath(pathname: string): string | null {
	if (!pathname.startsWith(TABLE_PREFIX) || !pathname.endsWith('.json')) {
		return null;
	}
	return pathname.slice(TABLE_PREFIX.length, -'.json'.length);
}

/**
 * Durable Cassandra KV Query Executor backed by per-table private Vercel Blobs
 * using optimistic CAS (`x-if-match`) retries for multi-instance consistency.
 */
export class VercelBlobQueryExecutor extends InMemoryCassandraQueryExecutor {
	private readonly tableMeta = new Map<string, TableSyncMeta>();
	private readonly inFlightSync = new Map<string, Promise<void>>();
	private readonly inFlightFlush = new Map<string, Promise<void>>();
	private readonly pendingOps = new Map<string, Array<PreparedQuery>>();
	private readonly dirtyTables = new Set<string>();
	private preloadPromise: Promise<void> | null = null;

	async ensurePreloaded(): Promise<void> {
		if (!this.preloadPromise) {
			this.preloadPromise = this.preloadExistingTables();
		}
		await this.preloadPromise;
	}

	private async preloadExistingTables(): Promise<void> {
		try {
			const tableNames: Array<string> = [];
			let cursor: string | undefined;
			for (let page = 0; page < MAX_PRELOAD_PAGES; page++) {
				const listed = await listBlobs({prefix: TABLE_PREFIX, limit: 1000, cursor});
				for (const item of listed.blobs) {
					const name = tableNameFromBlobPath(item.pathname);
					if (name) {
						tableNames.push(name);
					}
				}
				if (!listed.hasMore || !listed.cursor) {
					break;
				}
				cursor = listed.cursor;
			}
			await Promise.all(tableNames.map((tableName) => this.syncTable(tableName, true)));
			Logger.info({tableCount: tableNames.length}, '[SYNC Blob DB] Preloaded persisted tables');
		} catch (error) {
			if (
				error instanceof VercelBlobError &&
				(error.status === 402 ||
					error.status === 403 ||
					error.code === 'store_suspended' ||
					/store is suspended|store_suspended/i.test(error.message))
			) {
				throw error;
			}
			Logger.warn({error}, '[SYNC Blob DB] Table preload failed; will sync tables lazily on demand');
		}
	}

	private isMutation(meta: KvQueryMeta): boolean {
		return (
			meta.action === 'upsert' ||
			meta.action === 'patch' ||
			meta.action === 'delete' ||
			(meta.action === 'batch' && Boolean(meta.batchEntries?.length))
		);
	}

	private appliedSuccessfully(meta: KvQueryMeta, result: Array<unknown>): boolean {
		const isConditional =
			Boolean(meta.ifNotExists) ||
			Boolean(meta.conditions?.length) ||
			(meta.action === 'batch' && Boolean(meta.batchEntries?.length));
		if (!isConditional) {
			return true;
		}
		const first = result[0] as Record<string, unknown> | undefined;
		return first?.['[applied]'] === true;
	}

	private async fetchRemoteTable(
		tableName: string,
		useIfNoneMatch: boolean,
	): Promise<{
		status: 'missing' | 'unchanged' | 'updated';
		rows: Map<string, Row>;
		etag: string | null;
	}> {
		const blobPath = tableBlobPath(tableName);
		const existingMeta = this.tableMeta.get(tableName);
		const [res, headMeta] = await Promise.all([
			getBlobBuffer(blobPath, {
				ifNoneMatch: useIfNoneMatch ? existingMeta?.etag ?? undefined : undefined,
				useCache: false,
			}),
			!useIfNoneMatch || !existingMeta?.etag ? headBlob(blobPath).catch(() => null) : Promise.resolve(null),
		]);
		if (!res) {
			return {status: 'missing', rows: new Map(), etag: headMeta?.etag || null};
		}
		if (res.statusCode === 304) {
			return {
				status: 'unchanged',
				rows: this.tables.get(tableName) ?? new Map(),
				etag: headMeta?.etag || res.etag || existingMeta?.etag || null,
			};
		}
		const rawJson = res.buffer ? res.buffer.toString('utf8') : '{}';
		const parsed = JSON.parse(rawJson, deserializeReviver) as Record<string, Row>;
		const rowMap = new Map<string, Row>();
		if (parsed && typeof parsed === 'object') {
			for (const [rowKey, rowData] of Object.entries(parsed)) {
				rowMap.set(rowKey, rowData);
			}
		}
		const authoritativeEtag =
			headMeta?.etag || (res.etag && !res.etag.startsWith('W/') ? res.etag : null) || res.etag || null;
		return {status: 'updated', rows: rowMap, etag: authoritativeEtag};
	}

	private async syncTable(tableName: string, force = false): Promise<void> {
		// Never clobber un-flushed in-memory mutations during the current request.
		if (this.dirtyTables.has(tableName)) {
			return;
		}
		const existingMeta = this.tableMeta.get(tableName);
		if (!force && existingMeta && Date.now() - existingMeta.lastSyncedAt < READ_FRESHNESS_MS) {
			return;
		}

		const existingSync = this.inFlightSync.get(tableName);
		if (existingSync && !force) {
			await existingSync;
			return;
		}

		const run = (async () => {
			try {
				const fetched = await this.fetchRemoteTable(tableName, !force && Boolean(existingMeta?.etag));
				if (fetched.status === 'updated' || fetched.status === 'missing') {
					if (!this.dirtyTables.has(tableName)) {
						if (fetched.status === 'updated') {
							this.tables.set(tableName, fetched.rows);
						} else if (!this.tables.has(tableName)) {
							this.tables.set(tableName, new Map());
						}
					}
				}
				this.tableMeta.set(tableName, {
					etag: fetched.etag,
					lastSyncedAt: Date.now(),
				});
			} catch (error) {
				Logger.warn({error, tableName}, '[SYNC Blob DB] Failed to sync table; serving local snapshot');
			} finally {
				this.inFlightSync.delete(tableName);
			}
		})();

		this.inFlightSync.set(tableName, run);
		await run;
	}

	override async executeQuery<T = Row>(query: PreparedQuery): Promise<Array<T>> {
		await this.ensurePreloaded();
		const meta = this.meta(query);
		const mutates = this.isMutation(meta);
		await this.syncTable(meta.table.name);
		const result = await super.executeQuery<T>(query);
		this.executed.length = 0;

		if (mutates && this.appliedSuccessfully(meta, result)) {
			const queue = this.pendingOps.get(meta.table.name) ?? [];
			queue.push(query);
			this.pendingOps.set(meta.table.name, queue);
			this.dirtyTables.add(meta.table.name);
		}
		return result;
	}

	override async executeBatch(
		queries: Array<{query: string; params: object; meta?: KvQueryMeta}>,
		atomic?: boolean,
	): Promise<void> {
		if (queries.length === 0) {
			return;
		}
		await this.ensurePreloaded();
		const prepared: Array<{preparedQuery: PreparedQuery; meta: KvQueryMeta<Row>}> = [];
		const uniqueTables = new Set<string>();
		for (const item of queries) {
			const preparedQuery: PreparedQuery = {
				cql: item.query,
				params: item.params as CassandraParams,
				kvMeta: item.meta,
			};
			const meta = this.meta(preparedQuery);
			prepared.push({preparedQuery, meta});
			uniqueTables.add(meta.table.name);
		}
		await Promise.all([...uniqueTables].map((name) => this.syncTable(name)));
		await super.executeBatch(queries, atomic);
		this.executed.length = 0;

		for (const entry of prepared) {
			if (this.isMutation(entry.meta)) {
				const queue = this.pendingOps.get(entry.meta.table.name) ?? [];
				queue.push(entry.preparedQuery);
				this.pendingOps.set(entry.meta.table.name, queue);
				this.dirtyTables.add(entry.meta.table.name);
			}
		}
	}

	async flushPendingWrites(): Promise<void> {
		while (this.dirtyTables.size > 0) {
			const dirtyList = [...this.dirtyTables];
			this.dirtyTables.clear();
			await Promise.all(dirtyList.map((tableName) => this.flushTable(tableName)));
		}
	}

	private async flushTable(tableName: string): Promise<void> {
		const previous = this.inFlightFlush.get(tableName);
		const run = (async () => {
			if (previous) {
				await previous.catch(() => {});
			}
			const ops = this.pendingOps.get(tableName) ?? [];
			this.pendingOps.delete(tableName);

			for (let attempt = 0; attempt <= MAX_CAS_RETRIES; attempt++) {
				const rows = this.tables.get(tableName) ?? new Map<string, Row>();
				const plain: Record<string, Row> = {};
				for (const [rowKey, rowData] of rows.entries()) {
					plain[rowKey] = rowData;
				}
				const serialized = JSON.stringify(plain, serializeReplacer);
				const currentEtag = this.tableMeta.get(tableName)?.etag ?? null;

				try {
					const putResult = await putBlob(tableBlobPath(tableName), serialized, {
						access: 'private',
						allowOverwrite: currentEtag !== null,
						contentType: 'application/json',
						...(currentEtag ? {ifMatch: currentEtag} : {}),
					});
					this.tableMeta.set(tableName, {
						etag: putResult.etag,
						lastSyncedAt: Date.now(),
					});
					return;
				} catch (error) {
					const isCasConflict =
						error instanceof BlobPreconditionFailedError ||
						(error instanceof VercelBlobError &&
							(error.status === 409 ||
								error.status === 412 ||
								/already exists|precondition|etag/i.test(error.message)));
					if (!isCasConflict || attempt === MAX_CAS_RETRIES) {
						Logger.error({error, tableName, attempt}, '[SYNC Blob DB] Failed to persist table');
						throw error;
					}

					await sleep(20 + attempt * 30 + Math.floor(Math.random() * 20));
					const remote = await this.fetchRemoteTable(tableName, false);
					const replay = new InMemoryCassandraQueryExecutor();
					replay.importState(new Map([[tableName, remote.rows]]));
					for (const op of ops) {
						await replay.executeQuery(op);
					}
					const mergedRows = replay.exportState().get(tableName) ?? new Map<string, Row>();
					this.tables.set(tableName, mergedRows);
					this.tableMeta.set(tableName, {
						etag: remote.etag,
						lastSyncedAt: Date.now(),
					});
				}
			}
		})();

		this.inFlightFlush.set(tableName, run);
		try {
			await run;
		} finally {
			if (this.inFlightFlush.get(tableName) === run) {
				this.inFlightFlush.delete(tableName);
			}
		}
	}
}
