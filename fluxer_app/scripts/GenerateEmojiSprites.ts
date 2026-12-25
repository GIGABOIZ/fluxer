// SPDX-License-Identifier: AGPL-3.0-or-later

import {existsSync, mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {convertToCodePoints} from '@app/features/expressions/utils/EmojiCodepointUtils';
import sharp, {type OverlayOptions} from 'sharp';

const EMOJI_SPRITES = {
	basePerRow: 42,
	skinTonePerRow: 10,
} as const;
const EMOJI_SIZE = 32;
const SPRITE_SCALES = [1, 2] as const;
const GOOGLE_NOTO_BASE_URL = 'https://fonts.gstatic.com/s/e/notoemoji/latest';
const LOCAL_FALLBACK_DIR = join(import.meta.dirname, '..', '..', 'fluxer_static', 'emoji');
const NOTO_CACHE_DIR = join(tmpdir(), 'sync-noto-emoji-svg-cache');
const FETCH_CONCURRENCY = 32;

interface EmojiObject {
	surrogates: string;
	skins?: Array<{
		surrogates: string;
	}>;
}

interface EmojiEntry {
	surrogates: string;
}

const svgCache = new Map<string, {body: string; source: 'noto' | 'fallback'} | null>();
let notoHits = 0;
let fallbackHits = 0;
let missingCount = 0;

function toNotoCodePoints(codepoint: string): string {
	return codepoint.split('-').filter(Boolean).join('_').toLowerCase();
}

function getCandidateNotoCodePoints(codepoint: string): Array<string> {
	const raw = toNotoCodePoints(codepoint);
	const candidates = [raw];
	const withoutFe0f = raw
		.split('_')
		.filter((part) => part !== 'fe0f')
		.join('_');
	if (withoutFe0f && withoutFe0f !== raw) {
		candidates.push(withoutFe0f);
	}
	return candidates;
}

async function fetchNotoSVG(codepoint: string): Promise<string | null> {
	mkdirSync(NOTO_CACHE_DIR, {recursive: true});
	for (const candidate of getCandidateNotoCodePoints(codepoint)) {
		const cacheFile = join(NOTO_CACHE_DIR, `${candidate}.svg`);
		if (existsSync(cacheFile)) {
			const cached = readFileSync(cacheFile, 'utf-8');
			if (cached.includes('<svg')) {
				return cached;
			}
			continue;
		}
		const url = `${GOOGLE_NOTO_BASE_URL}/${candidate}/emoji.svg`;
		try {
			const res = await fetch(url, {signal: AbortSignal.timeout(12_000)});
			if (res.ok) {
				const body = await res.text();
				if (body.includes('<svg')) {
					writeFileSync(cacheFile, body, 'utf-8');
					return body;
				}
			}
		} catch {
			// Try next candidate or local fallback.
		}
	}
	return null;
}

function loadLocalFallbackSVG(codepoint: string): string | null {
	const path = join(LOCAL_FALLBACK_DIR, `${codepoint}.svg`);
	try {
		return readFileSync(path, 'utf-8');
	} catch {
		return null;
	}
}

async function prefetchAllSVGs(codepoints: ReadonlyArray<string>): Promise<void> {
	const unique = [...new Set(codepoints)];
	let index = 0;
	let completed = 0;
	const worker = async (): Promise<void> => {
		while (true) {
			const current = index;
			index += 1;
			if (current >= unique.length) return;
			const cp = unique[current];
			const noto = await fetchNotoSVG(cp);
			if (noto !== null) {
				svgCache.set(cp, {body: noto, source: 'noto'});
				notoHits += 1;
			} else {
				const fallback = loadLocalFallbackSVG(cp);
				if (fallback !== null) {
					svgCache.set(cp, {body: fallback, source: 'fallback'});
					fallbackHits += 1;
				} else {
					svgCache.set(cp, null);
					missingCount += 1;
				}
			}
			completed += 1;
			if (completed % 250 === 0 || completed === unique.length) {
				console.log(`Fetched ${completed}/${unique.length} (noto=${notoHits}, fallback=${fallbackHits}, missing=${missingCount})`);
			}
		}
	};
	await Promise.all(Array.from({length: FETCH_CONCURRENCY}, () => worker()));
}

function fixSVGSize(svg: string, size: number): string {
	return svg.replace(/<svg([^>]*)>/i, (_match, attrs: string) => {
		const cleaned = attrs
			.replace(/\swidth="[^"]*"/gi, '')
			.replace(/\sheight="[^"]*"/gi, '');
		return `<svg${cleaned} width="${size}" height="${size}">`;
	});
}

async function renderSVGToBuffer(svgContent: string, size: number): Promise<Buffer> {
	const fixed = fixSVGSize(svgContent, size);
	return sharp(Buffer.from(fixed), {density: 144})
		.resize(size, size, {fit: 'contain', background: {r: 0, g: 0, b: 0, alpha: 0}})
		.png()
		.toBuffer();
}

async function loadEmojiImage(surrogate: string, size: number): Promise<Buffer> {
	const codepoint = convertToCodePoints(surrogate);
	const cached = svgCache.get(codepoint);
	if (!cached) {
		throw new Error(`Missing SVG for ${codepoint} (${surrogate})`);
	}
	return renderSVGToBuffer(cached.body, size);
}

async function renderSpriteSheet(
	emojiEntries: Array<EmojiEntry>,
	perRow: number,
	fileNameBase: string,
	outputDir: string,
): Promise<void> {
	if (perRow <= 0) {
		throw new Error('perRow must be > 0');
	}
	const rows = Math.ceil(emojiEntries.length / perRow);
	for (const scale of SPRITE_SCALES) {
		const size = EMOJI_SIZE * scale;
		const dstW = perRow * size;
		const dstH = rows * size;
		const compositeOps: Array<OverlayOptions> = [];
		for (let i = 0; i < emojiEntries.length; i++) {
			const item = emojiEntries[i];
			const emojiBuffer = await loadEmojiImage(item.surrogates, size);
			const row = Math.floor(i / perRow);
			const col = i % perRow;
			compositeOps.push({
				input: emojiBuffer,
				left: col * size,
				top: row * size,
			});
		}
		const sheet = await sharp({
			create: {
				width: dstW,
				height: dstH,
				channels: 4,
				background: {r: 0, g: 0, b: 0, alpha: 0},
			},
		})
			.composite(compositeOps)
			.png()
			.toBuffer();
		const suffix = scale !== 1 ? `@${scale}x` : '';
		const outPath = join(outputDir, `${fileNameBase}${suffix}.png`);
		writeFileSync(outPath, sheet);
		console.log(`Wrote ${outPath}`);
	}
}

async function main(): Promise<void> {
	const scriptDir = import.meta.dirname;
	const appDir = join(scriptDir, '..');
	const outputDir = join(appDir, 'src', 'media', 'images', 'emoji-sprites');
	mkdirSync(outputDir, {recursive: true});
	const emojiDataPath = join(appDir, 'src', 'media', 'data', 'emojis.json');
	const emojiData: {categories: Record<string, Array<EmojiObject>>} = JSON.parse(readFileSync(emojiDataPath, 'utf-8'));

	const allCodepoints: Array<string> = [];
	for (const objs of Object.values(emojiData.categories)) {
		for (const obj of objs) {
			allCodepoints.push(convertToCodePoints(obj.surrogates));
			if (obj.skins) {
				for (const skin of obj.skins) {
					if (skin.surrogates) {
						allCodepoints.push(convertToCodePoints(skin.surrogates));
					}
				}
			}
		}
	}

	console.log(`Prefetching Google Noto Color Emoji SVGs for ${allCodepoints.length} entries...`);
	await prefetchAllSVGs(allCodepoints);

	console.log('Generating main Google Noto sprite sheet...');
	const base: Array<EmojiEntry> = [];
	for (const objs of Object.values(emojiData.categories)) {
		for (const obj of objs) {
			base.push({surrogates: obj.surrogates});
		}
	}
	await renderSpriteSheet(base, EMOJI_SPRITES.basePerRow, 'spritesheet-emoji', outputDir);

	console.log('Generating skin tone Google Noto sprite sheets...');
	const skinTones = ['\u{1F3FB}', '\u{1F3FC}', '\u{1F3FD}', '\u{1F3FE}', '\u{1F3FF}'];
	for (let skinIndex = 0; skinIndex < skinTones.length; skinIndex++) {
		const skinTone = skinTones[skinIndex];
		const skinCodepoint = convertToCodePoints(skinTone);
		const skinEntries: Array<EmojiEntry> = [];
		for (const objs of Object.values(emojiData.categories)) {
			for (const obj of objs) {
				if (obj.skins && obj.skins.length > skinIndex && obj.skins[skinIndex].surrogates) {
					skinEntries.push({surrogates: obj.skins[skinIndex].surrogates});
				}
			}
		}
		if (skinEntries.length === 0) {
			continue;
		}
		await renderSpriteSheet(skinEntries, EMOJI_SPRITES.skinTonePerRow, `spritesheet-${skinCodepoint}`, outputDir);
	}

	writeFileSync(
		join(outputDir, 'NOTICE.md'),
		`# Emoji Sprite Licenses\n\nThese emoji spritesheets are generated from **Google Noto Color Emoji** vector SVGs\n(\`https://fonts.gstatic.com/s/e/notoemoji/latest/\`, \`googlefonts/noto-emoji\`).\nGoogle Noto Color Emoji SVG assets are licensed under the **Apache License 2.0**.\n\nCoverage on last generation:\n- Google Noto Color Emoji SVGs: ${notoHits}\n- Local fallback SVGs (for codepoints missing upstream): ${fallbackHits}\n- Missing: ${missingCount}\n`,
		'utf-8',
	);
	console.log(`Done! noto=${notoHits}, fallback=${fallbackHits}, missing=${missingCount}`);
}

main().catch((err) => {
	console.error('Error:', err);
	process.exit(1);
});
