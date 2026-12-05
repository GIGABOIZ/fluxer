// SPDX-License-Identifier: AGPL-3.0-or-later

import {cpSync, mkdirSync, rmSync, statSync} from 'node:fs';
import {isBuiltin} from 'node:module';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';

const API_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const REPO_ROOT = resolve(API_ROOT, '..');
const VERCEL_DIST_DIR = join(REPO_ROOT, 'api', 'dist');
const OUT_FILE = join(VERCEL_DIST_DIR, 'server.mjs');
const BUNDLED_LOCALES_DIR = './locales/';
const BUNDLED_FONTS_DIR = './fonts/';
const CERTIFICATE_FONTS = join(API_ROOT, 'pkgs/email/src/operator_pass_certificate/fonts');
const LOCALE_CATALOGS = {
	errors: join(API_ROOT, '../packages/errors/src/i18n/weblate/locales'),
	email: join(API_ROOT, 'pkgs/email/src/email_i18n/weblate/locales'),
	content: join(API_ROOT, 'src/api/content_i18n/weblate/locales'),
};

const DYNAMIC_OPTIONAL_EXTERNALS = new Set([
	'sharp',
	'argon2',
	'pg-native',
	'cpu-features',
	'utf-8-validate',
	'bufferutil',
	'vitest',
]);

const UNUSED_INFRA_STUBS = {
	'@nats-io/transport-node': `
export class DrainingConnectionError extends Error {}
export class RequestError extends Error {}
export class TimeoutError extends Error {}
export const nanos = (ms) => ms * 1e6;
export const millis = (ns) => Math.floor(ns / 1e6);
export const headers = () => new Map();
export async function connect() { throw new Error('NATS is disabled in SYNC serverless runtime'); }
export default { connect, DrainingConnectionError, RequestError, TimeoutError, nanos, millis, headers };
`,
	'@nats-io/jetstream': `
export class JetStreamApiError extends Error {}
export const AckPolicy = { Explicit: 'explicit', All: 'all', None: 'none' };
export const DeliverPolicy = { All: 'all', Last: 'last', New: 'new', ByStartSequence: 'by_start_sequence', ByStartTime: 'by_start_time', LastPerSubject: 'last_per_subject' };
export const DiscardPolicy = { Old: 'old', New: 'new' };
export const ReplayPolicy = { Instant: 'instant', Original: 'original' };
export const RetentionPolicy = { Limits: 'limits', Interest: 'interest', Workqueue: 'workqueue' };
export const StorageType = { File: 'file', Memory: 'memory' };
export const JetStreamApiCodes = {};
export async function jetstream() { throw new Error('JetStream is disabled in SYNC serverless runtime'); }
export async function jetstreamManager() { throw new Error('JetStream is disabled in SYNC serverless runtime'); }
export default { JetStreamApiError, AckPolicy, DeliverPolicy, DiscardPolicy, ReplayPolicy, RetentionPolicy, StorageType, JetStreamApiCodes, jetstream, jetstreamManager };
`,
	'@elastic/elasticsearch': `
export class Client { constructor() {} }
export default { Client };
`,
	maxmind: `
const open = async () => { throw new Error('MaxMind GeoIP is disabled in SYNC serverless runtime'); };
export default { open };
export { open };
`,
	'cassandra-driver': `
export const types = {};
export class Client { constructor() {} async connect() {} async shutdown() {} }
export default { Client, types };
`,
	harfbuzzjs: `
export default {};
`,
	// Avoid temp-dir's top-level await (`await fs.realpath(os.tmpdir())`), which turns circular CJS/ESM module graphs into async __esm deadlocks when bundled into a single ESM file.
	'temp-dir': `
import { realpathSync } from 'node:fs';
import os from 'node:os';
let dir;
try { dir = realpathSync(os.tmpdir()); } catch { dir = os.tmpdir(); }
export default dir;
`,
};

function matchesExternalSet(specifier, set) {
	if (set.has(specifier)) return true;
	for (const entry of set) {
		if (specifier.startsWith(`${entry}/`)) return true;
	}
	return false;
}

const vercelPlugin = {
	name: 'sync-vercel-bundle',
	setup(pluginBuild) {
		pluginBuild.onResolve({filter: /^[^./]/}, (args) => {
			if (args.path.startsWith('node:') || isBuiltin(args.path)) {
				return {path: args.path, external: true};
			}
			if (matchesExternalSet(args.path, DYNAMIC_OPTIONAL_EXTERNALS)) {
				return {path: args.path, external: true};
			}
			if (Object.hasOwn(UNUSED_INFRA_STUBS, args.path)) {
				return {path: args.path, namespace: 'sync-infra-stub'};
			}
			for (const key of Object.keys(UNUSED_INFRA_STUBS)) {
				if (args.path.startsWith(`${key}/`)) {
					return {path: key, namespace: 'sync-infra-stub'};
				}
			}
			return undefined;
		});

		pluginBuild.onLoad({filter: /.*/, namespace: 'sync-infra-stub'}, (args) => {
			return {
				contents: UNUSED_INFRA_STUBS[args.path] ?? 'export default {};',
				loader: 'js',
			};
		});
	},
};

rmSync(VERCEL_DIST_DIR, {recursive: true, force: true});
mkdirSync(VERCEL_DIST_DIR, {recursive: true});

await build({
	entryPoints: [join(API_ROOT, 'src/VercelServerEntrypoint.ts')],
	outfile: OUT_FILE,
	bundle: true,
	platform: 'node',
	format: 'esm',
	splitting: false,
	minify: true,
	target: 'node22',
	sourcemap: false,
	logLevel: 'info',
	banner: {
		js: `import { createRequire as __syncCreateRequire } from 'node:module'; const require = __syncCreateRequire(import.meta.url);`,
	},
	define: {
		FLUXER_BUNDLED_LOCALES_DIR: JSON.stringify(BUNDLED_LOCALES_DIR),
		FLUXER_BUNDLED_FONTS_DIR: JSON.stringify(BUNDLED_FONTS_DIR),
	},
	plugins: [vercelPlugin],
});

for (const [catalog, directory] of Object.entries(LOCALE_CATALOGS)) {
	cpSync(directory, join(VERCEL_DIST_DIR, BUNDLED_LOCALES_DIR, catalog), {recursive: true});
}
cpSync(CERTIFICATE_FONTS, join(VERCEL_DIST_DIR, BUNDLED_FONTS_DIR), {recursive: true});
cpSync(join(API_ROOT, 'src/api/words'), join(VERCEL_DIST_DIR, 'assets/words'), {
	recursive: true,
	filter: (src) => !src.endsWith('.ts'),
});
cpSync(
	join(API_ROOT, 'src/api/openapi/openapi.json'),
	join(VERCEL_DIST_DIR, 'assets/openapi/openapi.json'),
);

const stats = statSync(OUT_FILE);
const sizeMb = (stats.size / (1024 * 1024)).toFixed(2);
console.log(`[build-vercel] Built ${OUT_FILE} (${sizeMb} MB)`);
