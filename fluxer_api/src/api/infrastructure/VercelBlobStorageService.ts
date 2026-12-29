// SPDX-License-Identifier: AGPL-3.0-or-later

import crypto, { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { Config } from '@app/api/Config';
import {
	type IStorageService,
	StorageObjectListingOverflowError,
	StorageObjectRangeNotSatisfiableError,
} from '@app/api/infrastructure/IStorageService';
import {
	delBlobPath,
	getBlobBuffer,
	listBlobs,
	putBlob,
} from '@app/api/infrastructure/VercelBlobClient';
import { compareText } from '@app/api/utils/StringComparison';
import { S3ServiceException } from '@aws-sdk/client-s3';

const MEDIA_BLOB_PREFIX = '_sync_media/';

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

function blobPathFor(bucket: string, key: string): string {
	const cleanBucket = bucket.replace(/^\/+|\/+$/g, '');
	const cleanKey = key.replace(/^\/+/, '');
	return `${MEDIA_BLOB_PREFIX}${cleanBucket}/${cleanKey}`;
}

export function inferMimeType(filePath: string): string {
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

export function inferMimeTypeFromBuffer(bytes: Uint8Array, filePath = ''): string {
	if (bytes.byteLength >= 4) {
		// PNG: 89 50 4E 47
		if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
			return 'image/png';
		}
		// JPEG: FF D8 FF
		if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
			return 'image/jpeg';
		}
		// GIF8
		if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38) {
			return 'image/gif';
		}
		// RIFF....WEBP
		if (
			bytes.byteLength >= 12 &&
			bytes[0] === 0x52 &&
			bytes[1] === 0x49 &&
			bytes[2] === 0x46 &&
			bytes[3] === 0x46 &&
			bytes[8] === 0x57 &&
			bytes[9] === 0x45 &&
			bytes[10] === 0x42 &&
			bytes[11] === 0x50
		) {
			return 'image/webp';
		}
	}
	return filePath ? inferMimeType(filePath) : 'application/octet-stream';
}

export function expandMediaPathCandidates(rawPath: string): Array<string> {
	const clean = rawPath.replace(/^\/+/, '');
	if (!clean) return [];
	const candidates = new Set<string>([clean]);
	const strippedExt = clean.replace(/\.(?:webp|png|jpe?g|gif|avif|svg)$/i, '');
	candidates.add(strippedExt);

	// Animated hashed media (e.g. banners/<id>/a_<hash>.webp) may be stored with or without `a_`
	// and with or without an image extension (.gif/.webp/.png/.jpg).
	const bases = new Set<string>([clean, strippedExt]);
	for (const base of [clean, strippedExt]) {
		const lastSlash = base.lastIndexOf('/');
		const dir = lastSlash >= 0 ? base.slice(0, lastSlash + 1) : '';
		const leaf = lastSlash >= 0 ? base.slice(lastSlash + 1) : base;
		if (leaf.startsWith('a_')) {
			const unprefixed = `${dir}${leaf.slice(2)}`;
			candidates.add(unprefixed);
			bases.add(unprefixed);
		} else if (/^(?:avatars|banners|icons|splashes|embed-splashes|role-icons|guilds\/)\b/i.test(dir)) {
			const prefixed = `${dir}a_${leaf}`;
			candidates.add(prefixed);
			bases.add(prefixed);
		}
	}

	if (/^(?:avatars|banners|icons|splashes|embed-splashes|role-icons|guilds\/)/i.test(clean)) {
		for (const base of bases) {
			const stem = base.replace(/\.(?:webp|png|jpe?g|gif|avif|svg)$/i, '');
			candidates.add(stem);
			candidates.add(`${stem}.gif`);
			candidates.add(`${stem}.webp`);
			candidates.add(`${stem}.png`);
			candidates.add(`${stem}.jpg`);
		}
	}
	return [...candidates];
}

function parseByteRange(rangeHeader: string, totalSize: number): { start: number; end: number } | null {
	const match = /^bytes=(\d*)-(\d*)$/i.exec(rangeHeader.trim());
	if (!match) return null;
	const [, rawStart, rawEnd] = match;
	if (!rawStart && !rawEnd) return null;
	let start = 0;
	let end = totalSize - 1;
	if (rawStart) {
		start = parseInt(rawStart, 10);
		if (rawEnd) end = Math.min(totalSize - 1, parseInt(rawEnd, 10));
	} else {
		const suffix = parseInt(rawEnd, 10);
		start = Math.max(0, totalSize - suffix);
	}
	if (Number.isNaN(start) || Number.isNaN(end) || start > end || start >= totalSize) {
		return null;
	}
	return { start, end };
}

