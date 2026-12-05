// SPDX-License-Identifier: AGPL-3.0-or-later

import crypto from 'node:crypto';

const VERCEL_BLOB_API_URL = 'https://vercel.com/api/blob';
const BLOB_API_VERSION = '13';

export class BlobPreconditionFailedError extends Error {
	constructor(message = 'Precondition failed: ETag mismatch.') {
		super(message);
		this.name = 'BlobPreconditionFailedError';
	}
}

export class VercelBlobError extends Error {
	readonly status: number;
	readonly code: string;

	constructor(message: string, status: number, code = 'unknown_error') {
		super(message);
		this.name = 'VercelBlobError';
		this.status = status;
		this.code = code;
	}
}

export interface VercelBlobPutResult {
	url: string;
	downloadUrl: string;
	pathname: string;
	contentType: string;
	contentDisposition: string;
	etag: string;
}

export interface VercelBlobGetResult {
	statusCode: 200 | 304;
	buffer: Buffer | null;
	contentType: string | null;
	etag: string;
	size: number | null;
}

export interface VercelBlobListItem {
	url: string;
	downloadUrl: string;
	pathname: string;
	size: number;
	uploadedAt: string;
	etag: string;
}

export interface VercelBlobHeadResult {
	url: string;
	downloadUrl: string;
	pathname: string;
	size: number;
	contentType: string;
	contentDisposition: string;
	cacheControl: string;
	uploadedAt: string;
	etag: string;
}

function getBlobToken(explicitToken?: string): string | null {
	const raw = explicitToken?.trim() || process.env.BLOB_READ_WRITE_TOKEN?.trim();
	return raw && raw.length > 0 ? raw : null;
}

export function isVercelBlobConfigured(): boolean {
	return getBlobToken() !== null;
}

export function parseStoreIdFromToken(token: string): string {
	const parts = token.split('_');
	const raw = parts[3] ?? '';
	return raw.startsWith('store_') ? raw.slice('store_'.length) : raw;
}

export function buildPrivateBlobUrl(storeId: string, pathname: string): string {
	const normalizedPath = pathname.replace(/^\/+/, '');
	return `https://${storeId}.private.blob.vercel-storage.com/${normalizedPath}`;
}

function getApiBaseUrl(): string {
	return (process.env.VERCEL_BLOB_API_URL || VERCEL_BLOB_API_URL).replace(/\/+$/, '');
}

export function waitUntilVercel(promise: Promise<unknown>): void {
	try {
		const ctxSymbol = Symbol.for('@vercel/request-context');
		const ctxContainer = (globalThis as Record<symbol, unknown>)[ctxSymbol] as
			| { get?: () => { waitUntil?: (p: Promise<unknown>) => void } | undefined }
			| undefined;
		const reqCtx = ctxContainer?.get?.();
		if (reqCtx && typeof reqCtx.waitUntil === 'function') {
			reqCtx.waitUntil(promise.catch(() => {}));
		}
	} catch {
		// Outside Vercel runtime; caller can still await explicitly when required.
	}
}

async function parseErrorCode(res: Response): Promise<{ code: string; message: string }> {
	try {
		const json = (await res.json()) as { error?: { code?: string; message?: string } };
		return {
			code: json.error?.code || 'unknown_error',
			message: json.error?.message || `${res.status} ${res.statusText}`,
		};
	} catch {
		return {
			code: res.status === 412 ? 'precondition_failed' : 'unknown_error',
			message: `${res.status} ${res.statusText}`,
		};
	}
}

export async function putBlob(
	pathname: string,
	body: string | Uint8Array | Buffer,
	options?: {
		access?: 'private' | 'public';
		allowOverwrite?: boolean;
		addRandomSuffix?: boolean;
		contentType?: string;
		ifMatch?: string;
		token?: string;
	},
): Promise<VercelBlobPutResult> {
	const token = getBlobToken(options?.token);
	if (!token) {
		throw new Error('BLOB_READ_WRITE_TOKEN is not configured');
	}
	const storeId = parseStoreIdFromToken(token);
	const payload = typeof body === 'string' ? Buffer.from(body, 'utf8') : Buffer.from(body);
	const cleanPath = pathname.replace(/^\/+/, '');
	const params = new URLSearchParams({ pathname: cleanPath });
	const headers: Record<string, string> = {
		authorization: `Bearer ${token}`,
		'x-api-version': BLOB_API_VERSION,
		'x-vercel-blob-store-id': storeId,
		'x-api-blob-request-id': `${storeId}:${Date.now()}:${crypto.randomBytes(4).toString('hex')}`,
		'x-api-blob-request-attempt': '0',
		'x-vercel-blob-access': options?.access ?? 'private',
		'x-add-random-suffix': options?.addRandomSuffix ? '1' : '0',
		'x-allow-overwrite': options?.allowOverwrite ? '1' : '0',
		'x-content-length': String(payload.byteLength),
	};
	if (options?.contentType) {
		headers['x-content-type'] = options.contentType;
	}
	if (options?.ifMatch) {
		headers['x-if-match'] = options.ifMatch;
	}

	const res = await fetch(`${getApiBaseUrl()}/?${params.toString()}`, {
		method: 'PUT',
		headers,
		body: payload,
	});
	if (!res.ok) {
		const errInfo = await parseErrorCode(res);
		if (res.status === 412 || errInfo.code === 'precondition_failed') {
			throw new BlobPreconditionFailedError(errInfo.message);
		}
		throw new VercelBlobError(errInfo.message, res.status, errInfo.code);
	}
	return (await res.json()) as VercelBlobPutResult;
}

