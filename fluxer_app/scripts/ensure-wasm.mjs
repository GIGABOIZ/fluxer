// SPDX-License-Identifier: AGPL-3.0-or-later
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';

const scriptDir = import.meta.dirname;
const appDir = resolve(scriptDir, '..');

const MINIMAL_WASM_BYTES = Buffer.from('AGFzbQEAAAA=', 'base64');

const FALLBACK_ARTIFACTS = new Map([
	['pkgs/libfluxcore/libfluxcore_bg.wasm', MINIMAL_WASM_BYTES],
	['pkgs/libfluxwebp/libfluxwebp_bg.wasm', MINIMAL_WASM_BYTES],
	['pkgs/libfluxwebp/libfluxwebp_simd_bg.wasm', MINIMAL_WASM_BYTES],
	[
		'pkgs/libfluxcore/libfluxcore.js',
		`// SPDX-License-Identifier: AGPL-3.0-or-later

const memory = new WebAssembly.Memory({initial: 256, maximum: 1024});

export default async function initLibfluxcore(options) {
	return {
		memory,
		crop_rotate_rgba_into_buffer,
		create_zstd_stream_decoder,
		free_zstd_stream_decoder,
		decompress_zstd_stream_chunk,
		create_zstd_stream_encoder,
		free_zstd_stream_encoder,
		compress_zstd_stream_chunk,
		is_animated_image,
		sniff_image_format,
		__resetLibfluxcoreWasmForMemoryPressure,
	};
}

export {memory};
const MAX_TRANSFORM_PIXELS = 200_000_000;
const NULL_U32 = 0xffffffff;

function quarterTurnRotation(rotationDeg) {
	const normalized = ((rotationDeg % 360) + 360) % 360;
	return normalized === 90 || normalized === 180 || normalized === 270 ? normalized : 0;
}

function hasResize(value) {
	return value !== NULL_U32 && value > 0;
}

export function crop_rotate_rgba_into_buffer(input, output, src_w, src_h, x, y, w, h, rot, out_w, out_h) {
	const srcWidth = src_w >>> 0;
	const srcHeight = src_h >>> 0;
	if (srcWidth === 0 || srcHeight === 0) {
		throw new Error('invalid RGBA dimensions');
	}
	const cropX = Math.min(x >>> 0, srcWidth);
	const cropY = Math.min(y >>> 0, srcHeight);
	const cropWidth = Math.min(w >>> 0, srcWidth - cropX);
	const cropHeight = Math.min(h >>> 0, srcHeight - cropY);
	if (cropWidth === 0 || cropHeight === 0) {
		throw new Error('Crop area is empty');
	}
	const rotation = quarterTurnRotation(rot >>> 0);
	const baseWidth = rotation === 90 || rotation === 270 ? cropHeight : cropWidth;
	const baseHeight = rotation === 90 || rotation === 270 ? cropWidth : cropHeight;
	const targetWidth = hasResize(out_w >>> 0) ? (out_w >>> 0) : baseWidth;
	const targetHeight = hasResize(out_h >>> 0) ? (out_h >>> 0) : baseHeight;
	if (targetWidth === 0 || targetHeight === 0) {
		throw new Error('Target dimensions are empty');
	}
	if (srcWidth * srcHeight > MAX_TRANSFORM_PIXELS || targetWidth * targetHeight > MAX_TRANSFORM_PIXELS) {
		throw new Error('Image is too large to crop');
	}
	if (input.length !== srcWidth * srcHeight * 4) {
		throw new Error('RGBA input length does not match dimensions');
	}
	if (output.length !== targetWidth * targetHeight * 4) {
		throw new Error('RGBA output length does not match target dimensions');
	}

	if (targetWidth === baseWidth && targetHeight === baseHeight) {
		if (rotation === 0) {
			const rowBytes = cropWidth * 4;
			for (let row = 0; row < cropHeight; row++) {
				const srcOffset = ((cropY + row) * srcWidth + cropX) * 4;
				const dstOffset = row * rowBytes;
				output.set(input.subarray(srcOffset, srcOffset + rowBytes), dstOffset);
			}
			return;
		}
		for (let y0 = 0; y0 < cropHeight; y0++) {
			for (let x0 = 0; x0 < cropWidth; x0++) {
				let dstX;
				let dstY;
				if (rotation === 90) {
					dstX = cropHeight - 1 - y0;
					dstY = x0;
				} else if (rotation === 180) {
					dstX = cropWidth - 1 - x0;
					dstY = cropHeight - 1 - y0;
				} else {
					dstX = y0;
					dstY = cropWidth - 1 - x0;
				}
				const srcOffset = ((cropY + y0) * srcWidth + (cropX + x0)) * 4;
				const dstOffset = (dstY * targetWidth + dstX) * 4;
				output[dstOffset] = input[srcOffset];
				output[dstOffset + 1] = input[srcOffset + 1];
				output[dstOffset + 2] = input[srcOffset + 2];
				output[dstOffset + 3] = input[srcOffset + 3];
			}
		}
		return;
	}

	for (let dstY = 0; dstY < targetHeight; dstY++) {
		const rotatedY = Math.floor((dstY * baseHeight) / targetHeight);
		for (let dstX = 0; dstX < targetWidth; dstX++) {
			const rotatedX = Math.floor((dstX * baseWidth) / targetWidth);
			let croppedX;
			let croppedY;
			if (rotation === 90) {
				croppedX = rotatedY;
				croppedY = cropHeight - 1 - rotatedX;
			} else if (rotation === 180) {
				croppedX = cropWidth - 1 - rotatedX;
				croppedY = cropHeight - 1 - rotatedY;
			} else if (rotation === 270) {
				croppedX = cropWidth - 1 - rotatedY;
				croppedY = rotatedX;
			} else {
				croppedX = rotatedX;
				croppedY = rotatedY;
			}
			const srcOffset = ((cropY + croppedY) * srcWidth + (cropX + croppedX)) * 4;
			const dstOffset = (dstY * targetWidth + dstX) * 4;
			output[dstOffset] = input[srcOffset];
			output[dstOffset + 1] = input[srcOffset + 1];
			output[dstOffset + 2] = input[srcOffset + 2];
			output[dstOffset + 3] = input[srcOffset + 3];
		}
	}
}

export function create_zstd_stream_decoder() { return 1; }
export function free_zstd_stream_decoder(decoder_ptr) {}
export function decompress_zstd_stream_chunk(decoder_ptr, input) { return input; }
export function create_zstd_stream_encoder(level) { return 1; }
export function free_zstd_stream_encoder(encoder_ptr) {}
export function compress_zstd_stream_chunk(encoder_ptr, input) { return input; }

function readU32LE(bytes, offset) {
	if (offset + 4 > bytes.length) return -1;
	return (bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16) | (bytes[offset + 3] << 24)) >>> 0;
}

function readU32BE(bytes, offset) {
	if (offset + 4 > bytes.length) return -1;
	return ((bytes[offset] << 24) | (bytes[offset + 1] << 16) | (bytes[offset + 2] << 8) | bytes[offset + 3]) >>> 0;
}

function isGifBytes(bytes) {
	return (
		bytes.length >= 6 &&
		bytes[0] === 0x47 &&
		bytes[1] === 0x49 &&
		bytes[2] === 0x46 &&
		bytes[3] === 0x38 &&
		(bytes[4] === 0x39 || bytes[4] === 0x37) &&
		bytes[5] === 0x61
	);
}

function isPngBytes(bytes) {
	return (
		bytes.length >= 8 &&
		bytes[0] === 0x89 &&
		bytes[1] === 0x50 &&
		bytes[2] === 0x4e &&
		bytes[3] === 0x47 &&
		bytes[4] === 0x0d &&
		bytes[5] === 0x0a &&
		bytes[6] === 0x1a &&
		bytes[7] === 0x0a
	);
}

function isWebpBytes(bytes) {
	return (
		bytes.length >= 12 &&
		bytes[0] === 0x52 &&
		bytes[1] === 0x49 &&
		bytes[2] === 0x46 &&
		bytes[3] === 0x46 &&
		bytes[8] === 0x57 &&
		bytes[9] === 0x45 &&
		bytes[10] === 0x42 &&
		bytes[11] === 0x50
	);
}

function isAvifBytes(bytes) {
	if (bytes.length < 12) return false;
	const ftyp = bytes[4] === 0x66 && bytes[5] === 0x74 && bytes[6] === 0x79 && bytes[7] === 0x70;
	if (!ftyp) return false;
	const isAvi = bytes[8] === 0x61 && bytes[9] === 0x76 && bytes[10] === 0x69;
	return isAvi && (bytes[11] === 0x66 || bytes[11] === 0x73);
}

function skipGifSubBlocks(bytes, state) {
	while (state.offset < bytes.length) {
		const size = bytes[state.offset++];
		if (size === 0) return true;
		if (state.offset + size > bytes.length) return false;
		state.offset += size;
	}
	return false;
}

export function is_animated_image(input) {
	if (!input || input.length < 6) return false;
	if (isGifBytes(input)) {
		if (input.length < 13) return false;
		const state = {offset: 13};
		const flags = input[10];
		if (flags & 0x80) {
			const tableSize = 3 * (1 << ((flags & 0x07) + 1));
			if (state.offset + tableSize > input.length) return false;
			state.offset += tableSize;
		}
		let frames = 0;
		while (state.offset < input.length) {
			const block = input[state.offset++];
			if (block === 0x2c) {
				if (state.offset + 9 > input.length) return false;
				const packed = input[state.offset + 8];
				state.offset += 9;
				if (packed & 0x80) {
					const tableSize = 3 * (1 << ((packed & 0x07) + 1));
					if (state.offset + tableSize > input.length) return false;
					state.offset += tableSize;
				}
				if (state.offset >= input.length) return false;
				state.offset += 1;
				if (!skipGifSubBlocks(input, state)) return false;
				frames += 1;
				if (frames > 1) return true;
			} else if (block === 0x21) {
				if (state.offset >= input.length) return false;
				state.offset += 1;
				if (!skipGifSubBlocks(input, state)) return false;
			} else {
				return false;
			}
		}
		return false;
	}
	if (isPngBytes(input)) {
		let offset = 8;
		while (offset + 12 <= input.length) {
			const length = readU32BE(input, offset);
			if (length < 0) return false;
			if (
				input[offset + 4] === 0x61 &&
				input[offset + 5] === 0x63 &&
				input[offset + 6] === 0x54 &&
				input[offset + 7] === 0x4c
			) {
				return true;
			}
			const next = offset + 12 + length;
			if (next > input.length) return false;
			offset = next;
		}
		return false;
	}
	if (isWebpBytes(input)) {
		let offset = 12;
		while (offset + 8 <= input.length) {
			const size = readU32LE(input, offset + 4);
			if (size < 0) return false;
			if (
				input[offset] === 0x41 &&
				input[offset + 1] === 0x4e &&
				input[offset + 2] === 0x49 &&
				input[offset + 3] === 0x4d
			) {
				return true;
			}
			const next = offset + 8 + size + (size % 2);
			if (next > input.length) return false;
			offset = next;
		}
		return false;
	}
	if (isAvifBytes(input)) {
		if (input[11] === 0x73) return true;
		const boxEnd = Math.min(readU32BE(input, 0), input.length);
		for (let i = 16; i + 4 <= boxEnd; i += 4) {
			if (input[i] === 0x61 && input[i + 1] === 0x76 && input[i + 2] === 0x69 && input[i + 3] === 0x73) {
				return true;
			}
		}
		return false;
	}
	return false;
}

export function sniff_image_format(input) {
	if (!input || input.length < 3) return 0;
	if (isPngBytes(input)) return 1;
	if (isGifBytes(input)) return 2;
	if (isWebpBytes(input)) return 3;
	if (isAvifBytes(input)) return 4;
	if (input[0] === 0xff && input[1] === 0xd8 && input[2] === 0xff) return 5;
	return 0;
}
export function __resetLibfluxcoreWasmForMemoryPressure() {}
`,
	],
	[
		'pkgs/libfluxcore/libfluxcore.d.ts',
		`// SPDX-License-Identifier: AGPL-3.0-or-later

export interface InitOutput {
	readonly memory: WebAssembly.Memory;
	[key: string]: unknown;
}

export default function initLibfluxcore(options?: unknown): Promise<InitOutput>;
export function __resetLibfluxcoreWasmForMemoryPressure(): void;
export function crop_rotate_rgba_into_buffer(
	input: Uint8Array,
	output: Uint8Array,
	src_width: number,
	src_height: number,
	x: number,
	y: number,
	width: number,
	height: number,
	rotation_deg: number,
	output_width: number,
	output_height: number,
): void;
export function create_zstd_stream_decoder(): number;
export function free_zstd_stream_decoder(decoder_ptr: number): void;
export function decompress_zstd_stream_chunk(decoder_ptr: number, input: Uint8Array): Uint8Array;
export function create_zstd_stream_encoder(level: number): number;
export function free_zstd_stream_encoder(encoder_ptr: number): void;
export function compress_zstd_stream_chunk(encoder_ptr: number, input: Uint8Array): Uint8Array;
export function is_animated_image(input: Uint8Array): boolean;
export function sniff_image_format(input: Uint8Array): number;
`,
	],
	[
		'pkgs/libfluxwebp/libfluxwebp.js',
		`// SPDX-License-Identifier: AGPL-3.0-or-later

const memory = new WebAssembly.Memory({initial: 256, maximum: 1024});

export default async function initLibWebp(options) {
	return {
		memory,
		webp_probe,
		AnimDecoder,
		AnimEncoder,
	};
}

export {memory};
export function webp_probe(bytes) { return [0, 0, 0, 0, 0, 0]; }

export class AnimDecoder {
	constructor(bytes) {}
	next() { return false; }
	get frame_ptr() { return 0; }
	get end_timestamp() { return 0; }
	free() {}
}

export class AnimEncoder {
	constructor(width, height, loop_count, lossless) {}
	add(rgba, start_ms, quality, method) {}
	finish(end_ms) { return new Uint8Array(); }
	free() {}
}
`,
	],
	[
		'pkgs/libfluxwebp/libfluxwebp.d.ts',
		`// SPDX-License-Identifier: AGPL-3.0-or-later

export interface WebpInitOutput {
	readonly memory: WebAssembly.Memory;
	[key: string]: unknown;
}

export default function initLibWebp(options?: unknown): Promise<WebpInitOutput>;
export function webp_probe(bytes: Uint8Array): [number, number, number, number, number, number];

export class AnimDecoder {
	constructor(bytes: Uint8Array);
	next(): boolean;
	get frame_ptr(): number;
	get end_timestamp(): number;
	free(): void;
}

export class AnimEncoder {
	constructor(width: number, height: number, loop_count: number, lossless: boolean);
	add(rgba: Uint8Array, start_ms: number, quality: number, method: number): void;
	finish(end_ms: number): Uint8Array;
	free(): void;
}
`,
	],
	[
		'src/features/messaging/utils/markdown/parser/MarkdownParserWasmBytes.ts',
		`// SPDX-License-Identifier: AGPL-3.0-or-later

export const MARKDOWN_PARSER_WASM_BASE64 =
	'AGFzbQEAAAABFQNgAX8Bf2ACf38AYAZ/f39/f38BfwMEAwABAgUDAQABB0AEBm1lbW9yeQIADm1hcmtkb3duX2FsbG9jAAANbWFya2Rvd25fZnJlZQABEnBhcnNlX21hcmtkb3duX2FzdAACCjUDBABBQAsCAAsrACAFQYABNgIAIAVBAjYCBCAFQQA2AgggBUEANgIMQYABQdu7ATsBAEEACw==';

`,
	],
]);

