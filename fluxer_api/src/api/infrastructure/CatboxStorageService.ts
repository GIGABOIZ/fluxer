// SPDX-License-Identifier: AGPL-3.0-or-later

import crypto, {createHash} from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path, {dirname} from 'node:path';
import {Readable} from 'node:stream';
import {fileURLToPath} from 'node:url';
import {Config} from '@app/api/Config';
import {
	deleteOneOrMany,
	fetchMany,
	fetchOne,
	hasDatabaseQueryExecutor,
	upsertOne,
} from '@app/api/database/CassandraQueryExecution';
import {defineTable} from '@app/api/database/CassandraTableDsl';
import {
	type IStorageService,
	StorageObjectListingOverflowError,
} from '@app/api/infrastructure/IStorageService';
import {
	isVercelBlobConfigured,
	VercelBlobError,
	waitUntilVercel,
} from '@app/api/infrastructure/VercelBlobClient';
import {
	expandMediaPathCandidates,
	inferMimeTypeFromBuffer,
	VercelBlobStorageService,
} from '@app/api/infrastructure/VercelBlobStorageService';
import {Logger} from '@app/api/Logger';
import {compareText} from '@app/api/utils/StringComparison';
import {S3ServiceException} from '@aws-sdk/client-s3';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const LEGACY_OBJECT_ID_SEPARATOR = '\u0000';
const MULTIPART_PART_BUCKET = '__sync_catbox_parts';
const MAX_RAM_CACHE_BYTES = 4 * 1024 * 1024;
const DIRECT_REDIRECT_THRESHOLD_BYTES = 4 * 1024 * 1024;
const DB_LIST_CACHE_TTL_MS = 500;
const STAGED_BLOB_PREFIX = 'sync-blob://';
const STAGED_LOCAL_PREFIX = 'sync-local://';
const OFFLOAD_RETRY_COOLDOWN_MS = 15_000;
const OFFLOAD_SWEEP_BATCH_LIMIT = 2;

export interface CatboxStorageServiceOptions {
	onStateChanged?: () => Promise<void>;
}

function isStagedUrl(url: string): boolean {
	return url.startsWith(STAGED_BLOB_PREFIX) || url.startsWith(STAGED_LOCAL_PREFIX);
}

function isRemoteHttpUrl(url: string): boolean {
	return url.startsWith('http://') || url.startsWith('https://');
}

function isBlobSuspendedOrQuotaError(error: unknown): boolean {
	if (error instanceof VercelBlobError) {
		return (
			error.status === 402 ||
			error.status === 403 ||
			/suspend|quota|limit|payment|billing/i.test(error.message)
		);
	}
	return error instanceof Error && /store is suspended|quota|limit exceeded/i.test(error.message);
}

interface SyncCatboxObjectRow {
	object_id: string;
	bucket: string;
	key: string;
	url: string;
	size: number;
	content_type: string;
	etag: string;
	sha256: string;
	last_modified: string;
}

const SYNC_CATBOX_OBJECT_COLUMNS = [
	'object_id',
	'bucket',
	'key',
	'url',
	'size',
	'content_type',
	'etag',
	'sha256',
	'last_modified',
] as const satisfies ReadonlyArray<keyof SyncCatboxObjectRow>;

const SyncCatboxObjects = defineTable<SyncCatboxObjectRow, 'object_id'>({
	name: 'sync_catbox_objects',
	columns: SYNC_CATBOX_OBJECT_COLUMNS,
	primaryKey: ['object_id'],
});

const GET_CATBOX_OBJECT_QUERY = SyncCatboxObjects.select({
	where: SyncCatboxObjects.where.eq('object_id'),
	limit: 1,
});
const LIST_CATBOX_OBJECTS_QUERY = SyncCatboxObjects.select();

function normalizeBucket(bucket: string): string {
	return bucket.replace(/^\/+|\/+$/g, '');
}

function normalizeKey(key: string): string {
	return key.replace(/^\/+/, '');
}

function objectIdFor(bucket: string, key: string): string {
	return `${normalizeBucket(bucket)}:${normalizeKey(key)}`;
}

function getCatboxEndpoint(): string {
	return process.env.SYNC_CATBOX_API_URL?.trim() || 'https://catbox.moe/user/api.php';
}

function getCatboxUserhash(): string | undefined {
	return process.env.SYNC_CATBOX_USERHASH?.trim() || process.env.FLUXER_CATBOX_USERHASH?.trim() || undefined;
}

function resolveCatboxPersistPath(): string {
	if (process.env.SYNC_DATA_DIR?.trim()) {
		return path.resolve(process.env.SYNC_DATA_DIR.trim(), 'catbox_objects.json');
	}
	if (process.env.VERCEL) {
		return path.join(os.tmpdir(), '.sync_data', 'catbox_objects.json');
	}
	return path.resolve(process.cwd(), '.sync_data', 'catbox_objects.json');
}

function resolveLocalStageFilePath(bucket: string, key: string): string {
	const baseDir = path.join(path.dirname(resolveCatboxPersistPath()), 'staged', normalizeBucket(bucket));
	const segments = normalizeKey(key)
		.split('/')
		.filter((seg) => seg.length > 0 && seg !== '.' && seg !== '..');
	return path.join(baseDir, ...segments);
}

function resolveCatboxLoadPaths(): Array<string> {
	const primary = resolveCatboxPersistPath();
	if (process.env.VERCEL || process.env.SYNC_DATA_DIR?.trim()) {
		return [primary];
	}
	const legacy = path.resolve(__dirname, '../../../.sync_data/catbox_objects.json');
	return legacy === primary ? [primary] : [primary, legacy];
}

export interface CatboxStoredObject {
	bucket: string;
	key: string;
	url: string;
	size: number;
	contentType: string;
	etag: string;
	sha256: string;
	lastModified: string;
}

