// SPDX-License-Identifier: AGPL-3.0-or-later

import {
	RemoteKvTableExecutor,
	type RemoteTableFetchResult,
} from '@app/api/database/RemoteKvTableExecutor';
import {
	BlobPreconditionFailedError,
	getBlobBuffer,
	headBlob,
	listBlobs,
	putBlob,
	VercelBlobError,
} from '@app/api/infrastructure/VercelBlobClient';

const TABLE_PREFIX = '_sync_db/v1/table/';
const MAX_PRELOAD_PAGES = 10;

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
export class VercelBlobQueryExecutor extends RemoteKvTableExecutor {
	constructor() {
		super({
			logPrefix: '[SYNC Blob DB]',
			async listTableNames(): Promise<Array<string>> {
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
				return tableNames;
			},
			async fetchTable(tableName: string, ifNoneMatch: string | null): Promise<RemoteTableFetchResult> {
				const blobPath = tableBlobPath(tableName);
				const [res, headMeta] = await Promise.all([
					getBlobBuffer(blobPath, {
						ifNoneMatch: ifNoneMatch ?? undefined,
						useCache: false,
					}),
					!ifNoneMatch ? headBlob(blobPath).catch(() => null) : Promise.resolve(null),
				]);
				if (!res) {
					return {status: 'missing', etag: headMeta?.etag || null};
				}
				if (res.statusCode === 304) {
					return {status: 'unchanged', etag: headMeta?.etag || res.etag || ifNoneMatch || null};
				}
				const authoritativeEtag =
					headMeta?.etag || (res.etag && !res.etag.startsWith('W/') ? res.etag : null) || res.etag || null;
				return {
					status: 'updated',
					rawJson: res.buffer ? res.buffer.toString('utf8') : '{}',
					etag: authoritativeEtag,
				};
			},
			async putTable(
				tableName: string,
				serialized: string,
				currentEtag: string | null,
			): Promise<{etag: string | null}> {
				const putResult = await putBlob(tableBlobPath(tableName), serialized, {
					access: 'private',
					allowOverwrite: currentEtag !== null,
					contentType: 'application/json',
					...(currentEtag ? {ifMatch: currentEtag} : {}),
				});
				return {etag: putResult.etag};
			},
			isCasConflict(error: unknown): boolean {
				return (
					error instanceof BlobPreconditionFailedError ||
					(error instanceof VercelBlobError &&
						(error.status === 409 ||
							error.status === 412 ||
							/already exists|precondition|etag/i.test(error.message)))
				);
			},
			isFatalPreloadError(error: unknown): boolean {
				return (
					error instanceof VercelBlobError &&
					(error.status === 402 ||
						error.status === 403 ||
						error.code === 'store_suspended' ||
						/store is suspended|store_suspended/i.test(error.message))
				);
			},
		});
	}
}