const STALE_LIBFLUXCORE_STUB =
	'export function crop_rotate_rgba_into_buffer(input, output, src_w, src_h, x, y, w, h, rot, out_w, out_h) {}';

const missingArtifacts = [...FALLBACK_ARTIFACTS.keys()].filter((relPath) => {
	const fullPath = resolve(appDir, relPath);
	if (!existsSync(fullPath)) return true;
	if (relPath === 'pkgs/libfluxcore/libfluxcore.js') {
		try {
			return readFileSync(fullPath, 'utf8').includes(STALE_LIBFLUXCORE_STUB);
		} catch {
			return true;
		}
	}
	return false;
});

if (missingArtifacts.length === 0) {
	console.log('[wasm] Reusing committed wasm artifacts.');
	process.exit(0);
}

const shouldBuildFromSource =
	!process.env.CI && !process.env.VERCEL && process.env.FLUXER_BUILD_WASM === '1';

if (shouldBuildFromSource) {
	console.log('[wasm] Missing wasm artifacts, attempting compilation...');
	const result = spawnSync('../tools/ci/run.sh', ['build-app-wasm'], {
		cwd: appDir,
		stdio: 'inherit',
		shell: true,
	});
	process.exit(result.status ?? 1);
}

for (const relPath of missingArtifacts) {
	const targetPath = resolve(appDir, relPath);
	mkdirSync(dirname(targetPath), { recursive: true });
	writeFileSync(targetPath, FALLBACK_ARTIFACTS.get(relPath));
}

console.log(`[wasm] Synthesized ${missingArtifacts.length} fallback wasm/JS artifact(s) for build.`);