function rowToStoredObject(row: SyncCatboxObjectRow): CatboxStoredObject {
	return {
		bucket: row.bucket,
		key: row.key,
		url: row.url,
		size: Number(row.size),
		contentType: row.content_type || 'application/octet-stream',
		etag: row.etag || '',
		sha256: row.sha256 || '',
		lastModified: row.last_modified || new Date().toISOString(),
	};
}

function storedObjectToRow(obj: CatboxStoredObject): SyncCatboxObjectRow {
	return {
		object_id: objectIdFor(obj.bucket, obj.key),
		bucket: normalizeBucket(obj.bucket),
		key: normalizeKey(obj.key),
		url: obj.url,
		size: obj.size,
		content_type: obj.contentType,
		etag: obj.etag,
		sha256: obj.sha256,
		last_modified: obj.lastModified,
	};
}

function computeEtag(data: Uint8Array): string {
	return `"${createHash('md5').update(data).digest('hex')}"`;
}

function computeSha256(data: Uint8Array): string {
	return createHash('sha256').update(data).digest('hex');
}

function noSuchKeyError(key: string): S3ServiceException {
	return new S3ServiceException({
		name: 'NoSuchKey',
		$fault: 'client',
		$metadata: {},
		message: `The specified key does not exist: ${key}`,
	});
}

async function streamToBuffer(readable: Readable): Promise<Buffer> {
	const chunks: Array<Buffer> = [];
	for await (const chunk of readable) {
		chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
	}
	return Buffer.concat(chunks);
}

export class CatboxStorageService implements IStorageService {
	private objects: Map<string, CatboxStoredObject> = new Map();
	private ramCache: Map<string, { buffer: Buffer; contentType: string; etag?: string }> = new Map();
	private multipartUploads: Map<
		string,
		{
			parts: Map<number, Uint8Array>;
			key: string;
			bucket: string;
			contentType?: string;
		}
	> = new Map();
	private lastDbSyncAt = 0;
	private readonly onStateChanged?: () => Promise<void>;
	private readonly blobStaging: VercelBlobStorageService | null;
	private readonly inFlightOffloads: Map<string, Promise<void>> = new Map();
	private readonly lastOffloadAttemptAt: Map<string, number> = new Map();
	private lastOffloadSweepAt = 0;

	constructor(options: CatboxStorageServiceOptions = {}) {
		this.onStateChanged = options.onStateChanged;
		this.blobStaging = isVercelBlobConfigured() ? new VercelBlobStorageService() : null;
		this.loadFromDisk();
	}

	async waitForBackgroundOffloads(): Promise<void> {
		while (this.inFlightOffloads.size > 0) {
			await Promise.allSettled([...this.inFlightOffloads.values()]);
		}
	}

	private getBlobStaging(): VercelBlobStorageService | null {
		if (process.env.SYNC_STORAGE_BACKEND?.trim().toLowerCase() === 'catbox-direct') {
			return null;
		}
		if (!this.blobStaging && isVercelBlobConfigured()) {
			return new VercelBlobStorageService();
		}
		return this.blobStaging;
	}

	private async readStagedBytes(obj: CatboxStoredObject): Promise<Uint8Array> {
		if (obj.url.startsWith(STAGED_BLOB_PREFIX)) {
			const staging = this.getBlobStaging();
			if (!staging) {
				throw new Error(`Vercel Blob staging unavailable for ${obj.bucket}/${obj.key}`);
			}
			return staging.readObject(obj.bucket, obj.key);
		}
		if (obj.url.startsWith(STAGED_LOCAL_PREFIX)) {
			const localPath = resolveLocalStageFilePath(obj.bucket, obj.key);
			return fs.promises.readFile(localPath);
		}
		throw new Error(`Object ${obj.bucket}/${obj.key} is not staged`);
	}

	private async deleteStagedData(bucket: string, key: string, url?: string): Promise<void> {
		if (!url || url.startsWith(STAGED_BLOB_PREFIX)) {
			const staging = this.getBlobStaging();
			if (staging) {
				await staging.deleteObject(bucket, key).catch((err) => {
					Logger.warn({err, bucket, key}, '[CatboxStorageService] Failed deleting staged Blob object');
				});
			}
		}
		if (!url || url.startsWith(STAGED_LOCAL_PREFIX)) {
			const localPath = resolveLocalStageFilePath(bucket, key);
			await fs.promises.unlink(localPath).catch(() => {});
		}
	}

	private scheduleBackgroundOffload(
		obj: CatboxStoredObject,
		cachedBuffer?: Buffer,
		options?: {respectCooldown?: boolean},
	): void {
		if (!isStagedUrl(obj.url) || obj.bucket === MULTIPART_PART_BUCKET) {
			return;
		}
		const id = objectIdFor(obj.bucket, obj.key);
		if (this.inFlightOffloads.has(id)) {
			return;
		}
		if (options?.respectCooldown) {
			const lastAttempt = this.lastOffloadAttemptAt.get(id) ?? 0;
			if (Date.now() - lastAttempt < OFFLOAD_RETRY_COOLDOWN_MS) {
				return;
			}
		}

		const run = (async () => {
			try {
				this.lastOffloadAttemptAt.set(id, Date.now());
				const latest = await this.getStoredObject(obj.bucket, obj.key);
				if (!latest || !isStagedUrl(latest.url) || latest.etag !== obj.etag) {
					return;
				}

				const data =
					cachedBuffer && cachedBuffer.length > 0
						? cachedBuffer
						: Buffer.from(await this.readStagedBytes(latest));
				const filename = path.posix.basename(latest.key) || 'attachment.bin';
				const catboxUrl = await this.uploadToCatbox(data, filename);

				// Re-verify DB state before committing cutover so newer uploads or deletions win
				const confirm = await this.getStoredObject(latest.bucket, latest.key);
				if (!confirm || !isStagedUrl(confirm.url) || confirm.etag !== latest.etag) {
					return;
				}

				const migrated: CatboxStoredObject = {
					...confirm,
					url: catboxUrl,
					lastModified: new Date().toISOString(),
				};
				await this.persistStoredObject(migrated);
				await this.onStateChanged?.();
				await this.deleteStagedData(latest.bucket, latest.key, latest.url);
				Logger.info(
					{bucket: migrated.bucket, key: migrated.key, url: catboxUrl},
					'[CatboxStorageService] Background offload to Catbox completed and temporary staging deleted',
				);
			} catch (err) {
				Logger.warn(
					{err, bucket: obj.bucket, key: obj.key},
					'[CatboxStorageService] Background Catbox offload deferred; keeping staged copy',
				);
			} finally {
				this.inFlightOffloads.delete(id);
			}
		})();

		this.inFlightOffloads.set(id, run);
		waitUntilVercel(run);
	}

