// SPDX-License-Identifier: AGPL-3.0-or-later

import {promises as fs} from 'node:fs';
import * as path from 'node:path';
import type {PrecacheEntry} from '@app/features/platform/service_worker/WorkerAppShell';
import {DIST_DIR, SRC_DIR} from '@app_scripts/build/Config';
import * as esbuild from 'esbuild';

const PRECACHE_ROOT_FILES = ['manifest.json', 'browserconfig.xml', 'robots.txt', 'version.json'];
const INDEX_ASSET_PATTERN = /(?:href|src)="(\/(?:assets\/[^"?#]+|manifest\.json|version\.json))"/gu;

async function fileRevision(filePath: string): Promise<string> {
	const stat = await fs.stat(filePath);
	return `${stat.size}:${Math.trunc(stat.mtimeMs)}`;
}

async function collectPrecacheManifest(): Promise<Array<PrecacheEntry>> {
	const entries = new Map<string, string>();
	for (const file of PRECACHE_ROOT_FILES) {
		const filePath = path.join(DIST_DIR, file);
		try {
			entries.set(`/${file}`, await fileRevision(filePath));
		} catch {}
	}
	try {
		const indexPath = path.join(DIST_DIR, 'index.html');
		const indexRev = await fileRevision(indexPath);
		entries.set('/', indexRev);
		const html = await fs.readFile(indexPath, 'utf-8');
		for (const match of html.matchAll(INDEX_ASSET_PATTERN)) {
			const urlPath = match[1];
			if (!urlPath || urlPath.endsWith('.map')) continue;
			const localPath = path.join(DIST_DIR, urlPath.replace(/^\/+/, ''));
			try {
				const stat = await fs.stat(localPath);
				// Avoid precaching oversized optional blobs/wasms (> 4 MB) during SW install.
				if (stat.size <= 4 * 1024 * 1024) {
					entries.set(urlPath, `${stat.size}:${Math.trunc(stat.mtimeMs)}`);
				}
			} catch {}
		}
	} catch {}
	return Array.from(entries, ([url, revision]) => ({url, revision}));
}

export async function buildServiceWorker(production: boolean): Promise<void> {
	const precacheManifest = await collectPrecacheManifest();
	await esbuild.build({
		entryPoints: [path.join(SRC_DIR, 'features', 'platform', 'service_worker', 'Worker.ts')],
		bundle: true,
		format: 'iife',
		outfile: path.join(DIST_DIR, 'sw.js'),
		minify: production,
		sourcemap: true,
		target: 'esnext',
		define: {
			__WB_MANIFEST: '[]',
			__FLUXER_PRECACHE_MANIFEST__: JSON.stringify(precacheManifest),
			__FLUXER_SW_VERSION__: JSON.stringify(String(Date.now())),
		},
	});
}