/**
 * Durable IStorageService backed by private Vercel Blob for serverless & multi-instance media persistence.
 */
export class VercelBlobStorageService implements IStorageService {
	private readonly ramCache = new Map<string, { buffer: Buffer; contentType: string; etag: string }>();
	private readonly multipartUploads = new Map<
		string,
		{ parts: Map<number, Uint8Array>; key: string; bucket: string; contentType?: string }
	>();

	getInMemoryBuffer(keyOrPath: string): { buffer: Buffer; contentType: string } | null {
		const clean = keyOrPath.replace(/^\/+/, '');
		for (const [k, v] of this.ramCache.entries()) {
			if (k === clean || clean.endsWith(k) || k.endsWith(`/${clean}`) || k.endsWith(clean)) {
				return { buffer: v.buffer, contentType: v.contentType };
			}
		}
		return null;
	}

	setInMemoryBuffer(key: string, buffer: Buffer, contentType: string, etag = computeEtag(buffer)): void {
		if (this.ramCache.size > 60) {
			const first = this.ramCache.keys().next().value;
			if (first) this.ramCache.delete(first);
		}
		this.ramCache.set(key.replace(/^\/+/, ''), { buffer, contentType, etag });
	}

	async resolveMediaBuffer(rawPath: string): Promise<{ buffer: Buffer; contentType: string; etag?: string } | null> {
		const pathCandidates = expandMediaPathCandidates(rawPath);
		for (const candidate of pathCandidates) {
			const cached = this.getInMemoryBuffer(candidate);
			if (cached) {
				const contentType =
					cached.contentType !== 'application/octet-stream'
						? cached.contentType
						: inferMimeTypeFromBuffer(cached.buffer, rawPath);
				return { buffer: cached.buffer, contentType };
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

		const isPrivate = (bucket: string, key: string): boolean => {
			const b = bucket.trim().toLowerCase().replace(/^\/+|\/+$/g, '');
			const k = key.replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase();
			const harvests = Config.s3.buckets.harvests?.trim().toLowerCase();
			const reports = Config.s3.buckets.reports?.trim().toLowerCase();
			return (
				b === 'fluxer-harvests' ||
				b === 'fluxer-reports' ||
				b === 'harvests' ||
				b === 'reports' ||
				Boolean(harvests && b === harvests) ||
				Boolean(reports && b === reports) ||
				k.startsWith('exports/') ||
				k.startsWith('archives/') ||
				k.includes('/exports/') ||
				k.includes('/archives/')
			);
		};

		const blobPathSet = new Set<string>();
		for (const candidate of pathCandidates) {
			if (isPrivate('', candidate)) continue;
			blobPathSet.add(`${MEDIA_BLOB_PREFIX}${candidate}`);
			for (const bucket of bucketCandidates) {
				if (!isPrivate(bucket, candidate)) {
					blobPathSet.add(blobPathFor(bucket, candidate));
				}
			}
			const slashIdx = candidate.indexOf('/');
			if (slashIdx > 0) {
				const b = candidate.slice(0, slashIdx);
				const k = candidate.slice(slashIdx + 1);
				if (!isPrivate(b, k)) {
					blobPathSet.add(blobPathFor(b, k));
				}
			}
		}

		const results = await Promise.all(
			[...blobPathSet].map(async (blobPathname) => {
				const res = await getBlobBuffer(blobPathname, { useCache: true }).catch(() => null);
				return res?.statusCode === 200 && res.buffer ? { blobPathname, res } : null;
			}),
		);
		const hit = results.find((entry) => entry !== null);
		if (hit) {
			const inferred = inferMimeTypeFromBuffer(hit.res.buffer!, rawPath);
			const contentType =
				inferred !== 'application/octet-stream' ? inferred : (hit.res.contentType || 'application/octet-stream');
			const cacheKey = hit.blobPathname.slice(MEDIA_BLOB_PREFIX.length);
			this.setInMemoryBuffer(cacheKey, hit.res.buffer!, contentType, hit.res.etag);
			return { buffer: hit.res.buffer!, contentType, etag: hit.res.etag };
		}

		const listed = await listBlobs({ prefix: MEDIA_BLOB_PREFIX, limit: 200 }).catch(() => ({ blobs: [] }));
		const matched = listed.blobs.find((item) => {
			const rel = item.pathname.slice(MEDIA_BLOB_PREFIX.length);
			const slashIdx = rel.indexOf('/');
			const b = slashIdx > 0 ? rel.slice(0, slashIdx) : '';
			const k = slashIdx > 0 ? rel.slice(slashIdx + 1) : rel;
			if (isPrivate(b, k)) return false;
			return pathCandidates.some(
				(candidate) => item.pathname.endsWith(`/${candidate}`) || item.pathname === `${MEDIA_BLOB_PREFIX}${candidate}`,
			);
		});
		if (matched) {
			const res = await getBlobBuffer(matched.pathname, { useCache: true }).catch(() => null);
			if (res?.statusCode === 200 && res.buffer) {
				const inferred = inferMimeTypeFromBuffer(res.buffer, rawPath);
				const contentType =
					inferred !== 'application/octet-stream' ? inferred : (res.contentType || 'application/octet-stream');
				this.setInMemoryBuffer(matched.pathname.slice(MEDIA_BLOB_PREFIX.length), res.buffer, contentType, res.etag);
				return { buffer: res.buffer, contentType, etag: res.etag };
			}
		}
		return null;
	}

	async uploadObject(params: {
		bucket: string;
		key: string;
		body: Uint8Array | Readable;
		contentType?: string;
		expiresAt?: Date;
	}): Promise<void> {
		const data = params.body instanceof Uint8Array ? params.body : await streamToBuffer(params.body);
		const buffer = Buffer.isBuffer(data) ? data : Buffer.from(data);
		const inferred = inferMimeTypeFromBuffer(buffer, params.key);
		const contentType =
			!params.contentType || params.contentType === 'application/octet-stream'
				? inferred !== 'application/octet-stream'
					? inferred
					: (params.contentType || 'application/octet-stream')
				: params.contentType;
		const pathname = blobPathFor(params.bucket, params.key);
		const result = await putBlob(pathname, buffer, {
			access: 'private',
			allowOverwrite: true,
			addRandomSuffix: false,
			contentType,
		});
		this.setInMemoryBuffer(`${params.bucket}/${params.key}`, buffer, contentType, result.etag || computeEtag(buffer));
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
		this.ramCache.delete(`${bucket.replace(/^\/+|\/+$/g, '')}/${key.replace(/^\/+/, '')}`);
		await delBlobPath(blobPathFor(bucket, key)).catch(() => {});
	}

	async getObjectMetadata(
		bucket: string,
		key: string,
	): Promise<{ contentLength: number; contentType: string; etag?: string; lastModified?: Date } | null> {
		const cacheKey = `${bucket.replace(/^\/+|\/+$/g, '')}/${key.replace(/^\/+/, '')}`;
		const cached = this.ramCache.get(cacheKey);
		if (cached) {
			return {
				contentLength: cached.buffer.byteLength,
				contentType: cached.contentType,
				etag: cached.etag,
				lastModified: new Date(),
			};
		}
		const res = await getBlobBuffer(blobPathFor(bucket, key), { useCache: false }).catch(() => null);
		if (!res || res.statusCode !== 200 || !res.buffer) return null;
		const inferred = inferMimeType(key);
		const contentType = inferred !== 'application/octet-stream' ? inferred : (res.contentType || 'application/octet-stream');
		this.setInMemoryBuffer(cacheKey, res.buffer, contentType, res.etag);
		return {
			contentLength: res.buffer.byteLength,
			contentType,
			etag: res.etag,
			lastModified: new Date(),
		};
	}

	async computeObjectSha256(bucket: string, key: string): Promise<string> {
		const bytes = await this.readObject(bucket, key);
		return computeSha256(bytes);
	}

	async readObject(bucket: string, key: string, maxBytes?: number): Promise<Uint8Array> {
		const cacheKey = `${bucket.replace(/^\/+|\/+$/g, '')}/${key.replace(/^\/+/, '')}`;
		const cached = this.ramCache.get(cacheKey);
		if (cached) {
			const buf = maxBytes !== undefined && cached.buffer.length > maxBytes
				? cached.buffer.subarray(0, maxBytes)
				: cached.buffer;
			return new Uint8Array(buf);
		}
		const res = await getBlobBuffer(blobPathFor(bucket, key), { useCache: false });
		if (!res || res.statusCode !== 200 || !res.buffer) {
			throw noSuchKeyError(key);
		}
		const inferred = inferMimeType(key);
		const contentType = inferred !== 'application/octet-stream' ? inferred : (res.contentType || 'application/octet-stream');
		this.setInMemoryBuffer(cacheKey, res.buffer, contentType, res.etag);
		const buf = maxBytes !== undefined && res.buffer.length > maxBytes ? res.buffer.subarray(0, maxBytes) : res.buffer;
		return new Uint8Array(buf);
	}

	async streamObject(params: { bucket: string; key: string; range?: string }): Promise<{
		body: Readable;
		contentLength: number;
		contentRange?: string | null;
		contentType?: string | null;
		etag?: string | null;
		lastModified?: Date | null;
	} | null> {
		let bytes: Uint8Array;
		try {
			bytes = await this.readObject(params.bucket, params.key);
		} catch {
			return null;
		}
		const fullBuffer = Buffer.from(bytes);
		const contentType = inferMimeType(params.key);
		const etag = computeEtag(fullBuffer);
		if (params.range) {
			const parsed = parseByteRange(params.range, fullBuffer.byteLength);
			if (!parsed) {
				throw new StorageObjectRangeNotSatisfiableError(params.bucket, params.key, params.range);
			}
			const slice = fullBuffer.subarray(parsed.start, parsed.end + 1);
			return {
				body: Readable.from(slice),
				contentLength: slice.byteLength,
				contentRange: `bytes ${parsed.start}-${parsed.end}/${fullBuffer.byteLength}`,
				contentType,
				etag,
				lastModified: new Date(),
			};
		}
		return {
			body: Readable.from(fullBuffer),
			contentLength: fullBuffer.byteLength,
			contentType,
			etag,
			lastModified: new Date(),
		};
	}

	async writeObjectToDisk(bucket: string, key: string, filePath: string): Promise<void> {
		const bytes = await this.readObject(bucket, key);
		const dir = path.dirname(filePath);
		await fs.promises.mkdir(dir, { recursive: true });
		await fs.promises.writeFile(filePath, Buffer.from(bytes));
	}

	async copyObject(params: {
		sourceBucket: string;
		sourceKey: string;
		destinationBucket: string;
		destinationKey: string;
		newContentType?: string;
	}): Promise<void> {
		const bytes = await this.readObject(params.sourceBucket, params.sourceKey);
		await this.uploadObject({
			bucket: params.destinationBucket,
			key: params.destinationKey,
			body: bytes,
			contentType: params.newContentType || inferMimeType(params.destinationKey),
		});
	}

	async getPresignedDownloadURL(params: { bucket: string; key: string }): Promise<string> {
		const b = params.bucket.trim().toLowerCase().replace(/^\/+|\/+$/g, '');
		const k = params.key.replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase();
		const harvests = Config.s3.buckets.harvests?.trim().toLowerCase();
		const reports = Config.s3.buckets.reports?.trim().toLowerCase();
		if (
			b === 'fluxer-harvests' ||
			b === 'fluxer-reports' ||
			b === 'harvests' ||
			b === 'reports' ||
			(harvests && b === harvests) ||
			(reports && b === reports) ||
			k.startsWith('exports/') ||
			k.startsWith('archives/')
		) {
			throw new Error('Unauthenticated /media download URLs are forbidden for private harvest/report archives.');
		}
		const base = Config.endpoints.media.replace(/\/+$/, '');
		return `${base}/${params.key.replace(/^\/+/, '')}`;
	}

	async getPresignedUploadURL(params: { bucket: string; key: string }): Promise<string> {
		const relayBase = Config.mediaProxy.uploadRelay.endpoint.replace(/\/+$/, '');
		return `${relayBase}/${params.bucket}/${params.key}`;
	}

	async getPresignedUploadPartURL(params: {
		bucket: string;
		key: string;
		uploadId: string;
		partNumber: number;
	}): Promise<string> {
		const relayBase = Config.mediaProxy.uploadRelay.endpoint.replace(/\/+$/, '');
		return `${relayBase}/${params.bucket}/${params.key}?uploadId=${params.uploadId}&partNumber=${params.partNumber}`;
	}

	async uploadAvatar(params: { prefix: string; key: string; body: Uint8Array }): Promise<void> {
		const contentType = inferMimeTypeFromBuffer(params.body, params.key);
		await this.uploadObject({
			bucket: Config.s3.buckets.cdn,
			key: `${params.prefix}/${params.key}`,
			body: params.body,
			contentType: contentType !== 'application/octet-stream' ? contentType : 'image/png',
		});
	}

	async deleteAvatar(params: { prefix: string; key: string }): Promise<void> {
		const key = `${params.prefix}/${params.key}`;
		await Promise.all([
			this.deleteObject(Config.s3.buckets.cdn, key),
			Config.s3.buckets.cdn !== 'avatars' ? this.deleteObject('avatars', key) : Promise.resolve(),
		]);
	}

	async listObjects(params: { bucket: string; prefix: string; maxObjects?: number }): Promise<
		ReadonlyArray<{ key: string; lastModified?: Date }>
	> {
		const max = params.maxObjects ?? 1000;
		const bucketPrefix = blobPathFor(params.bucket, '');
		const searchPrefix = blobPathFor(params.bucket, params.prefix);
		const listed = await listBlobs({ prefix: searchPrefix, limit: max + 1 });
		if (listed.blobs.length > max) {
			throw new StorageObjectListingOverflowError(params.bucket, params.prefix, max);
		}
		return listed.blobs
			.map((item) => ({
				key: item.pathname.startsWith(bucketPrefix) ? item.pathname.slice(bucketPrefix.length) : item.pathname,
				lastModified: new Date(item.uploadedAt),
			}))
			.sort((a, b) => compareText(a.key, b.key));
	}

	async createMultipartUpload(params: { bucket: string; key: string; contentType?: string }): Promise<{ uploadId: string }> {
		const uploadId = crypto.randomUUID();
		this.multipartUploads.set(uploadId, {
			parts: new Map(),
			key: params.key,
			bucket: params.bucket,
			contentType: params.contentType,
		});
		return { uploadId };
	}

	async listParts(params: { bucket: string; key: string; uploadId: string }): Promise<
		Array<{ partNumber: number; etag: string; size?: number }>
	> {
		const upload = this.multipartUploads.get(params.uploadId);
		if (!upload) return [];
		return Array.from(upload.parts.entries())
			.map(([partNumber, data]) => ({ partNumber, etag: computeEtag(data), size: data.byteLength }))
			.sort((a, b) => a.partNumber - b.partNumber);
	}

	async uploadPart(params: {
		bucket: string;
		key: string;
		uploadId: string;
		partNumber: number;
		body: Uint8Array | Readable;
	}): Promise<string> {
		const upload = this.multipartUploads.get(params.uploadId);
		if (!upload) throw new Error(`Invalid uploadId: ${params.uploadId}`);
		const data = params.body instanceof Uint8Array ? params.body : await streamToBuffer(params.body);
		upload.parts.set(params.partNumber, data);
		return computeEtag(data);
	}

	async completeMultipartUpload(params: {
		bucket: string;
		key: string;
		uploadId: string;
		parts: Array<{ partNumber: number; etag: string }>;
	}): Promise<void> {
		const upload = this.multipartUploads.get(params.uploadId);
		if (!upload) throw new Error(`Invalid uploadId: ${params.uploadId}`);
		const sorted = [...params.parts].sort((a, b) => a.partNumber - b.partNumber);
		const buffers = sorted.map((p) => upload.parts.get(p.partNumber)).filter((b): b is Uint8Array => b !== undefined);
		const combined = Buffer.concat(buffers.map((b) => Buffer.from(b)));
		await this.uploadObject({
			bucket: upload.bucket,
			key: upload.key,
			body: combined,
			contentType: upload.contentType,
		});
		this.multipartUploads.delete(params.uploadId);
	}

	async abortMultipartUpload(params: { bucket: string; key: string; uploadId: string }): Promise<void> {
		this.multipartUploads.delete(params.uploadId);
	}
}