	private triggerPendingOffloads(excludeId?: string): void {
		const now = Date.now();
		if (now - this.lastOffloadSweepAt < OFFLOAD_RETRY_COOLDOWN_MS) {
			return;
		}
		this.lastOffloadSweepAt = now;
		let scheduled = 0;
		for (const obj of this.objects.values()) {
			if (scheduled >= OFFLOAD_SWEEP_BATCH_LIMIT) break;
			if (obj.bucket === MULTIPART_PART_BUCKET || !isStagedUrl(obj.url)) continue;
			const id = objectIdFor(obj.bucket, obj.key);
			if (id === excludeId || this.inFlightOffloads.has(id)) continue;
			const lastAttempt = this.lastOffloadAttemptAt.get(id) ?? 0;
			if (now - lastAttempt < OFFLOAD_RETRY_COOLDOWN_MS) continue;
			this.scheduleBackgroundOffload(obj);
			scheduled++;
		}
	}

	private loadFromDisk(): void {
		for (const filePath of resolveCatboxLoadPaths()) {
			try {
				if (!fs.existsSync(filePath)) {
					continue;
				}
				const raw = fs.readFileSync(filePath, 'utf-8');
				const data = JSON.parse(raw) as Record<string, CatboxStoredObject>;
				for (const [rawKey, v] of Object.entries(data)) {
					if (!v || !v.url) continue;
					let bucket = v.bucket;
					let key = v.key;
					if ((!bucket || !key) && rawKey.includes(LEGACY_OBJECT_ID_SEPARATOR)) {
						const parts = rawKey.split(LEGACY_OBJECT_ID_SEPARATOR);
						bucket = bucket || parts[0] || 'default';
						key = key || parts.slice(1).join(LEGACY_OBJECT_ID_SEPARATOR);
					}
					if (!bucket || !key) continue;
					const normalized: CatboxStoredObject = {
						...v,
						bucket: normalizeBucket(bucket),
						key: normalizeKey(key),
					};
					this.objects.set(objectIdFor(normalized.bucket, normalized.key), normalized);
				}
				return;
			} catch (err) {
				Logger.warn({err, filePath}, '[CatboxStorageService] Could not load persisted catbox_objects.json');
			}
		}
	}

	private saveToDisk(): void {
		try {
			const filePath = resolveCatboxPersistPath();
			const dir = path.dirname(filePath);
			if (!fs.existsSync(dir)) {
				fs.mkdirSync(dir, {recursive: true});
			}
			const data: Record<string, CatboxStoredObject> = {};
			for (const [k, v] of this.objects.entries()) {
				data[k] = v;
			}
			fs.writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf-8');
		} catch (err) {
			Logger.warn({err}, '[CatboxStorageService] Failed to persist catbox objects to local disk');
		}
	}

	private async syncAllFromDatabase(force = false): Promise<void> {
		if (!hasDatabaseQueryExecutor()) return;
		if (!force && Date.now() - this.lastDbSyncAt < DB_LIST_CACHE_TTL_MS) return;
		try {
			const rows = await fetchMany<SyncCatboxObjectRow>(LIST_CATBOX_OBJECTS_QUERY.bind({}));
			this.lastDbSyncAt = Date.now();
			for (const row of rows) {
				const obj = rowToStoredObject(row);
				this.objects.set(objectIdFor(obj.bucket, obj.key), obj);
			}
		} catch (err) {
			Logger.warn({err}, '[CatboxStorageService] Failed to sync object index from database');
		}
	}

	private async getStoredObject(
		bucket: string,
		key: string,
		bypassCache = false,
	): Promise<CatboxStoredObject | null> {
		const id = objectIdFor(bucket, key);
		if (!bypassCache) {
			const local = this.objects.get(id);
			if (local) return local;
		}
		if (hasDatabaseQueryExecutor()) {
			try {
				const row = await fetchOne<SyncCatboxObjectRow>(GET_CATBOX_OBJECT_QUERY.bind({object_id: id}));
				if (row) {
					const obj = rowToStoredObject(row);
					this.objects.set(id, obj);
					return obj;
				}
			} catch (err) {
				Logger.warn({err, id}, '[CatboxStorageService] Failed to lookup object in database');
			}
		}
		return bypassCache ? (this.objects.get(id) ?? null) : null;
	}

	private async persistStoredObject(obj: CatboxStoredObject): Promise<void> {
		const normalized: CatboxStoredObject = {
			...obj,
			bucket: normalizeBucket(obj.bucket),
			key: normalizeKey(obj.key),
		};
		this.objects.set(objectIdFor(normalized.bucket, normalized.key), normalized);
		this.saveToDisk();
		if (hasDatabaseQueryExecutor()) {
			await upsertOne(SyncCatboxObjects.insert(storedObjectToRow(normalized)));
		}
	}

	private async removeStoredObject(bucket: string, key: string): Promise<void> {
		const id = objectIdFor(bucket, key);
		const cleanKey = normalizeKey(key);
		this.objects.delete(id);
		this.ramCache.delete(cleanKey);
		this.ramCache.delete(`${normalizeBucket(bucket)}/${cleanKey}`);
		this.saveToDisk();
		if (hasDatabaseQueryExecutor()) {
			await deleteOneOrMany(SyncCatboxObjects.deleteByPk({object_id: id}));
		}
	}