export async function getBlobBuffer(
	pathname: string,
	options?: {
		ifNoneMatch?: string;
		useCache?: boolean;
		token?: string;
		signal?: AbortSignal;
	},
): Promise<VercelBlobGetResult | null> {
	const token = getBlobToken(options?.token);
	if (!token) {
		return null;
	}
	const storeId = parseStoreIdFromToken(token);
	const cleanPath = pathname.replace(/^\/+/, '');
	const url = new URL(buildPrivateBlobUrl(storeId, cleanPath));
	if (options?.useCache === false) {
		url.searchParams.set('cache', '0');
	}
	const headers: Record<string, string> = {
		authorization: `Bearer ${token}`,
		'accept-encoding': 'identity',
		...(options?.useCache === false ? { 'cache-control': 'no-cache, no-store' } : {}),
	};
	if (options?.ifNoneMatch) {
		headers['if-none-match'] = options.ifNoneMatch;
	}

	const res = await fetch(url.toString(), {
		method: 'GET',
		headers,
		signal: options?.signal,
	});

	if (res.status === 404) {
		return null;
	}
	if (res.status === 304) {
		return {
			statusCode: 304,
			buffer: null,
			contentType: null,
			etag: res.headers.get('etag') || options?.ifNoneMatch || '',
			size: null,
		};
	}
	if (!res.ok) {
		const errInfo = await parseErrorCode(res);
		throw new VercelBlobError(errInfo.message, res.status, errInfo.code);
	}
	const arr = await res.arrayBuffer();
	const buffer = Buffer.from(arr);
	const sizeHeader = res.headers.get('content-length');
	return {
		statusCode: 200,
		buffer,
		contentType: res.headers.get('content-type') || 'application/octet-stream',
		etag: res.headers.get('etag') || '',
		size: sizeHeader ? parseInt(sizeHeader, 10) : buffer.byteLength,
	};
}

export async function headBlob(
	pathname: string,
	options?: {
		token?: string;
		signal?: AbortSignal;
	},
): Promise<VercelBlobHeadResult | null> {
	const token = getBlobToken(options?.token);
	if (!token) {
		return null;
	}
	const storeId = parseStoreIdFromToken(token);
	const cleanPath = pathname.replace(/^\/+/, '');
	const targetUrl = buildPrivateBlobUrl(storeId, cleanPath);
	const params = new URLSearchParams({ url: targetUrl });

	const res = await fetch(`${getApiBaseUrl()}/?${params.toString()}`, {
		method: 'GET',
		headers: {
			authorization: `Bearer ${token}`,
			'x-api-version': BLOB_API_VERSION,
			'x-vercel-blob-store-id': storeId,
		},
		signal: options?.signal,
	});

	if (res.status === 404) {
		return null;
	}
	if (!res.ok) {
		const errInfo = await parseErrorCode(res);
		if (errInfo.code === 'not_found') {
			return null;
		}
		throw new VercelBlobError(errInfo.message, res.status, errInfo.code);
	}
	return (await res.json()) as VercelBlobHeadResult;
}

export async function delBlobUrls(urls: Array<string>, options?: { token?: string }): Promise<void> {
	const token = getBlobToken(options?.token);
	if (!token || urls.length === 0) {
		return;
	}
	const storeId = parseStoreIdFromToken(token);
	const res = await fetch(`${getApiBaseUrl()}/delete`, {
		method: 'POST',
		headers: {
			authorization: `Bearer ${token}`,
			'content-type': 'application/json',
			'x-api-version': BLOB_API_VERSION,
			'x-vercel-blob-store-id': storeId,
		},
		body: JSON.stringify({ urls }),
	});
	if (!res.ok) {
		const errInfo = await parseErrorCode(res);
		throw new VercelBlobError(errInfo.message, res.status, errInfo.code);
	}
}

export async function delBlobPath(pathname: string, options?: { token?: string }): Promise<void> {
	const token = getBlobToken(options?.token);
	if (!token) {
		return;
	}
	const storeId = parseStoreIdFromToken(token);
	await delBlobUrls([buildPrivateBlobUrl(storeId, pathname)], options);
}

export async function listBlobs(options?: {
	prefix?: string;
	limit?: number;
	cursor?: string;
	token?: string;
}): Promise<{ blobs: Array<VercelBlobListItem>; cursor?: string; hasMore: boolean }> {
	const token = getBlobToken(options?.token);
	if (!token) {
		return { blobs: [], hasMore: false };
	}
	const storeId = parseStoreIdFromToken(token);
	const params = new URLSearchParams();
	if (options?.prefix) params.set('prefix', options.prefix);
	if (options?.limit) params.set('limit', String(options.limit));
	if (options?.cursor) params.set('cursor', options.cursor);

	const res = await fetch(`${getApiBaseUrl()}/?${params.toString()}`, {
		method: 'GET',
		headers: {
			authorization: `Bearer ${token}`,
			'x-api-version': BLOB_API_VERSION,
			'x-vercel-blob-store-id': storeId,
		},
	});
	if (!res.ok) {
		const errInfo = await parseErrorCode(res);
		throw new VercelBlobError(errInfo.message, res.status, errInfo.code);
	}
	return (await res.json()) as { blobs: Array<VercelBlobListItem>; cursor?: string; hasMore: boolean };
}
