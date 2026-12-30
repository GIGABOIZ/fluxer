// SPDX-License-Identifier: AGPL-3.0-or-later

declare module 'gifenc' {
	export type GifPaletteColor = [number, number, number];
	export interface GifFrameOptions {
		palette?: Array<GifPaletteColor>;
		delay?: number;
		repeat?: number;
		transparent?: boolean;
		transparentIndex?: number;
		dispose?: number;
	}
	export interface GifEncoderInstance {
		writeFrame(index: Uint8Array, width: number, height: number, options?: GifFrameOptions): void;
		finish(): void;
		bytes(): Uint8Array;
		bytesView(): Uint8Array;
	}
	export type QuantizeFormat = 'rgb565' | 'rgb444' | 'rgba4444';
	export interface QuantizeOptions {
		format?: QuantizeFormat;
		oneBitAlpha?: boolean | number;
		clearAlpha?: boolean;
		clearAlphaThreshold?: number;
		clearAlphaColor?: number;
	}
	export function GIFEncoder(options?: {initialCapacity?: number}): GifEncoderInstance;
	export function quantize(rgba: Uint8Array | Uint8ClampedArray, maxColors: number, options?: QuantizeOptions): Array<GifPaletteColor>;
	export function applyPalette(rgba: Uint8Array | Uint8ClampedArray, palette: Array<GifPaletteColor>, format?: QuantizeFormat): Uint8Array;
}
