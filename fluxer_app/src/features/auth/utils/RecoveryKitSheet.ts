// SPDX-License-Identifier: AGPL-3.0-or-later

import syncLogoUrl from '@app/media/images/sync-logo.png';
import type {PDFDocument, PDFFont, PDFImage, PDFPage, RGB} from 'pdf-lib';
import QRCode from 'qrcode';

interface RecoveryKitSheetDetail {
	label: string;
	value: string;
}

export interface RecoveryKitSheet {
	productName: string;
	title: string;
	intro: string;
	details: ReadonlyArray<RecoveryKitSheetDetail>;
	keyLabel: string;
	recoveryKey: string;
	recoverUrl: string;
	qrCaption: string;
	stepsTitle: string;
	steps: ReadonlyArray<string>;
	backupCodes: {
		title: string;
		note: string;
		codes: ReadonlyArray<string>;
	} | null;
}

export function createRecoveryKitQrDataUrl(url: string): Promise<string> {
	return QRCode.toDataURL(url, {
		errorCorrectionLevel: 'M',
		margin: 1,
		width: 512,
		color: {dark: '#09090B', light: '#FFFFFF'},
	});
}

// A4 dimensions (points)
const PAGE_WIDTH = 595.28;
const PAGE_HEIGHT = 841.89;
const MARGIN = 34;
const CONTENT_WIDTH = PAGE_WIDTH - MARGIN * 2;
const HEADER_HEIGHT = 76;
const FOOTER_HEIGHT = 32;
const BOTTOM_SAFE_Y = MARGIN + FOOTER_HEIGHT;
const QR_SIZE = 82;
const LINE_HEIGHT_RATIO = 1.32;
const RASTER_SCALE = 4;

type FontKind = 'regular' | 'bold' | 'mono';

interface TextOptions {
	size: number;
	font: FontKind;
	color: RGB;
	x?: number;
	width?: number;
	after?: number;
}

function canEncode(font: PDFFont, text: string): boolean {
	try {
		font.encodeText(text);
		return true;
	} catch {
		return false;
	}
}

function wrapText(text: string, maxWidth: number, measure: (value: string) => number): Array<string> {
	const lines: Array<string> = [];
	let current = '';
	const pushWord = (word: string) => {
		if (measure(word) <= maxWidth) {
			current = word;
			return;
		}
		let chunk = '';
		for (const char of Array.from(word)) {
			if (chunk && measure(chunk + char) > maxWidth) {
				lines.push(chunk);
				chunk = char;
			} else {
				chunk += char;
			}
		}
		current = chunk;
	};
	for (const word of text.split(/\s+/).filter(Boolean)) {
		if (!current) {
			pushWord(word);
			continue;
		}
		const candidate = `${current} ${word}`;
		if (measure(candidate) <= maxWidth) {
			current = candidate;
		} else {
			lines.push(current);
			pushWord(word);
		}
	}
	if (current) {
		lines.push(current);
	}
	return lines;
}

function rgbToCss(color: RGB): string {
	return `rgb(${Math.round(color.red * 255)}, ${Math.round(color.green * 255)}, ${Math.round(color.blue * 255)})`;
}

