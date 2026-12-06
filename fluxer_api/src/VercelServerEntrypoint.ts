// SPDX-License-Identifier: AGPL-3.0-or-later

import './SyncEnvSetup';
import http from 'node:http';
import {getRequestListener} from '@hono/node-server';
import {attachSyncGatewayServer} from '@app/SyncGatewayServer';
import {getSyncRuntime} from '@app/SyncRuntime';

const runtime = getSyncRuntime();
const requestListener = getRequestListener(async (request, env) => {
	try {
		return await runtime.handleHttpRequest(request, env);
	} catch (error) {
		console.error('[SYNC Vercel Entrypoint Error]', error);
		const rawMsg = error instanceof Error ? error.message : 'Internal server error';
		const isFirebaseMissing = rawMsg.includes('SYNC_FIREBASE_NOT_CONFIGURED');
		const isSuspended = /store is suspended|store_suspended/i.test(rawMsg);
		return new Response(
			JSON.stringify({
				code: isFirebaseMissing
					? 'FIREBASE_NOT_CONFIGURED'
					: isSuspended
						? 'STORAGE_STORE_SUSPENDED'
						: 'INTERNAL_SERVER_ERROR',
				message: isFirebaseMissing
					? 'Firebase database is not configured. Set FIREBASE_DATABASE_URL (or FIREBASE_PROJECT_ID + FIREBASE_SERVICE_ACCOUNT_JSON) in Vercel Environment Variables.'
					: isSuspended
						? 'Vercel Blob store is suspended. Configure Firebase (FIREBASE_DATABASE_URL) instead of Vercel Storage.'
						: rawMsg,
			}),
			{status: isFirebaseMissing || isSuspended ? 503 : 500, headers: {'Content-Type': 'application/json'}},
		);
	}
});

function restoreRewrittenRequestUrl(rawUrl: string | undefined): string {
	try {
		const parsed = new URL(rawUrl || '/', 'http://localhost');
		const syncPath = parsed.searchParams.get('__sync_path');
		if (syncPath) {
			parsed.searchParams.delete('__sync_path');
			const search = parsed.searchParams.toString();
			return `${syncPath}${search ? `?${search}` : ''}`;
		}
	} catch {
		// Keep original URL on parse failure
	}
	return rawUrl || '/';
}

const server = http.createServer((req, res) => {
	req.url = restoreRewrittenRequestUrl(req.url);
	if (!req.headers['x-forwarded-for']) {
		const fallbackIp = req.headers['x-vercel-forwarded-for'] ?? req.headers['x-real-ip'];
		if (typeof fallbackIp === 'string' && fallbackIp.trim().length > 0) {
			req.headers['x-forwarded-for'] = fallbackIp;
		}
	}
	void requestListener(req, res);
});

attachSyncGatewayServer({server, runtime});

export default server;
