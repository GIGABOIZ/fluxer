// SPDX-License-Identifier: AGPL-3.0-or-later

import {isAppNavigationPath} from '@app/features/platform/service_worker/WorkerNavigation';

export type WorkerFetchRoute = 'ignore' | 'metadata' | 'navigation' | 'immutable' | 'media';

const IMMUTABLE_CDN_HOSTS = new Set([
	'fonts.gstatic.com',
	'fonts.googleapis.com',
	'cdn.jsdelivr.net',
	'em-content.zobj.net',
]);

const STATIC_MEDIA_EXT_RE = /\.(?:woff2?|ttf|otf|png|jpe?g|gif|webp|avif|svg|ico|wasm)$/i;

function isNavigationRequest(request: Request): boolean {
	if (request.mode === 'navigate') return true;
	const accept = request.headers.get('accept') ?? '';
	return request.destination === 'document' || accept.includes('text/html');
}

export function getWorkerFetchRoute(request: Request, workerOrigin: string): WorkerFetchRoute {
	if (request.method !== 'GET') {
		return 'ignore';
	}
	let url: URL;
	try {
		url = new URL(request.url);
	} catch {
		return 'ignore';
	}
	if (url.origin !== workerOrigin) {
		if (url.protocol === 'https:' && IMMUTABLE_CDN_HOSTS.has(url.hostname)) {
			return 'immutable';
		}
		return 'ignore';
	}
	const path = url.pathname;
	// Never intercept API, media, gateway, OAuth proxy, or upload/relay routes
	if (
		path.startsWith('/api/') ||
		path.startsWith('/v1/') ||
		path.startsWith('/media/') ||
		path.startsWith('/gateway') ||
		path.startsWith('/__/auth/') ||
		path.startsWith('/__/firebase/') ||
		path.startsWith('/upload-relay/') ||
		path.startsWith('/_health') ||
		path.startsWith('/_metrics')
	) {
		return 'ignore';
	}
	if (isNavigationRequest(request)) {
		return isAppNavigationPath(path) ? 'navigation' : 'ignore';
	}
	if (path === '/manifest.json' || path === '/version.json') {
		return 'metadata';
	}
	// Hashed build bundles & immutable static assets
	if (path.startsWith('/assets/') || path.startsWith('/static/')) {
		return 'immutable';
	}
	// Local web assets, fonts, icons, and emoji graphics
	if (path.startsWith('/web/') || STATIC_MEDIA_EXT_RE.test(path)) {
		return 'media';
	}
	return 'ignore';
}
