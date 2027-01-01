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
	deleteFirebaseMedia,
	getFirebaseMedia,
	isFirebaseConfigured,
	putFirebaseMedia,
} from '@app/api/database/FirebaseClient';
import {
	type IStorageService,
	StorageObjectListingOverflowError,
} from '@app/api/infrastructure/IStorageService';
import {
	expandMediaPathCandidates,
	inferMimeTypeFromBuffer,
} from '@app/api/infrastructure/VercelBlobStorageService';
import {Logger} from '@app/api/Logger';
import {compareText} from '@app/api/utils/StringComparison';
import {S3ServiceException} from '@aws-sdk/client-s3';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const LEGACY_OBJECT_ID_SEPARATOR = '\u0000';
const MULTIPART_PART_BUCKET = '__sync_catbox_parts';
const FIREBASE_MEDIA_URL_PREFIX = 'firebase-media://';
const MAX_RAM_CACHE_ENTRY_BYTES = 2 * 1024 * 1024;
const MAX_RAM_CACHE_TOTAL_BYTES = 24 * 1024 * 1024;
const MAX_MULTIPART_UPLOADS = 24;
const MULTIPART_UPLOAD_TTL_MS = 15 * 60_000;
const DIRECT_REDIRECT_THRESHOLD_BYTES = 4 * 1024 * 1024;
const DB_LIST_CACHE_TTL_MS = 500;

export interface CatboxStorageServiceOptions {
	onStateChanged?: () => Promise<void>;
}

function isRemoteHttpUrl(url: string): boolean {
	return url.startsWith('http://') || url.startsWith('https://');
}

function isFirebaseMediaUrl(url: string): boolean {
	return url.startsWith(FIREBASE_MEDIA_URL_PREFIX);
}

function extractFirebaseMediaId(url: string): string {
	return url.slice(FIREBASE_MEDIA_URL_PREFIX.length);
}

function extensionForMimeType(contentType: string): string {
	const mime = contentType.split(';')[0]?.trim().toLowerCase() ?? '';
	switch (mime) {
		case 'image/png':
			return '.png';
		case 'image/jpeg':
			return '.jpg';
		case 'image/gif':
			return '.gif';
		case 'image/webp':
			return '.webp';
		case 'image/svg+xml':
			return '.svg';
		case 'video/mp4':
			return '.mp4';
		case 'video/webm':
			return '.webm';
		case 'audio/mpeg':
			return '.mp3';
		case 'audio/ogg':
			return '.ogg';
		case 'audio/wav':
			return '.wav';
		case 'application/pdf':
			return '.pdf';
		case 'application/json':
			return '.json';
		case 'text/plain':
			return '.txt';
		default:
			return '.bin';
	}
}

