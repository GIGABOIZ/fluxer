// SPDX-License-Identifier: AGPL-3.0-or-later

import type sharp from 'sharp';

type SharpFn = typeof sharp;

let sharpLoadAttempted = false;
let sharpModule: SharpFn | null = null;

/**
 * Lazily loads `sharp` so serverless environments without native binaries
 * fall back cleanly without failing module initialization.
 */
export async function loadSharp(): Promise<SharpFn | null> {
	if (sharpLoadAttempted) {
		return sharpModule;
	}
	sharpLoadAttempted = true;
	try {
		const imported = await import('sharp');
		sharpModule = (imported.default ?? imported) as unknown as SharpFn;
	} catch {
		sharpModule = null;
	}
	return sharpModule;
}