	private lookupInMemory(keyOrPath: string): CatboxStoredObject | null {
		const clean = normalizeKey(keyOrPath);
		for (const obj of this.objects.values()) {
			if (obj.bucket === MULTIPART_PART_BUCKET) continue;
			if (obj.key === clean || clean.endsWith(`/${obj.key}`) || obj.key.endsWith(`/${clean}`) || obj.key.endsWith(clean)) {
				return obj;
			}
		}
		const filename = path.posix.basename(clean);
		if (filename) {
			for (const obj of this.objects.values()) {
				if (obj.bucket === MULTIPART_PART_BUCKET) continue;
				if (obj.key === filename || obj.key.endsWith(`/${filename}`)) {
					return obj;
				}
			}
		}
		return null;
	}

	/**
	 * In-memory RAM buffer for instant playback without redundant fetches
	 */
	getInMemoryBuffer(keyOrPath: string): { buffer: Buffer; contentType: string; etag?: string } | null {
		const clean = normalizeKey(keyOrPath);
		for (const [k, v] of this.ramCache.entries()) {
			if (k === clean || clean.endsWith(`/${k}`) || k.endsWith(`/${clean}`) || k.endsWith(clean)) {
				return v;
			}
		}
		return null;
	}

	setInMemoryBuffer(key: string, buffer: Buffer, contentType: string, etag?: string): void {
		if (buffer.byteLength > MAX_RAM_CACHE_BYTES) {
			return;
		}
		const clean = normalizeKey(key);
		if (this.ramCache.size > 60) {
			const firstKey = this.ramCache.keys().next().value;
			if (firstKey) this.ramCache.delete(firstKey);
		}
		this.ramCache.set(clean, { buffer, contentType, etag });
	}

	async resolveMediaBuffer(
		rawPath: string,
	): Promise<{ buffer?: Buffer; redirectUrl?: string; contentType: string; etag?: string } | null> {
		const pathCandidates = expandMediaPathCandidates(rawPath);
		for (const candidate of pathCandidates) {
			const cached = this.getInMemoryBuffer(candidate);
			if (cached) {
				const contentType =
					cached.contentType !== 'application/octet-stream'
						? cached.contentType
						: inferMimeTypeFromBuffer(cached.buffer, rawPath);
				return { buffer: cached.buffer, contentType, etag: cached.etag };
			}
		}

		const bucketCandidates = [
			Config.s3.buckets.cdn,
			Config.s3.buckets.uploads,
			'avatars',
			'fluxer',
			'cdn',
			'uploads',
			'attachments',
		].filter((value, index, self) => Boolean(value) && self.indexOf(value) === index);

		const lookups: Array<{ bucket: string; key: string }> = [];
		for (const candidate of pathCandidates) {
			for (const bucket of bucketCandidates) {
				lookups.push({ bucket, key: candidate });
			}
			const slashIdx = candidate.indexOf('/');
			if (slashIdx > 0) {
				lookups.push({ bucket: candidate.slice(0, slashIdx), key: candidate.slice(slashIdx + 1) });
			}
		}

		let matched: CatboxStoredObject | null = null;
		const exactResults = await Promise.all(lookups.map((item) => this.getStoredObject(item.bucket, item.key)));
		matched = exactResults.find((item): item is CatboxStoredObject => item !== null) ?? null;

		if (!matched) {
			for (const candidate of pathCandidates) {
				matched = this.lookupInMemory(candidate);
				if (matched) break;
			}
		}

		if (!matched && hasDatabaseQueryExecutor()) {
			await this.syncAllFromDatabase(true);
			const refreshedResults = await Promise.all(lookups.map((item) => this.getStoredObject(item.bucket, item.key)));
			matched = refreshedResults.find((item): item is CatboxStoredObject => item !== null) ?? null;
			if (!matched) {
				for (const candidate of pathCandidates) {
					matched = this.lookupInMemory(candidate);
					if (matched) break;
				}
			}
		}

		if (!matched) {
			return null;
		}

		if (isStagedUrl(matched.url)) {
			this.scheduleBackgroundOffload(matched, undefined, {respectCooldown: true});
			this.triggerPendingOffloads(objectIdFor(matched.bucket, matched.key));
			const stagedBytes = await this.readStagedBytes(matched).catch(() => null);
			if (stagedBytes) {
				const buffer = Buffer.isBuffer(stagedBytes) ? stagedBytes : Buffer.from(stagedBytes);
				const inferred = inferMimeTypeFromBuffer(buffer, rawPath);
				const contentType =
					inferred !== 'application/octet-stream' ? inferred : matched.contentType || 'application/octet-stream';
				const etag = matched.etag || computeEtag(buffer);
				this.setInMemoryBuffer(`${matched.bucket}/${matched.key}`, buffer, contentType, etag);
				return {buffer, contentType, etag};
			}
			const refreshed = await this.getStoredObject(matched.bucket, matched.key, true);
			if (!refreshed || isStagedUrl(refreshed.url)) {
				return null;
			}
			matched = refreshed;
		}

		this.triggerPendingOffloads();

		if (process.env.VERCEL && matched.size > DIRECT_REDIRECT_THRESHOLD_BYTES && isRemoteHttpUrl(matched.url)) {
			return {
				redirectUrl: matched.url,
				contentType: matched.contentType,
				etag: matched.etag,
			};
		}

		const res = await fetch(matched.url).catch(() => null);
		if (!res || !res.ok) {
			return null;
		}
		const buffer = Buffer.from(await res.arrayBuffer());
		const inferred = inferMimeTypeFromBuffer(buffer, rawPath);
		const contentType =
			inferred !== 'application/octet-stream'
				? inferred
				: matched.contentType || res.headers.get('content-type') || 'application/octet-stream';
		const etag = matched.etag || computeEtag(buffer);
		this.setInMemoryBuffer(`${matched.bucket}/${matched.key}`, buffer, contentType, etag);
		return { buffer, contentType, etag };
	}