function rasteriseLines(text: string, options: Required<Pick<TextOptions, 'size' | 'font' | 'color' | 'width'>>) {
	const canvas = document.createElement('canvas');
	const context = canvas.getContext('2d');
	if (!context) {
		return [];
	}
	const family =
		options.font === 'mono'
			? 'ui-monospace, monospace'
			: window.getComputedStyle(document.body).fontFamily || 'sans-serif';
	const weight = options.font === 'regular' ? 400 : 700;
	const fontSpec = `${weight} ${options.size * RASTER_SCALE}px ${family}`;
	context.font = fontSpec;
	const maxWidth = options.width * RASTER_SCALE;
	const lines = wrapText(text, maxWidth, (value) => context.measureText(value).width);
	const lineHeight = Math.ceil(options.size * LINE_HEIGHT_RATIO * RASTER_SCALE);
	const rtl = document.documentElement.dir === 'rtl';
	return lines.map((line) => {
		const lineCanvas = document.createElement('canvas');
		const lineContext = lineCanvas.getContext('2d');
		lineCanvas.width = Math.max(1, Math.ceil(maxWidth));
		lineCanvas.height = lineHeight;
		if (lineContext) {
			lineContext.font = fontSpec;
			lineContext.fillStyle = rgbToCss(options.color);
			lineContext.textBaseline = 'middle';
			lineContext.direction = rtl ? 'rtl' : 'ltr';
			lineContext.textAlign = rtl ? 'right' : 'left';
			lineContext.fillText(line, rtl ? lineCanvas.width : 0, lineHeight / 2);
		}
		return {dataUrl: lineCanvas.toDataURL('image/png'), height: lineHeight / RASTER_SCALE};
	});
}

async function tryEmbedSyncLogo(pdf: PDFDocument): Promise<PDFImage | null> {
	try {
		if (typeof fetch !== 'function' || !syncLogoUrl) return null;
		const res = await fetch(syncLogoUrl);
		if (!res.ok) return null;
		const bytes = new Uint8Array(await res.arrayBuffer());
		// Support PNG (default) cleanly
		if (bytes[0] === 0x89 && bytes[1] === 0x50) {
			return await pdf.embedPng(bytes);
		}
		return await pdf.embedJpg(bytes);
	} catch {
		return null;
	}
}

class SheetWriter {
	private page: PDFPage;
	y = PAGE_HEIGHT - MARGIN;
	readonly pages: Array<PDFPage> = [];

	constructor(
		private readonly pdf: PDFDocument,
		private readonly fonts: Record<FontKind, PDFFont>,
	) {
		this.page = pdf.addPage([PAGE_WIDTH, PAGE_HEIGHT]);
		this.pages.push(this.page);
	}

	get currentPage(): PDFPage {
		return this.page;
	}

	ensureSpace(height: number, resetY = PAGE_HEIGHT - MARGIN): void {
		if (this.y - height < BOTTOM_SAFE_Y) {
			this.page = this.pdf.addPage([PAGE_WIDTH, PAGE_HEIGHT]);
			this.pages.push(this.page);
			this.y = resetY;
		}
	}

	async measureTextHeight(text: string, size: number, font: FontKind, width: number, color: RGB): Promise<number> {
		const pdfFont = this.fonts[font];
		const lineHeight = size * LINE_HEIGHT_RATIO;
		if (canEncode(pdfFont, text)) {
			const lines = wrapText(text, width, (v) => pdfFont.widthOfTextAtSize(v, size));
			return lines.length * lineHeight;
		}
		const lines = rasteriseLines(text, {size, font, color, width});
		return lines.reduce((sum, l) => sum + l.height, 0);
	}

	async text(text: string, {size, font, color, x = MARGIN, width = CONTENT_WIDTH, after = 0}: TextOptions) {
		const pdfFont = this.fonts[font];
		const lineHeight = size * LINE_HEIGHT_RATIO;
		if (canEncode(pdfFont, text)) {
			for (const line of wrapText(text, width, (value) => pdfFont.widthOfTextAtSize(value, size))) {
				this.ensureSpace(lineHeight);
				this.page.drawText(line, {x, y: this.y - size, size, font: pdfFont, color});
				this.y -= lineHeight;
			}
		} else {
			for (const line of rasteriseLines(text, {size, font, color, width})) {
				this.ensureSpace(line.height);
				const image = await this.pdf.embedPng(line.dataUrl);
				this.page.drawImage(image, {x, y: this.y - line.height, width, height: line.height});
				this.y -= line.height;
			}
		}
		this.y -= after;
	}
}

