// SPDX-License-Identifier: AGPL-3.0-or-later

import type {CassandraParams, KvQueryMeta, PreparedQuery} from '@app/api/database/CassandraTypes';
import {
	deserializeReviver,
	serializeReplacer,
} from '@app/api/database/PersistentDevQueryExecutor';
import {Logger} from '@app/api/Logger';
import {InMemoryCassandraQueryExecutor} from '@app/api/test/InMemoryCassandraQueryExecutor';

type Row = Record<string, unknown>;

interface TableSyncMeta {
	etag: string | null;
	lastSyncedAt: number;
}

export interface RemoteTableFetchResult {
	status: 'missing' | 'unchanged' | 'updated';
	rawJson?: string | null;
	etag: string | null;
}

export interface RemoteTableTransport {
	readonly logPrefix: string;
	listTableNames(): Promise<Array<string>>;
	fetchTable(tableName: string, ifNoneMatch: string | null): Promise<RemoteTableFetchResult>;
	putTable(tableName: string, serialized: string, currentEtag: string | null): Promise<{etag: string | null}>;
	isCasConflict(error: unknown): boolean;
	isFatalPreloadError?(error: unknown): boolean;
}

const READ_FRESHNESS_MS = 250;
const MAX_CAS_RETRIES = 6;

function sleep(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

function parseTableRows(rawJson: string | null | undefined): Map<string, Row> {
	const text = rawJson || '{}';
	const parsed = JSON.parse(text, deserializeReviver) as Record<string, Row>;
	const rowMap = new Map<string, Row>();
	if (parsed && typeof parsed === 'object') {
		for (const [rowKey, rowData] of Object.entries(parsed)) {
			rowMap.set(rowKey, rowData);
		}
	}
	return rowMap;
}

/**
 * Shared Cassandra KV Query Executor backed by remote table snapshots with
 * optimistic CAS retries (`etag` / `updateTime`) across serverless instances.
 */
export class RemoteKvTableExecutor extends InMemoryCassandraQueryExecutor {
	private readonly transport: RemoteTableTransport;
	private readonly tableMeta = new Map<string, TableSyncMeta>();
	private readonly inFlightSync = new Map<string, Promise<void>>();
	private readonly inFlightFlush = new Map<string, Promise<void>>();
	private readonly pendingOps = new Map<string, Array<PreparedQuery>>();
	private readonly dirtyTables = new Set<string>();
	private preloadPromise: Promise<void> | null = null;

	constructor(transport: RemoteTableTransport) {
		super();
		this.transport = transport;
	}

	async ensurePreloaded(): Promise<void> {
		if (!this.preloadPromise) {
			this.preloadPromise = this.preloadExistingTables().catch((error) => {
				this.preloadPromise = null;
				throw error;
			});
		}
		await this.preloadPromise;
	}

	private async preloadExistingTables(): Promise<void> {
		try {
			const tableNames = await this.transport.listTableNames();
			await Promise.all(tableNames.map((tableName) => this.syncTable(tableName, true)));
			Logger.info({tableCount: tableNames.length}, `${this.transport.logPrefix} Preloaded persisted tables`);
		} catch (error) {
			if (this.transport.isFatalPreloadError?.(error)) {
				throw error;
			}
			Logger.warn({error}, `${this.transport.logPrefix} Table preload failed; will sync tables lazily on demand`);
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

	async forceSyncTable(tableName: string): Promise<void> {
		await this.ensurePreloaded();
		await this.syncTable(tableName, true);
	}

	private async syncTable(tableName: string, force = false): Promise<void> {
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
				const ifNoneMatch = !force && existingMeta?.etag ? existingMeta.etag : null;
				const fetched = await this.transport.fetchTable(tableName, ifNoneMatch);
				if (fetched.status === 'updated' || fetched.status === 'missing') {
					if (!this.dirtyTables.has(tableName)) {
						if (fetched.status === 'updated') {
							this.tables.set(tableName, parseTableRows(fetched.rawJson));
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
				Logger.warn({error, tableName}, `${this.transport.logPrefix} Failed to sync table; serving local snapshot`);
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
			for (const tableName of dirtyList) {
				this.dirtyTables.delete(tableName);
			}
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
					const putResult = await this.transport.putTable(tableName, serialized, currentEtag);
					this.tableMeta.set(tableName, {
						etag: putResult.etag,
						lastSyncedAt: Date.now(),
					});
					return;
				} catch (error) {
					const isConflict = this.transport.isCasConflict(error);
					if (!isConflict || attempt === MAX_CAS_RETRIES) {
						Logger.error({error, tableName, attempt}, `${this.transport.logPrefix} Failed to persist table`);
						throw error;
					}

					await sleep(20 + attempt * 30 + Math.floor(Math.random() * 20));
					const remote = await this.transport.fetchTable(tableName, null);
					const remoteRows = remote.status === 'updated' ? parseTableRows(remote.rawJson) : new Map<string, Row>();
					const replay = new InMemoryCassandraQueryExecutor();
					replay.importState(new Map([[tableName, remoteRows]]));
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
