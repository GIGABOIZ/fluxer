// SPDX-License-Identifier: AGPL-3.0-or-later

import {existsSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';

function findPackageRoot(startDir: string): string | null {
	let current = startDir;
	while (!existsSync(join(current, 'package.json'))) {
		const parent = dirname(current);
		if (parent === current) {
			return null;
		}
		current = parent;
	}
	return current;
}

const CURRENT_DIR = dirname(fileURLToPath(import.meta.url));
let cachedPackageRoot: string | null | undefined;

function getPackageRoot(): string | null {
	if (cachedPackageRoot === undefined) {
		cachedPackageRoot = findPackageRoot(CURRENT_DIR);
	}
	return cachedPackageRoot;
}

export function resolveAssetPath(...segments: Array<string>): string {
	const bundledPath = join(CURRENT_DIR, 'assets', ...segments);
	if (existsSync(bundledPath)) {
		return bundledPath;
	}
	const packageRoot = getPackageRoot();
	if (packageRoot !== null) {
		const workspaceSubpkgPath = join(packageRoot, 'fluxer_api', 'src', 'api', ...segments);
		if (existsSync(workspaceSubpkgPath)) {
			return workspaceSubpkgPath;
		}
		return join(packageRoot, 'src', 'api', ...segments);
	}
	const cwdBundledPath = join(process.cwd(), 'api', 'dist', 'assets', ...segments);
	if (existsSync(cwdBundledPath)) {
		return cwdBundledPath;
	}
	return bundledPath;
}