export async function buildRecoveryKitPdf(sheet: RecoveryKitSheet): Promise<Uint8Array> {
	const {PDFDocument, StandardFonts, clip, endPath, popGraphicsState, pushGraphicsState, rectangle, rgb} =
		await import('pdf-lib');
	const pdf = await PDFDocument.create();
	pdf.setTitle(sheet.title);
	pdf.setSubject(`${sheet.productName} Confidential Account Recovery Kit`);
	pdf.setCreator(sheet.productName);
	pdf.setProducer(sheet.productName);

	const fonts: Record<FontKind, PDFFont> = {
		regular: await pdf.embedFont(StandardFonts.Helvetica),
		bold: await pdf.embedFont(StandardFonts.HelveticaBold),
		mono: await pdf.embedFont(StandardFonts.CourierBold),
	};

	// Executive SYNC print palette (high-contrast AMOLED header, ink-saving crisp white body)
	const c = {
		obsidian: rgb(0.035, 0.035, 0.047), // #09090C
		charcoal: rgb(0.09, 0.09, 0.11), // #17171C
		yellow: rgb(1.0, 0.902, 0.0), // #FFE600
		yellowSoft: rgb(1.0, 0.984, 0.91), // #FFFBE8
		yellowBorder: rgb(0.92, 0.78, 0.0),
		white: rgb(1, 1, 1),
		surface: rgb(0.973, 0.976, 0.984), // #F8F9FB
		border: rgb(0.84, 0.86, 0.89), // #D6DBE3
		ink: rgb(0.06, 0.07, 0.09), // #0F1217
		muted: rgb(0.36, 0.39, 0.44), // #5C6370
		subtle: rgb(0.55, 0.58, 0.63),
	};

	const writer = new SheetWriter(pdf, fonts);
	const page = writer.currentPage;

	// ===== 1. Executive Black & Yellow Header Band =====
	page.drawRectangle({
		x: 0,
		y: PAGE_HEIGHT - HEADER_HEIGHT,
		width: PAGE_WIDTH,
		height: HEADER_HEIGHT,
		color: c.obsidian,
	});
	// Electric yellow accent bar along bottom of header
	page.drawRectangle({
		x: 0,
		y: PAGE_HEIGHT - HEADER_HEIGHT - 4,
		width: PAGE_WIDTH,
		height: 4,
		color: c.yellow,
	});

	// Official SYNC logo frame inside header (clipped & scaled so the S: glyph fills the badge cleanly)
	const logoBoxSize = 46;
	const logoBoxX = MARGIN;
	const logoBoxY = PAGE_HEIGHT - HEADER_HEIGHT / 2 - logoBoxSize / 2;
	page.drawRectangle({
		x: logoBoxX,
		y: logoBoxY,
		width: logoBoxSize,
		height: logoBoxSize,
		color: rgb(0, 0, 0),
	});
	const logoImg = await tryEmbedSyncLogo(pdf);
	if (logoImg) {
		const zoom = 1.85;
		const drawSize = logoBoxSize * zoom;
		const drawOffset = (drawSize - logoBoxSize) / 2;
		page.pushOperators(pushGraphicsState(), rectangle(logoBoxX, logoBoxY, logoBoxSize, logoBoxSize), clip(), endPath());
		page.drawImage(logoImg, {
			x: logoBoxX - drawOffset,
			y: logoBoxY - drawOffset,
			width: drawSize,
			height: drawSize,
		});
		page.pushOperators(popGraphicsState());
	} else {
		const fallbackW = fonts.bold.widthOfTextAtSize('S', 26);
		page.drawText('S', {
			x: logoBoxX + (logoBoxSize - fallbackW) / 2,
			y: logoBoxY + 13,
			size: 26,
			font: fonts.bold,
			color: c.yellow,
		});
	}
	page.drawRectangle({
		x: logoBoxX,
		y: logoBoxY,
		width: logoBoxSize,
		height: logoBoxSize,
		borderColor: c.yellow,
		borderWidth: 1.5,
	});

	// Brand title & document eyebrow
	const titleX = logoBoxX + logoBoxSize + 16;
	page.drawText('CONFIDENTIAL  •  SECURITY VAULT DOCUMENT', {
		x: titleX,
		y: PAGE_HEIGHT - 24,
		size: 7.2,
		font: fonts.bold,
		color: c.yellow,
	});
	page.drawText(sheet.title, {
		x: titleX,
		y: PAGE_HEIGHT - 44,
		size: 18.5,
		font: fonts.bold,
		color: c.white,
	});
	page.drawText('Keep offline in a secure location. Required if you lose your password.', {
		x: titleX,
		y: PAGE_HEIGHT - 59,
		size: 8.2,
		font: fonts.regular,
		color: rgb(0.75, 0.77, 0.8),
	});

	// Right pill badge: CONFIDENTIAL
	const badgeLabel = 'PRIVATE';
	const badgeW = fonts.bold.widthOfTextAtSize(badgeLabel, 7.8) + 18;
	const badgeH = 19;
	const badgeX = PAGE_WIDTH - MARGIN - badgeW;
	const badgeY = PAGE_HEIGHT - HEADER_HEIGHT / 2 - badgeH / 2;
	page.drawRectangle({
		x: badgeX,
		y: badgeY,
		width: badgeW,
		height: badgeH,
		color: c.yellow,
	});
	page.drawText(badgeLabel, {
		x: badgeX + 9,
		y: badgeY + 6.2,
		size: 7.8,
		font: fonts.bold,
		color: c.obsidian,
	});

	writer.y = PAGE_HEIGHT - HEADER_HEIGHT - 18;

	// ===== 2. High-Contrast Warning Callout =====
	const warnPaddingX = 14;
	const warnPaddingY = 9;
	const warnTextWidth = CONTENT_WIDTH - warnPaddingX * 2 - 4;
	const introH = await writer.measureTextHeight(sheet.intro, 8.8, 'regular', warnTextWidth, c.ink);
	const warnBoxH = warnPaddingY * 2 + 12 + introH;
	page.drawRectangle({
		x: MARGIN,
		y: writer.y - warnBoxH,
		width: CONTENT_WIDTH,
		height: warnBoxH,
		color: c.yellowSoft,
		borderColor: c.yellowBorder,
		borderWidth: 0.75,
	});
	page.drawRectangle({
		x: MARGIN,
		y: writer.y - warnBoxH,
		width: 4,
		height: warnBoxH,
		color: c.obsidian,
	});
	const savedY = writer.y;
	page.drawText('IMPORTANT SECURITY NOTICE', {
		x: MARGIN + warnPaddingX + 2,
		y: savedY - warnPaddingY - 7,
		size: 8,
		font: fonts.bold,
		color: c.obsidian,
	});
	writer.y = savedY - warnPaddingY - 12;
	await writer.text(sheet.intro, {
		size: 8.8,
		font: 'regular',
		color: c.ink,
		x: MARGIN + warnPaddingX + 2,
		width: warnTextWidth,
		after: 0,
	});
	writer.y = savedY - warnBoxH - 14;

	// ===== 3. Account Details Card + Quick-Scan QR Card =====
	const cardTop = writer.y;
	const qrCardWidth = 142;
	const detailsCardGap = 14;
	const detailsCardWidth = CONTENT_WIDTH - qrCardWidth - detailsCardGap;

	// Measure both cards dynamically so text NEVER overflows either border
	const qrCaptionW = qrCardWidth - 18;
	const qrCaptionH = await writer.measureTextHeight(sheet.qrCaption, 6.9, 'regular', qrCaptionW, c.muted);
	const qrCardHeight = 32 + QR_SIZE + 8 + qrCaptionH + 10;

	let detailsContentH = 30;
	for (let i = 0; i < sheet.details.length; i += 1) {
		const d = sheet.details[i];
		const valH = await writer.measureTextHeight(d.value, 10, 'bold', detailsCardWidth - 28, c.ink);
		detailsContentH += 10 + valH + (i < sheet.details.length - 1 ? 10 : 6);
	}
	const rowCardHeight = Math.max(qrCardHeight, detailsContentH + 6);

	// Left: Account Details Card
	page.drawRectangle({
		x: MARGIN,
		y: cardTop - rowCardHeight,
		width: detailsCardWidth,
		height: rowCardHeight,
		color: c.surface,
		borderColor: c.border,
		borderWidth: 0.9,
	});
	page.drawRectangle({
		x: MARGIN,
		y: cardTop - 24,
		width: detailsCardWidth,
		height: 24,
		color: c.charcoal,
	});
	page.drawText('ACCOUNT DETAILS', {
		x: MARGIN + 14,
		y: cardTop - 15.2,
		size: 7.8,
		font: fonts.bold,
		color: c.yellow,
	});

	writer.y = cardTop - 34;
	for (let i = 0; i < sheet.details.length; i += 1) {
		const detail = sheet.details[i];
		page.drawText(detail.label.toUpperCase(), {
			x: MARGIN + 14,
			y: writer.y - 7,
			size: 7,
			font: fonts.bold,
			color: c.muted,
		});
		writer.y -= 10;
		await writer.text(detail.value, {
			size: 10,
			font: 'bold',
			color: c.ink,
			x: MARGIN + 14,
			width: detailsCardWidth - 28,
			after: 4,
		});
		if (i < sheet.details.length - 1) {
			page.drawLine({
				start: {x: MARGIN + 14, y: writer.y + 1},
				end: {x: MARGIN + detailsCardWidth - 14, y: writer.y + 1},
				thickness: 0.6,
				color: c.border,
			});
			writer.y -= 6;
		}
	}

	// Right: QR Code Card
	const qrCardX = MARGIN + detailsCardWidth + detailsCardGap;
	page.drawRectangle({
		x: qrCardX,
		y: cardTop - rowCardHeight,
		width: qrCardWidth,
		height: rowCardHeight,
		color: c.white,
		borderColor: c.obsidian,
		borderWidth: 1.2,
	});
	page.drawRectangle({
		x: qrCardX,
		y: cardTop - 24,
		width: qrCardWidth,
		height: 24,
		color: c.yellow,
	});
	const qrTitle = 'QUICK RECOVERY';
	const qrTitleW = fonts.bold.widthOfTextAtSize(qrTitle, 7.5);
	page.drawText(qrTitle, {
		x: qrCardX + (qrCardWidth - qrTitleW) / 2,
		y: cardTop - 15.2,
		size: 7.5,
		font: fonts.bold,
		color: c.obsidian,
	});

	const qrImage = await pdf.embedPng(await createRecoveryKitQrDataUrl(sheet.recoverUrl));
	const qrInnerTop = cardTop - 24;
	const qrInnerH = rowCardHeight - 24;
	const qrBlockH = QR_SIZE + 8 + qrCaptionH;
	const qrStartY = qrInnerTop - Math.max(8, (qrInnerH - qrBlockH) / 2);
	const qrX = qrCardX + (qrCardWidth - QR_SIZE) / 2;
	const qrY = qrStartY - QR_SIZE;
	page.drawImage(qrImage, {x: qrX, y: qrY, width: QR_SIZE, height: QR_SIZE});

	writer.y = qrY - 7;
	if (canEncode(fonts.regular, sheet.qrCaption)) {
		const captionLines = wrapText(sheet.qrCaption, qrCaptionW, (v) => fonts.regular.widthOfTextAtSize(v, 6.9));
		for (const line of captionLines) {
			const lw = fonts.regular.widthOfTextAtSize(line, 6.9);
			page.drawText(line, {
				x: qrCardX + (qrCardWidth - lw) / 2,
				y: writer.y - 6.9,
				size: 6.9,
				font: fonts.regular,
				color: c.muted,
			});
			writer.y -= 6.9 * LINE_HEIGHT_RATIO;
		}
	} else {
		await writer.text(sheet.qrCaption, {
			size: 6.9,
			font: 'regular',
			color: c.muted,
			x: qrCardX + 9,
			width: qrCaptionW,
		});
	}

	writer.y = cardTop - rowCardHeight - 16;

	// ===== 4. Master Recovery Key Vault Box (Grouped Tiles!) =====
	const rawGroups = sheet.recoveryKey.split(/[-\s]+/).filter(Boolean);
	const useGroupedTiles = rawGroups.length >= 2 && rawGroups.length <= 16;
	const keyHeaderH = 24;
	const tilesPerRow = 4;
	const tileRows = useGroupedTiles ? Math.ceil(rawGroups.length / tilesPerRow) : 1;
	const tileH = 26;
	const tileGap = 7;
	const vaultBodyPad = 10;
	const vaultBodyH = useGroupedTiles
		? vaultBodyPad * 2 + tileRows * tileH + (tileRows - 1) * tileGap + 14
		: 62;
	const vaultTotalH = keyHeaderH + vaultBodyH;

	writer.ensureSpace(vaultTotalH);
	const vaultPage = writer.currentPage;
	const vaultTop = writer.y;

	// Vault outer box (dashed security frame)
	vaultPage.drawRectangle({
		x: MARGIN,
		y: vaultTop - vaultTotalH,
		width: CONTENT_WIDTH,
		height: vaultTotalH,
		color: c.surface,
		borderColor: c.obsidian,
		borderWidth: 1.5,
		borderDashArray: [5, 3],
	});
	// Dark header bar
	vaultPage.drawRectangle({
		x: MARGIN,
		y: vaultTop - keyHeaderH,
		width: CONTENT_WIDTH,
		height: keyHeaderH,
		color: c.obsidian,
	});
	vaultPage.drawText(sheet.keyLabel.toUpperCase(), {
		x: MARGIN + 14,
		y: vaultTop - 15.2,
		size: 8.2,
		font: fonts.bold,
		color: c.yellow,
	});
	const hintRight = 'KEEP SECRET  •  SINGLE USE ON RESET';
	const hintRightW = fonts.bold.widthOfTextAtSize(hintRight, 6.8);
	vaultPage.drawText(hintRight, {
		x: MARGIN + CONTENT_WIDTH - hintRightW - 14,
		y: vaultTop - 14.8,
		size: 6.8,
		font: fonts.bold,
		color: rgb(0.75, 0.77, 0.8),
	});

	if (useGroupedTiles) {
		const innerW = CONTENT_WIDTH - vaultBodyPad * 2;
		const tileW = (innerW - tileGap * (tilesPerRow - 1)) / tilesPerRow;
		for (let i = 0; i < rawGroups.length; i += 1) {
			const row = Math.floor(i / tilesPerRow);
			const col = i % tilesPerRow;
			const tx = MARGIN + vaultBodyPad + col * (tileW + tileGap);
			const ty = vaultTop - keyHeaderH - vaultBodyPad - (row + 1) * tileH - row * tileGap;
			vaultPage.drawRectangle({
				x: tx,
				y: ty,
				width: tileW,
				height: tileH,
				color: c.white,
				borderColor: c.border,
				borderWidth: 1,
			});
			const groupText = rawGroups[i];
			const fontSize = groupText.length > 6 ? 12 : 14.5;
			const tw = fonts.mono.widthOfTextAtSize(groupText, fontSize);
			vaultPage.drawText(groupText, {
				x: tx + (tileW - tw) / 2,
				y: ty + tileH / 2 - fontSize * 0.31,
				size: fontSize,
				font: fonts.mono,
				color: c.obsidian,
			});
		}
	} else {
		const maxFont = 15.5;
		const keyText = sheet.recoveryKey;
		const fitSize =
			fonts.mono.widthOfTextAtSize(keyText, maxFont) > CONTENT_WIDTH - 32
				? Math.max(9.5, (maxFont * (CONTENT_WIDTH - 32)) / fonts.mono.widthOfTextAtSize(keyText, maxFont))
				: maxFont;
		const kw = fonts.mono.widthOfTextAtSize(keyText, fitSize);
		vaultPage.drawText(keyText, {
			x: MARGIN + (CONTENT_WIDTH - kw) / 2,
			y: vaultTop - keyHeaderH - vaultBodyH / 2 + 4,
			size: fitSize,
			font: fonts.mono,
			color: c.obsidian,
		});
	}

	const keyFootnote = `Full formatted key: ${sheet.recoveryKey}`;
	const footSize = keyFootnote.length > 68 ? 6.8 : 7.4;
	const fnW = fonts.mono.widthOfTextAtSize(keyFootnote, footSize);
	vaultPage.drawText(keyFootnote, {
		x: MARGIN + (CONTENT_WIDTH - Math.min(fnW, CONTENT_WIDTH - 24)) / 2,
		y: vaultTop - vaultTotalH + 8.5,
		size: footSize,
		font: fonts.mono,
		color: c.muted,
	});

	writer.y = vaultTop - vaultTotalH - 18;

	// ===== 5. Numbered Recovery Steps =====
	writer.ensureSpace(34);
	writer.currentPage.drawText(sheet.stepsTitle.toUpperCase(), {
		x: MARGIN,
		y: writer.y - 9,
		size: 9,
		font: fonts.bold,
		color: c.obsidian,
	});
	writer.currentPage.drawLine({
		start: {x: MARGIN, y: writer.y - 14},
		end: {x: MARGIN + CONTENT_WIDTH, y: writer.y - 14},
		thickness: 1.5,
		color: c.yellow,
	});
	writer.y -= 22;

	for (const [index, step] of sheet.steps.entries()) {
		const stepH = Math.max(21, (await writer.measureTextHeight(step, 9.2, 'regular', CONTENT_WIDTH - 34, c.ink)) + 5);
		writer.ensureSpace(stepH);
		const stepPage = writer.currentPage;
		const badgeR = 8.5;
		const cx = MARGIN + badgeR;
		const cy = writer.y - badgeR;
		stepPage.drawCircle({
			x: cx,
			y: cy,
			size: badgeR,
			color: c.obsidian,
		});
		const numStr = String(index + 1);
		const nw = fonts.bold.widthOfTextAtSize(numStr, 8.2);
		stepPage.drawText(numStr, {
			x: cx - nw / 2,
			y: cy - 2.9,
			size: 8.2,
			font: fonts.bold,
			color: c.yellow,
		});
		const beforeTextY = writer.y;
		writer.y -= 2.5;
		await writer.text(step, {
			size: 9.2,
			font: 'regular',
			color: c.ink,
			x: MARGIN + 26,
			width: CONTENT_WIDTH - 26,
			after: 4,
		});
		writer.y = Math.min(writer.y, beforeTextY - stepH);
	}

	// ===== 6. Optional 2FA Backup Codes Vault =====
	if (sheet.backupCodes && sheet.backupCodes.codes.length > 0) {
		writer.y -= 10;
		const codes = sheet.backupCodes.codes;
		const rows = Math.ceil(codes.length / 2);
		const boxH = 38 + rows * 24 + 6;
		writer.ensureSpace(Math.min(boxH, 160));
		const cp = writer.currentPage;
		const bt = writer.y;
		cp.drawText(sheet.backupCodes.title.toUpperCase(), {
			x: MARGIN,
			y: bt - 9,
			size: 9,
			font: fonts.bold,
			color: c.obsidian,
		});
		cp.drawLine({
			start: {x: MARGIN, y: bt - 14},
			end: {x: MARGIN + CONTENT_WIDTH, y: bt - 14},
			thickness: 1.5,
			color: c.yellow,
		});
		writer.y = bt - 20;
		await writer.text(sheet.backupCodes.note, {
			size: 8.2,
			font: 'regular',
			color: c.muted,
			after: 6,
		});

		const colGap = 10;
		const colW = (CONTENT_WIDTH - colGap) / 2;
		for (let i = 0; i < codes.length; i += 2) {
			writer.ensureSpace(20);
			const p = writer.currentPage;
			const rowY = writer.y - 18;
			for (const [col, code] of codes.slice(i, i + 2).entries()) {
				const bx = MARGIN + col * (colW + colGap);
				p.drawRectangle({
					x: bx,
					y: rowY,
					width: colW,
					height: 18,
					color: c.surface,
					borderColor: c.border,
					borderWidth: 0.75,
				});
				// Printable checkbox square so users can tick off used codes
				p.drawRectangle({
					x: bx + 8,
					y: rowY + 5,
					width: 8,
					height: 8,
					color: c.white,
					borderColor: c.muted,
					borderWidth: 0.8,
				});
				p.drawText(code, {
					x: bx + 23,
					y: rowY + 5.6,
					size: 9.8,
					font: fonts.mono,
					color: c.obsidian,
				});
			}
			writer.y -= 21;
		}
	}

	// ===== 7. Offline Storage Security Checklist =====
	const checkItems = [
		'Store a digital copy inside a trusted password manager or encrypted vault.',
		'Keep a printed copy locked in a private, fire-safe location away from prying eyes.',
		'Delete unencrypted copies from shared computers, email drafts, or public cloud folders.',
	];
	const checklistH = 18 + checkItems.length * 13 + 5;
	if (writer.y - 10 - checklistH >= BOTTOM_SAFE_Y) {
		writer.y -= 10;
		const cp = writer.currentPage;
		const top = writer.y;
		cp.drawRectangle({
			x: MARGIN,
			y: top - checklistH,
			width: CONTENT_WIDTH,
			height: checklistH,
			color: c.surface,
			borderColor: c.border,
			borderWidth: 0.8,
		});
		cp.drawText('STORAGE CHECKLIST', {
			x: MARGIN + 12,
			y: top - 12,
			size: 7.4,
			font: fonts.bold,
			color: c.obsidian,
		});
		let cy = top - 25;
		for (const item of checkItems) {
			cp.drawRectangle({
				x: MARGIN + 12,
				y: cy - 1,
				width: 7.5,
				height: 7.5,
				color: c.white,
				borderColor: c.obsidian,
				borderWidth: 0.85,
			});
			cp.drawText(item, {
				x: MARGIN + 25,
				y: cy,
				size: 7.6,
				font: fonts.regular,
				color: c.muted,
			});
			cy -= 13;
		}
	}

	// ===== 8. Executive Footer on Every Page =====
	const totalPages = writer.pages.length;
	const issuedDate = new Date().toISOString().slice(0, 10);
	for (let i = 0; i < totalPages; i += 1) {
		const p = writer.pages[i];
		const lineY = MARGIN + 22;
		p.drawLine({
			start: {x: MARGIN, y: lineY},
			end: {x: PAGE_WIDTH - MARGIN, y: lineY},
			thickness: 0.75,
			color: c.border,
		});
		p.drawText(`${sheet.productName} Security  •  Confidential Recovery Kit`, {
			x: MARGIN,
			y: MARGIN + 9,
			size: 7.5,
			font: fonts.bold,
			color: c.muted,
		});
		const midText = `Generated ${issuedDate}`;
		const midW = fonts.regular.widthOfTextAtSize(midText, 7.5);
		p.drawText(midText, {
			x: PAGE_WIDTH / 2 - midW / 2,
			y: MARGIN + 9,
			size: 7.5,
			font: fonts.regular,
			color: c.subtle,
		});
		const pgText = `Page ${i + 1} of ${totalPages}`;
		const pgW = fonts.bold.widthOfTextAtSize(pgText, 7.5);
		p.drawText(pgText, {
			x: PAGE_WIDTH - MARGIN - pgW,
			y: MARGIN + 9,
			size: 7.5,
			font: fonts.bold,
			color: c.obsidian,
		});
	}

	return pdf.save();
}