	/**
	 * Infer MIME type from file extension
	 */
	inferMimeType(filePath: string): string {
		const ext = path.extname(filePath).toLowerCase();
		switch (ext) {
			case '.jpg':
			case '.jpeg':
				return 'image/jpeg';
			case '.png':
				return 'image/png';
			case '.gif':
				return 'image/gif';
			case '.webp':
				return 'image/webp';
			case '.svg':
				return 'image/svg+xml';
			case '.bmp':
				return 'image/bmp';
			case '.ico':
				return 'image/x-icon';
			case '.mp4':
				return 'video/mp4';
			case '.webm':
				return 'video/webm';
			case '.mov':
				return 'video/quicktime';
			case '.mkv':
				return 'video/x-matroska';
			case '.mp3':
				return 'audio/mpeg';
			case '.ogg':
				return 'audio/ogg';
			case '.wav':
				return 'audio/wav';
			case '.flac':
				return 'audio/flac';
			case '.pdf':
				return 'application/pdf';
			case '.json':
				return 'application/json';
			case '.txt':
				return 'text/plain';
			default:
				return 'application/octet-stream';
		}
	}

	/**
	 * Direct Catbox URL lookup by key or partial path
	 */
	findDirectUrl(keyOrPath: string): string | null {
		let match = this.lookupInMemory(keyOrPath);
		if (!match) {
			this.loadFromDisk();
			match = this.lookupInMemory(keyOrPath);
		}
		return match && isRemoteHttpUrl(match.url) ? match.url : null;
	}

	private async uploadToCatbox(bytes: Uint8Array, filename: string): Promise<string> {
		const form = new FormData();
		form.append('reqtype', 'fileupload');
		const userhash = getCatboxUserhash();
		if (userhash) {
			form.append('userhash', userhash);
		}
		const blob = new Blob([Buffer.from(bytes)]);
		form.append('fileToUpload', blob, filename);

		Logger.info({filename, byteLength: bytes.length}, '[CatboxStorageService] Uploading object to Catbox');
		const response = await fetch(getCatboxEndpoint(), {
			method: 'POST',
			body: form,
		});

		const rawText = (await response.text()).trim();
		if (rawText.startsWith('http://') || rawText.startsWith('https://')) {
			if (bytes.length > 0) {
				try {
					const verifyRes = await fetch(rawText, {method: 'HEAD'});
					const contentLen = verifyRes.headers.get('content-length');
					if (verifyRes.ok && contentLen === '0') {
						throw new Error(
							`Catbox returned a 0-byte file (${rawText}) for non-empty upload (${bytes.length} bytes)`,
						);
					}
				} catch (verifyErr) {
					if (verifyErr instanceof Error && verifyErr.message.includes('0-byte file')) {
						throw verifyErr;
					}
				}
			}
			Logger.info({filename, url: rawText}, '[CatboxStorageService] Uploaded object to Catbox');
			return rawText;
		}

		if (!response.ok) {
			throw new Error(`Catbox upload failed with status ${response.status}: ${rawText}`);
		}

		if (!rawText) {
			throw new Error(
				'Catbox upload returned an empty response (catbox.moe uploads may be paused or experiencing storage issues)',
			);
		}

		throw new Error(`Catbox returned invalid response: ${rawText}`);
	}

	async uploadObject(params: {
		bucket: string;
		key: string;
		body: Uint8Array | Readable;
		contentType?: string;
		expiresAt?: Date;
	}): Promise<void> {
		const data = params.body instanceof Uint8Array ? params.body : await streamToBuffer(params.body);
		const cleanBucket = normalizeBucket(params.bucket);
		const cleanKey = normalizeKey(params.key);
		const filename = path.posix.basename(cleanKey) || 'attachment.bin';
		const buffer = Buffer.isBuffer(data) ? data : Buffer.from(data);
		const inferred = inferMimeTypeFromBuffer(buffer, filename);
		const cType =
			!params.contentType || params.contentType === 'application/octet-stream'
				? inferred !== 'application/octet-stream'
					? inferred
					: params.contentType || 'application/octet-stream'
				: params.contentType;
		const etag = computeEtag(buffer);
		this.setInMemoryBuffer(`${cleanBucket}/${cleanKey}`, buffer, cType, etag);

		let storedUrl: string | null = null;
		const staging = this.getBlobStaging();
		if (staging) {
			try {
				await staging.uploadObject({
					bucket: cleanBucket,
					key: cleanKey,
					body: buffer,
					contentType: cType,
					expiresAt: params.expiresAt,
				});
				storedUrl = `${STAGED_BLOB_PREFIX}${cleanBucket}/${cleanKey}`;
			} catch (err) {
				if (!isBlobSuspendedOrQuotaError(err)) {
					throw err;
				}
				Logger.warn(
					{err, bucket: cleanBucket, key: cleanKey},
					'[CatboxStorageService] Blob staging unavailable; falling back to alternative staging/direct Catbox',
				);
			}
		}

		if (!storedUrl && process.env.SYNC_STORAGE_BACKEND?.trim().toLowerCase() !== 'catbox-direct') {
			if (!process.env.VERCEL || process.env.SYNC_DATA_DIR?.trim()) {
				const localPath = resolveLocalStageFilePath(cleanBucket, cleanKey);
				await fs.promises.mkdir(path.dirname(localPath), {recursive: true});
				await fs.promises.writeFile(localPath, buffer);
				storedUrl = `${STAGED_LOCAL_PREFIX}${cleanBucket}/${cleanKey}`;
			}
		}

		if (!storedUrl) {
			storedUrl = await this.uploadToCatbox(buffer, filename);
		}

		const obj: CatboxStoredObject = {
			bucket: cleanBucket,
			key: cleanKey,
			url: storedUrl,
			size: buffer.length,
			contentType: cType,
			etag,
			sha256: computeSha256(buffer),
			lastModified: new Date().toISOString(),
		};

		await this.persistStoredObject(obj);
		if (isStagedUrl(storedUrl)) {
			this.scheduleBackgroundOffload(obj, buffer);
		}
	}

