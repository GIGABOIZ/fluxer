// SPDX-License-Identifier: AGPL-3.0-or-later

type InspectedImageFormat = 'unknown' | 'png' | 'gif' | 'webp' | 'avif' | 'jpeg';

export interface InspectedImage {
	format: InspectedImageFormat;
	animated: boolean;
}

const SNIFFED_FORMATS: ReadonlyArray<InspectedImageFormat> = ['unknown', 'png', 'gif', 'webp', 'avif', 'jpeg'];

function bytesMatchAscii(bytes: Uint8Array, offset: number, ascii: string): boolean {
	if (bytes.length < offset + ascii.length) return false;
	for (let i = 0; i < ascii.length; i++) {
		if (bytes[offset + i] !== ascii.charCodeAt(i)) return false;
	}
	return true;
}

function bytesContainAscii(bytes: Uint8Array, ascii: string, maxScanBytes = 65536): boolean {
	const limit = Math.min(bytes.length, maxScanBytes) - ascii.length;
	for (let i = 0; i <= limit; i++) {
		if (bytesMatchAscii(bytes, i, ascii)) return true;
	}
	return false;
}

function inspectImageBytesFallback(bytes: Uint8Array): InspectedImage {
	if (bytes.length >= 6 && (bytesMatchAscii(bytes, 0, 'GIF87a') || bytesMatchAscii(bytes, 0, 'GIF89a'))) {
		return {format: 'gif', animated: true};
	}
	if (bytes.length >= 12 && bytesMatchAscii(bytes, 0, 'RIFF') && bytesMatchAscii(bytes, 8, 'WEBP')) {
		return {format: 'webp', animated: bytesContainAscii(bytes, 'ANIM', 4096)};
	}
	if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
		return {format: 'png', animated: bytesContainAscii(bytes, 'acTL', 4096)};
	}
	if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
		return {format: 'jpeg', animated: false};
	}
	return {format: 'unknown', animated: false};
}

export async function inspectImageBytes(bytes: Uint8Array): Promise<InspectedImage> {
	const fallback = inspectImageBytesFallback(bytes);
	try {
		const {detectAnimatedImage, sniffImageFormat} = await import('@app/features/platform/utils/LibFluxcore');
		const format = SNIFFED_FORMATS[await sniffImageFormat(bytes)] ?? 'unknown';
		if (format === 'unknown') {
			return fallback;
		}
		if (format === 'jpeg') {
			return {format, animated: false};
		}
		const animated = await detectAnimatedImage(bytes);
		return {format, animated: animated || (fallback.format === format && fallback.animated)};
	} catch {
		return fallback;
	}
}

export async function inspectImageFile(file: File): Promise<InspectedImage> {
	try {
		return await inspectImageBytes(new Uint8Array(await file.arrayBuffer()));
	} catch {
		return {format: 'unknown', animated: false};
	}
}

export async function isAnimatedFile(file: File): Promise<boolean> {
	return (await inspectImageFile(file)).animated;
}