function ensureFilenameHasExtension(filename: string, contentType: string): string {
	const ext = path.posix.extname(filename);
	if (ext) return filename;
	return `${filename}${extensionForMimeType(contentType)}`;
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
	private ramCacheBytes = 0;
	private multipartUploads: Map<
		string,
		{
			parts: Map<number, Uint8Array>;
			key: string;
			bucket: string;
			contentType?: string;
			updatedAtMs: number;
		}
	> = new Map();
	private lastDbSyncAt = 0;

	constructor(_options: CatboxStorageServiceOptions = {}) {
		this.loadFromDisk();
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
		const existing = this.objects.get(id) ?? (await this.getStoredObject(bucket, key).catch(() => null));
		this.objects.delete(id);
		const removedClean = this.ramCache.get(cleanKey);
		if (removedClean) {
			this.ramCacheBytes -= removedClean.buffer.byteLength;
			this.ramCache.delete(cleanKey);
		}
		const scopedKey = `${normalizeBucket(bucket)}/${cleanKey}`;
		const removedScoped = this.ramCache.get(scopedKey);
		if (removedScoped) {
			this.ramCacheBytes -= removedScoped.buffer.byteLength;
			this.ramCache.delete(scopedKey);
		}
		this.saveToDisk();
		if (hasDatabaseQueryExecutor()) {
			await deleteOneOrMany(SyncCatboxObjects.deleteByPk({object_id: id}));
		}
		if (existing && isFirebaseMediaUrl(existing.url)) {
			await deleteFirebaseMedia(extractFirebaseMediaId(existing.url)).catch(() => {});
		}
	}

	private isPrivateTarget(bucket: string, key: string): boolean {
		const b = normalizeBucket(bucket).toLowerCase();
		const k = normalizeKey(key).toLowerCase();
		const harvests = Config.s3.buckets.harvests?.trim().toLowerCase();
		const reports = Config.s3.buckets.reports?.trim().toLowerCase();
		if (
			b === 'fluxer-harvests' ||
			b === 'fluxer-reports' ||
			b === 'harvests' ||
			b === 'reports' ||
			(harvests && b === harvests) ||
			(reports && b === reports)
		) {
			return true;
		}
		return k.startsWith('exports/') || k.startsWith('archives/') || k.includes('/exports/') || k.includes('/archives/');
	}

	private lookupInMemory(keyOrPath: string): CatboxStoredObject | null {
		const clean = normalizeKey(keyOrPath);
		if (this.isPrivateTarget('', clean)) return null;
		for (const obj of this.objects.values()) {
			if (obj.bucket === MULTIPART_PART_BUCKET) continue;
			if (this.isPrivateTarget(obj.bucket, obj.key)) continue;
			if (obj.key === clean || clean.endsWith(`/${obj.key}`) || obj.key.endsWith(`/${clean}`) || obj.key.endsWith(clean)) {
				return obj;
			}
		}
		return null;
	}

	private pruneMultipartUploads(nowMs = Date.now()): void {
		for (const [id, entry] of this.multipartUploads.entries()) {
			if (nowMs - entry.updatedAtMs > MULTIPART_UPLOAD_TTL_MS) {
				entry.parts.clear();
				this.multipartUploads.delete(id);
			}
		}
		while (this.multipartUploads.size >= MAX_MULTIPART_UPLOADS) {
			const oldest = this.multipartUploads.keys().next().value;
			if (!oldest) break;
			this.multipartUploads.get(oldest)?.parts.clear();
			this.multipartUploads.delete(oldest);
		}
	}

	/**
	 * In-memory byte-budgeted LRU buffer for fast playback without unbounded RSS growth.
	 */
	getInMemoryBuffer(keyOrPath: string): { buffer: Buffer; contentType: string; etag?: string } | null {
		const clean = normalizeKey(keyOrPath);
		const direct = this.ramCache.get(clean);
		if (direct) {
			this.ramCache.delete(clean);
			this.ramCache.set(clean, direct);
			return direct;
		}
		for (const [k, v] of this.ramCache.entries()) {
			if (clean.endsWith(`/${k}`) || k.endsWith(`/${clean}`) || k.endsWith(clean)) {
				// Promote to MRU tail
				this.ramCache.delete(k);
				this.ramCache.set(k, v);
				return v;
			}
		}
		return null;
	}

	setInMemoryBuffer(key: string, buffer: Buffer, contentType: string, etag?: string): void {
		if (buffer.byteLength > MAX_RAM_CACHE_ENTRY_BYTES) {
			return;
		}
		const clean = normalizeKey(key);
		const prev = this.ramCache.get(clean);
		if (prev) {
			this.ramCacheBytes -= prev.buffer.byteLength;
			this.ramCache.delete(clean);
		}
		while (this.ramCacheBytes + buffer.byteLength > MAX_RAM_CACHE_TOTAL_BYTES && this.ramCache.size > 0) {
			const oldestKey = this.ramCache.keys().next().value;
			if (!oldestKey) break;
			const oldestVal = this.ramCache.get(oldestKey);
			if (oldestVal) {
				this.ramCacheBytes -= oldestVal.buffer.byteLength;
			}
			this.ramCache.delete(oldestKey);
		}
		this.ramCache.set(clean, { buffer, contentType, etag });
		this.ramCacheBytes += buffer.byteLength;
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
		const seenLookups = new Set<string>();
		const pushLookup = (bucket: string, key: string) => {
			if (this.isPrivateTarget(bucket, key)) return;
			const id = `${bucket}:${key}`;
			if (seenLookups.has(id)) return;
			seenLookups.add(id);
			lookups.push({ bucket, key });
		};
		for (const candidate of pathCandidates) {
			if (this.isPrivateTarget('', candidate)) continue;
			for (const bucket of bucketCandidates) {
				pushLookup(bucket, candidate);
			}
			const slashIdx = candidate.indexOf('/');
			if (slashIdx > 0) {
				pushLookup(candidate.slice(0, slashIdx), candidate.slice(slashIdx + 1));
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

		if (process.env.VERCEL && matched.size > DIRECT_REDIRECT_THRESHOLD_BYTES && isRemoteHttpUrl(matched.url)) {
			const redirectContentType =
				matched.contentType && matched.contentType !== 'application/octet-stream'
					? matched.contentType
					: this.inferMimeType(matched.url) !== 'application/octet-stream'
						? this.inferMimeType(matched.url)
						: this.inferMimeType(rawPath) !== 'application/octet-stream'
							? this.inferMimeType(rawPath)
							: this.inferMimeType(matched.key);
			return {
				redirectUrl: matched.url,
				contentType: redirectContentType,
				etag: matched.etag,
			};
		}

		const fetched = await this.fetchStoredObjectBytes(matched).catch(() => null);
		if (!fetched) {
			return null;
		}
		const {buffer, upstreamContentType} = fetched;
		const inferred = inferMimeTypeFromBuffer(buffer, rawPath);
		const contentType =
			inferred !== 'application/octet-stream'
				? inferred
				: matched.contentType || upstreamContentType || 'application/octet-stream';
		const etag = matched.etag || computeEtag(buffer);
		this.setInMemoryBuffer(`${matched.bucket}/${matched.key}`, buffer, contentType, etag);
		return { buffer, contentType, etag };
	}

	private async fetchStoredObjectBytes(
		obj: CatboxStoredObject,
	): Promise<{buffer: Buffer; upstreamContentType: string}> {
		if (isFirebaseMediaUrl(obj.url)) {
			const stored = await getFirebaseMedia(extractFirebaseMediaId(obj.url));
			if (!stored) {
				throw new Error(`Missing Firebase media payload for ${obj.key}`);
			}
			return {buffer: stored.buffer, upstreamContentType: stored.contentType};
		}
		const res = await fetch(obj.url);
		if (!res.ok) {
			throw new Error(`Failed to fetch from Catbox (${obj.url}): status ${res.status}`);
		}
		const ab = await res.arrayBuffer();
		return {
			buffer: Buffer.from(ab),
			upstreamContentType: res.headers.get('content-type') || 'application/octet-stream',
		};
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

	private async uploadToCatbox(bytes: Uint8Array, filename: string, contentType = 'application/octet-stream'): Promise<string> {
		const safeFilename = ensureFilenameHasExtension(filename, contentType);
		const form = new FormData();
		form.append('reqtype', 'fileupload');
		const userhash = getCatboxUserhash();
		if (userhash) {
			form.append('userhash', userhash);
		}
		const blob = new Blob([Buffer.from(bytes)], {type: contentType});
		form.append('fileToUpload', blob, safeFilename);

		Logger.info({filename: safeFilename, byteLength: bytes.length}, '[CatboxStorageService] Uploading object to Catbox');
		const response = await fetch(getCatboxEndpoint(), {
			method: 'POST',
			headers: {
				'user-agent': 'Mozilla/5.0 (compatible; SYNC-Media/1.0)',
			},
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
			Logger.info({filename: safeFilename, url: rawText}, '[CatboxStorageService] Uploaded object to Catbox');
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

	private async uploadPayloadWithFirebaseFallback(
		bytes: Uint8Array,
		filename: string,
		contentType: string,
		mediaKey: string,
	): Promise<string> {
		try {
			return await this.uploadToCatbox(bytes, filename, contentType);
		} catch (catboxErr) {
			if (!isFirebaseConfigured()) {
				throw catboxErr;
			}
			const mediaId = `${computeSha256(bytes).slice(0, 16)}_${crypto.createHash('sha1').update(mediaKey).digest('hex').slice(0, 16)}`;
			Logger.warn(
				{err: catboxErr, filename, byteLength: bytes.length, mediaId},
				'[CatboxStorageService] Catbox unavailable from host; storing media payload in Firebase fallback',
			);
			await putFirebaseMedia(mediaId, bytes, contentType);
			return `${FIREBASE_MEDIA_URL_PREFIX}${mediaId}`;
		}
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
		if (this.isPrivateTarget(cleanBucket, cleanKey)) {
			throw new Error('Refusing to upload private harvest/report archive to public Catbox storage.');
		}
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
		const directUrl = await this.uploadPayloadWithFirebaseFallback(
			buffer,
			filename,
			cType,
			`${cleanBucket}/${cleanKey}`,
		);

		const obj: CatboxStoredObject = {
			bucket: cleanBucket,
			key: cleanKey,
			url: directUrl,
			size: buffer.length,
			contentType: cType,
			etag,
			sha256: computeSha256(buffer),
			lastModified: new Date().toISOString(),
		};

		await this.persistStoredObject(obj);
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
		await this.removeStoredObject(bucket, key);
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
		const obj = await this.getStoredObject(bucket, key);
		if (!obj) throw noSuchKeyError(key);

		const {buffer: fullBuffer} = await this.fetchStoredObjectBytes(obj);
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
		const obj = await this.getStoredObject(params.bucket, params.key);
		if (!obj) return null;

		if (isFirebaseMediaUrl(obj.url)) {
			const {buffer, upstreamContentType} = await this.fetchStoredObjectBytes(obj);
			const total = buffer.byteLength;
			let sliced = buffer;
			let contentRange: string | null = null;
			const rangeMatch = params.range ? /^bytes=(\d*)-(\d*)$/i.exec(params.range.trim()) : null;
			if (rangeMatch && total > 0) {
				const start = rangeMatch[1] ? Number(rangeMatch[1]) : 0;
				const end = rangeMatch[2] ? Math.min(total - 1, Number(rangeMatch[2])) : total - 1;
				if (Number.isFinite(start) && Number.isFinite(end) && start >= 0 && start <= end && start < total) {
					sliced = buffer.subarray(start, end + 1);
					contentRange = `bytes ${start}-${end}/${total}`;
				}
			}
			return {
				body: Readable.from([sliced]),
				contentLength: sliced.byteLength,
				contentRange,
				contentType: obj.contentType || upstreamContentType,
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
		if (this.isPrivateTarget(params.bucket, params.key)) {
			throw new Error('Presigned public download URLs are forbidden for private harvest/report archives.');
		}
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
		this.pruneMultipartUploads();
		this.multipartUploads.set(uploadId, {
			parts: new Map(),
			key: normalizeKey(params.key),
			bucket: normalizeBucket(params.bucket),
			contentType: params.contentType,
			updatedAtMs: Date.now(),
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
			upload = {
				parts: new Map(),
				bucket: parsed.bucket,
				key: parsed.key,
				contentType: parsed.contentType,
				updatedAtMs: Date.now(),
			};
			this.pruneMultipartUploads();
			this.multipartUploads.set(params.uploadId, upload);
		}
		upload.updatedAtMs = Date.now();
		upload.parts.set(params.partNumber, buffer);

		if (hasDatabaseQueryExecutor() || process.env.VERCEL) {
			const partKey = `${params.uploadId}/part_${String(params.partNumber).padStart(6, '0')}`;
			const partUrl = await this.uploadPayloadWithFirebaseFallback(
				buffer,
				`part_${params.partNumber}.bin`,
				'application/octet-stream',
				partKey,
			);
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
					const res = await fetch(partObj.url);
					if (!res.ok) throw new Error(`Failed to fetch multipart chunk ${p.partNumber}: ${res.status}`);
					part = new Uint8Array(await res.arrayBuffer());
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
			}),
		);
	}
}