	async uploadObjectFromFile(params: {
		bucket: string;
		key: string;
		filePath: string;
		contentType?: string;
		contentLength?: number;
		expiresAt?: Date;
	}): Promise<void> {
		const data = await fs.promises.readFile(params.filePath);
		await this.uploadObject({
			bucket: params.bucket,
			key: params.key,
			body: data,
			contentType: params.contentType,
			expiresAt: params.expiresAt,
		});
	}

	async deleteObject(bucket: string, key: string): Promise<void> {
		const existing = await this.getStoredObject(bucket, key);
		await this.removeStoredObject(bucket, key);
		await this.deleteStagedData(bucket, key, existing?.url);
	}

	async getObjectMetadata(
		bucket: string,
		key: string,
	): Promise<{
		contentLength: number;
		contentType: string;
		etag?: string;
		lastModified?: Date;
	} | null> {
		const obj = await this.getStoredObject(bucket, key);
		if (!obj) return null;
		return {
			contentLength: obj.size,
			contentType: obj.contentType,
			etag: obj.etag,
			lastModified: new Date(obj.lastModified),
		};
	}

	async computeObjectSha256(bucket: string, key: string): Promise<string> {
		const obj = await this.getStoredObject(bucket, key);
		if (!obj) throw noSuchKeyError(key);
		if (obj.sha256) return obj.sha256;

		const bytes = await this.readObject(bucket, key);
		obj.sha256 = computeSha256(bytes);
		await this.persistStoredObject(obj);
		return obj.sha256;
	}

	async readObject(bucket: string, key: string, maxBytes?: number): Promise<Uint8Array> {
		const cached = this.getInMemoryBuffer(`${normalizeBucket(bucket)}/${normalizeKey(key)}`);
		if (cached) {
			return maxBytes !== undefined && cached.buffer.length > maxBytes
				? cached.buffer.subarray(0, maxBytes)
				: cached.buffer;
		}
		let obj = await this.getStoredObject(bucket, key);
		if (!obj) throw noSuchKeyError(key);

		if (isStagedUrl(obj.url)) {
			this.scheduleBackgroundOffload(obj, undefined, {respectCooldown: true});
			try {
				const stagedBytes = await this.readStagedBytes(obj);
				const fullBuffer = Buffer.isBuffer(stagedBytes) ? stagedBytes : Buffer.from(stagedBytes);
				this.setInMemoryBuffer(`${obj.bucket}/${obj.key}`, fullBuffer, obj.contentType, obj.etag);
				return maxBytes !== undefined && fullBuffer.length > maxBytes
					? fullBuffer.subarray(0, maxBytes)
					: fullBuffer;
			} catch (err) {
				const refreshed = await this.getStoredObject(bucket, key, true);
				if (!refreshed || isStagedUrl(refreshed.url)) {
					throw err;
				}
				obj = refreshed;
			}
		}

		const res = await fetch(obj.url);
		if (!res.ok) {
			throw new Error(`Failed to fetch from Catbox (${obj.url}): status ${res.status}`);
		}
		const ab = await res.arrayBuffer();
		const fullBuffer = Buffer.from(ab);
		this.setInMemoryBuffer(`${obj.bucket}/${obj.key}`, fullBuffer, obj.contentType, obj.etag);
		let result = new Uint8Array(fullBuffer);
		if (maxBytes !== undefined && result.length > maxBytes) {
			result = result.subarray(0, maxBytes);
		}
		return result;
	}

	async streamObject(params: {bucket: string; key: string; range?: string}): Promise<{
		body: Readable;
		contentLength: number;
		contentRange?: string | null;
		contentType?: string | null;
		etag?: string | null;
		lastModified?: Date | null;
	} | null> {
		let obj = await this.getStoredObject(params.bucket, params.key);
		if (!obj) return null;

		if (obj.url.startsWith(STAGED_BLOB_PREFIX)) {
			this.scheduleBackgroundOffload(obj, undefined, {respectCooldown: true});
			const staging = this.getBlobStaging();
			if (staging) {
				const streamed = await staging.streamObject({bucket: obj.bucket, key: obj.key, range: params.range}).catch(() => null);
				if (streamed) return streamed;
			}
			const refreshed = await this.getStoredObject(params.bucket, params.key, true);
			if (!refreshed || isStagedUrl(refreshed.url)) return null;
			obj = refreshed;
		}

		if (obj.url.startsWith(STAGED_LOCAL_PREFIX)) {
			this.scheduleBackgroundOffload(obj, undefined, {respectCooldown: true});
			const bytes = Buffer.from(await this.readStagedBytes(obj));
			return {
				body: Readable.from(bytes),
				contentLength: bytes.length,
				contentRange: null,
				contentType: obj.contentType,
				etag: obj.etag,
				lastModified: new Date(obj.lastModified),
			};
		}

		const headers: Record<string, string> = {};
		if (params.range) {
			headers['Range'] = params.range;
		}

		const res = await fetch(obj.url, {headers});
		if (!res.ok && res.status !== 206) {
			throw new Error(`Catbox stream error (${obj.url}): HTTP ${res.status}`);
		}

		const body = Readable.fromWeb(res.body as unknown as Parameters<typeof Readable.fromWeb>[0]);
		return {
			body,
			contentLength: Number(res.headers.get('content-length') || obj.size),
			contentRange: res.headers.get('content-range'),
			contentType: res.headers.get('content-type') || obj.contentType,
			etag: obj.etag,
			lastModified: new Date(obj.lastModified),
		};
	}

	async writeObjectToDisk(bucket: string, key: string, filePath: string): Promise<void> {
		const bytes = await this.readObject(bucket, key);
		const dir = path.dirname(filePath);
		if (!fs.existsSync(dir)) {
			await fs.promises.mkdir(dir, {recursive: true});
		}
		await fs.promises.writeFile(filePath, Buffer.from(bytes));
	}

