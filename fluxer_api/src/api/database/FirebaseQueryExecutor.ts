// SPDX-License-Identifier: AGPL-3.0-or-later

import {
	FirebaseCasConflictError,
	FirebaseError,
	getFirebaseTable,
	listFirebaseTables,
	putFirebaseTable,
	resolveFirebaseBackendConfig,
} from '@app/api/database/FirebaseClient';
import {
	RemoteKvTableExecutor,
	type RemoteTableFetchResult,
} from '@app/api/database/RemoteKvTableExecutor';

/**
 * Durable Cassandra KV Query Executor backed by Firebase (Realtime Database or
 * Cloud Firestore) with optimistic CAS retries for multi-instance consistency.
 */
export class FirebaseQueryExecutor extends RemoteKvTableExecutor {
	constructor() {
		const config = resolveFirebaseBackendConfig();
		super({
			logPrefix: `[SYNC Firebase DB:${config?.mode ?? 'unconfigured'}]`,
			async listTableNames(): Promise<Array<string>> {
				return listFirebaseTables(config);
			},
			async fetchTable(tableName: string, ifNoneMatch: string | null): Promise<RemoteTableFetchResult> {
				const res = await getFirebaseTable(tableName, ifNoneMatch, config);
				if (res.statusCode === 404) {
					return {status: 'missing', etag: res.etag};
				}
				if (res.statusCode === 304) {
					return {status: 'unchanged', etag: res.etag};
				}
				return {status: 'updated', rawJson: res.rawJson, etag: res.etag};
			},
			async putTable(
				tableName: string,
				serialized: string,
				currentEtag: string | null,
			): Promise<{etag: string | null}> {
				return putFirebaseTable(tableName, serialized, currentEtag, config);
			},
			isCasConflict(error: unknown): boolean {
				return (
					error instanceof FirebaseCasConflictError ||
					(error instanceof FirebaseError && (error.status === 409 || error.status === 412))
				);
			},
			isFatalPreloadError(error: unknown): boolean {
				return error instanceof FirebaseError && (error.status === 401 || error.status === 403);
			},
		});
	}
}