	async copyObject(params: {
		sourceBucket: string;
		sourceKey: string;
		destinationBucket: string;
		destinationKey: string;
		newContentType?: string;
	}): Promise<void> {
		const src = await this.getStoredObject(params.sourceBucket, params.sourceKey);
		if (!src) {
			throw noSuchKeyError(params.sourceKey);
		}

		if (isStagedUrl(src.url)) {
			try {
				const bytes = await this.readObject(params.sourceBucket, params.sourceKey);
				await this.uploadObject({
					bucket: params.destinationBucket,
					key: params.destinationKey,
					body: bytes,
					contentType: params.newContentType || src.contentType,
				});
				return;
			} catch {
				// Source may have finished offloading concurrently and deleted from staging; check DB row again
				const refreshed = await this.getStoredObject(params.sourceBucket, params.sourceKey);
				if (refreshed && isRemoteHttpUrl(refreshed.url)) {
					await this.persistStoredObject({
						bucket: normalizeBucket(params.destinationBucket),
						key: normalizeKey(params.destinationKey),
						url: refreshed.url,
						size: refreshed.size,
						contentType: params.newContentType || refreshed.contentType,
						etag: refreshed.etag,
						sha256: refreshed.sha256,
						lastModified: new Date().toISOString(),
					});
					return;
				}
				throw noSuchKeyError(params.sourceKey);
			}
		}

		const destObj: CatboxStoredObject = {
			bucket: normalizeBucket(params.destinationBucket),
			key: normalizeKey(params.destinationKey),
			url: src.url,
			size: src.size,
			contentType: params.newContentType || src.contentType,
			etag: src.etag,
			sha256: src.sha256,
			lastModified: new Date().toISOString(),
		};

		await this.persistStoredObject(destObj);
	}

	async getPresignedDownloadURL(params: {
		bucket: string;
		key: string;
		expiresIn?: number;
		responseContentType?: string;
		responseContentDisposition?: string;
	}): Promise<string> {
		const obj = await this.getStoredObject(params.bucket, params.key);
		if (obj && isRemoteHttpUrl(obj.url)) {
			return obj.url;
		}
		const base = Config.endpoints.media.replace(/\/+$/, '');
		return `${base}/${normalizeKey(params.key)}`;
	}

	async getPresignedUploadURL(params: {
		bucket: string;
		key: string;
		contentType?: string;
		contentLength?: number;
		expiresIn?: number;
	}): Promise<string> {
		const baseUrl = Config.mediaProxy.uploadRelay.endpoint.replace(/\/+$/, '');
		return `${baseUrl}/upload-relay/${params.bucket}/${params.key}`;
	}

	async getPresignedUploadPartURL(params: {
		bucket: string;
		key: string;
		uploadId: string;
		partNumber: number;
		contentLength?: number;
		expiresIn?: number;
	}): Promise<string> {
		const baseUrl = Config.mediaProxy.uploadRelay.endpoint.replace(/\/+$/, '');
		return `${baseUrl}/upload-relay/${params.bucket}/${params.key}?uploadId=${params.uploadId}&partNumber=${params.partNumber}`;
	}

	async uploadAvatar(params: {prefix: string; key: string; body: Uint8Array}): Promise<void> {
		const cleanKey = normalizeKey(`${params.prefix}/${params.key}`);
		const inferred = inferMimeTypeFromBuffer(params.body, params.key);
		await this.uploadObject({
			bucket: Config.s3.buckets.cdn,
			key: cleanKey,
			body: params.body,
			contentType: inferred !== 'application/octet-stream' ? inferred : 'image/png',
		});
	}

	async deleteAvatar(params: {prefix: string; key: string}): Promise<void> {
		const cleanKey = normalizeKey(`${params.prefix}/${params.key}`);
		await Promise.all([
			this.deleteObject(Config.s3.buckets.cdn, cleanKey),
			Config.s3.buckets.cdn !== 'avatars' ? this.deleteObject('avatars', cleanKey) : Promise.resolve(),
		]);
	}

	async listObjects(params: {bucket: string; prefix: string; maxObjects?: number}): Promise<
		ReadonlyArray<{
			key: string;
			lastModified?: Date;
		}>
	> {
		await this.syncAllFromDatabase(false);
		const cleanBucket = normalizeBucket(params.bucket);
		const cleanPrefix = normalizeKey(params.prefix);
		const max = params.maxObjects ?? 1000;
		const matches: Array<{key: string; lastModified: Date}> = [];

		for (const obj of this.objects.values()) {
			if (obj.bucket === cleanBucket && obj.key.startsWith(cleanPrefix)) {
				matches.push({key: obj.key, lastModified: new Date(obj.lastModified)});
				if (matches.length > max) {
					throw new StorageObjectListingOverflowError(params.bucket, cleanPrefix, max);
				}
			}
		}

		matches.sort((a, b) => compareText(a.key, b.key));
		return matches;
	}

	async createMultipartUpload(params: {bucket: string; key: string; contentType?: string}): Promise<{
		uploadId: string;
	}> {
		const uploadId = crypto.randomUUID();
		const meta: CatboxStoredObject = {
			bucket: MULTIPART_PART_BUCKET,
			key: `${uploadId}/__meta`,
			url: `sync://multipart/${uploadId}`,
			size: 0,
			contentType: JSON.stringify({
				bucket: normalizeBucket(params.bucket),
				key: normalizeKey(params.key),
				contentType: params.contentType,
			}),
			etag: '',
			sha256: '',
			lastModified: new Date().toISOString(),
		};
		this.multipartUploads.set(uploadId, {
			parts: new Map(),
			key: normalizeKey(params.key),
			bucket: normalizeBucket(params.bucket),
			contentType: params.contentType,
		});
		await this.persistStoredObject(meta);
		return {uploadId};
	}

	async listParts(params: {bucket: string; key: string; uploadId: string}): Promise<
		Array<{
			partNumber: number;
			etag: string;
			size?: number;
		}>
	> {
		await this.syncAllFromDatabase(true);
		const partsMap = new Map<number, {partNumber: number; etag: string; size?: number}>();
		const upload = this.multipartUploads.get(params.uploadId);
		if (upload) {
			for (const [partNumber, partData] of upload.parts.entries()) {
				partsMap.set(partNumber, {
					partNumber,
					etag: computeEtag(partData),
					size: partData.length,
				});
			}
		}
		const partPrefix = `${params.uploadId}/part_`;
		for (const obj of this.objects.values()) {
			if (obj.bucket === MULTIPART_PART_BUCKET && obj.key.startsWith(partPrefix)) {
				const partNumber = Number(obj.key.slice(partPrefix.length));
				if (Number.isInteger(partNumber) && partNumber > 0 && !partsMap.has(partNumber)) {
					partsMap.set(partNumber, {partNumber, etag: obj.etag, size: obj.size});
				}
			}
		}
		return [...partsMap.values()].sort((a, b) => a.partNumber - b.partNumber);
	}

	async uploadPart(params: {
		bucket: string;
		key: string;
		uploadId: string;
		partNumber: number;
		body: Uint8Array | Readable;
	}): Promise<string> {
		const data = params.body instanceof Uint8Array ? params.body : await streamToBuffer(params.body);
		const buffer = Buffer.isBuffer(data) ? data : Buffer.from(data);
		const etag = computeEtag(buffer);
		let upload = this.multipartUploads.get(params.uploadId);
		if (!upload) {
			const metaObj = await this.getStoredObject(MULTIPART_PART_BUCKET, `${params.uploadId}/__meta`);
			if (!metaObj) throw new Error(`Invalid uploadId: ${params.uploadId}`);
			const parsed = JSON.parse(metaObj.contentType) as {bucket: string; key: string; contentType?: string};
			upload = {parts: new Map(), bucket: parsed.bucket, key: parsed.key, contentType: parsed.contentType};
			this.multipartUploads.set(params.uploadId, upload);
		}
		upload.parts.set(params.partNumber, buffer);

		if (hasDatabaseQueryExecutor() || process.env.VERCEL) {
			const partKey = `${params.uploadId}/part_${String(params.partNumber).padStart(6, '0')}`;
			let partUrl: string | null = null;
			const staging = this.getBlobStaging();
			if (staging) {
				try {
					await staging.uploadObject({
						bucket: MULTIPART_PART_BUCKET,
						key: partKey,
						body: buffer,
						contentType: 'application/octet-stream',
					});
					partUrl = `${STAGED_BLOB_PREFIX}${MULTIPART_PART_BUCKET}/${partKey}`;
				} catch (err) {
					if (!isBlobSuspendedOrQuotaError(err)) {
						throw err;
					}
				}
			}
			if (!partUrl) {
				partUrl = await this.uploadToCatbox(buffer, `part_${params.partNumber}.bin`);
			}
			await this.persistStoredObject({
				bucket: MULTIPART_PART_BUCKET,
				key: partKey,
				url: partUrl,
				size: buffer.length,
				contentType: 'application/octet-stream',
				etag,
				sha256: computeSha256(buffer),
				lastModified: new Date().toISOString(),
			});
		}
		return etag;
	}

	async completeMultipartUpload(params: {
		bucket: string;
		key: string;
		uploadId: string;
		parts: Array<{
			partNumber: number;
			etag: string;
		}>;
	}): Promise<void> {
		await this.syncAllFromDatabase(true);
		let upload = this.multipartUploads.get(params.uploadId);
		if (!upload) {
			const metaObj = await this.getStoredObject(MULTIPART_PART_BUCKET, `${params.uploadId}/__meta`);
			if (!metaObj) throw new Error(`Invalid uploadId: ${params.uploadId}`);
			const parsed = JSON.parse(metaObj.contentType) as {bucket: string; key: string; contentType?: string};
			upload = {parts: new Map(), bucket: parsed.bucket, key: parsed.key, contentType: parsed.contentType};
		}

		const sortedParts = [...params.parts].sort((a, b) => a.partNumber - b.partNumber);
		const chunks: Array<Uint8Array> = [];
		for (const p of sortedParts) {
			let part = upload.parts.get(p.partNumber);
			if (!part) {
				const partKey = `${params.uploadId}/part_${String(p.partNumber).padStart(6, '0')}`;
				const partObj = await this.getStoredObject(MULTIPART_PART_BUCKET, partKey);
				if (partObj) {
					if (isStagedUrl(partObj.url)) {
						part = await this.readStagedBytes(partObj);
					} else {
						const res = await fetch(partObj.url);
						if (!res.ok) throw new Error(`Failed to fetch multipart chunk ${p.partNumber}: ${res.status}`);
						part = new Uint8Array(await res.arrayBuffer());
					}
				}
			}
			if (part) {
				chunks.push(part);
			}
		}

		const totalLength = chunks.reduce((acc, c) => acc + c.length, 0);
		const combined = new Uint8Array(totalLength);
		let offset = 0;
		for (const c of chunks) {
			combined.set(c, offset);
			offset += c.length;
		}

		await this.uploadObject({
			bucket: upload.bucket,
			key: upload.key,
			body: combined,
			contentType: upload.contentType,
		});

		await this.abortMultipartUpload({bucket: upload.bucket, key: upload.key, uploadId: params.uploadId});
	}

	async abortMultipartUpload(params: {bucket: string; key: string; uploadId: string}): Promise<void> {
		this.multipartUploads.delete(params.uploadId);
		await this.removeStoredObject(MULTIPART_PART_BUCKET, `${params.uploadId}/__meta`).catch(() => {});
		const prefix = `${params.uploadId}/part_`;
		const cleanupObjs = [...this.objects.values()].filter(
			(obj) => obj.bucket === MULTIPART_PART_BUCKET && obj.key.startsWith(prefix),
		);
		await Promise.all(
			cleanupObjs.map(async (obj) => {
				await this.removeStoredObject(MULTIPART_PART_BUCKET, obj.key).catch(() => {});
				await this.deleteStagedData(MULTIPART_PART_BUCKET, obj.key, obj.url).catch(() => {});
			}),
		);
	}
}
