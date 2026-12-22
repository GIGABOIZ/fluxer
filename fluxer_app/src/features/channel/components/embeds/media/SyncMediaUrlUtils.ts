// SPDX-License-Identifier: AGPL-3.0-or-later

export interface YouTubeVideoInfo {
	videoId: string;
	startSeconds?: number;
	canonicalUrl: string;
	embedUrl: string;
	thumbnailUrl: string;
}

export type VideoAspectPreset = 'auto' | '9:16' | '16:9' | '16:4';

const YOUTUBE_HOSTS = new Set([
	'youtube.com',
	'www.youtube.com',
	'm.youtube.com',
	'music.youtube.com',
	'youtu.be',
	'www.youtu.be',
	'youtube-nocookie.com',
	'www.youtube-nocookie.com',
]);

const VIDEO_ID_RE = /^[A-Za-z0-9_-]{11}$/;
const URL_IN_TEXT_RE = /https?:\/\/[^\s<>()[\]"']+/gi;
const DIRECT_VIDEO_EXT_RE = /\.(?:mp4|mov|mkv|webm|m4v|ogv)(?:[?#].*)?$/i;
const VIDEO_FILENAME_EXT_RE = /\.(mp4|mov|mkv|webm|m4v|ogv)(?:[?#].*)?$/i;

function parseYouTubeTimeParam(raw: string | null): number | undefined {
	if (!raw) return undefined;
	if (/^\d+$/.test(raw)) {
		const n = Number.parseInt(raw, 10);
		return n > 0 ? n : undefined;
	}
	const match = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/i.exec(raw.trim());
	if (!match) return undefined;
	const hours = match[1] ? Number.parseInt(match[1], 10) : 0;
	const minutes = match[2] ? Number.parseInt(match[2], 10) : 0;
	const seconds = match[3] ? Number.parseInt(match[3], 10) : 0;
	const total = hours * 3600 + minutes * 60 + seconds;
	return total > 0 ? total : undefined;
}

export function extractYouTubeVideoInfo(rawUrl: string): YouTubeVideoInfo | null {
	let parsed: URL;
	try {
		parsed = new URL(rawUrl);
	} catch {
		return null;
	}
	if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
	const host = parsed.hostname.toLowerCase();
	if (!YOUTUBE_HOSTS.has(host)) return null;

	let videoId: string | null = null;
	const parts = parsed.pathname.split('/').filter(Boolean);
	if (host === 'youtu.be' || host === 'www.youtu.be') {
		videoId = parts[0] ?? null;
	} else if (parts[0] === 'watch') {
		videoId = parsed.searchParams.get('v');
	} else if (parts[0] === 'shorts' || parts[0] === 'live' || parts[0] === 'embed' || parts[0] === 'v') {
		videoId = parts[1] ?? null;
	} else {
		videoId = parsed.searchParams.get('v');
	}

	if (!videoId || !VIDEO_ID_RE.test(videoId)) {
		return null;
	}

	const startSeconds =
		parseYouTubeTimeParam(parsed.searchParams.get('t')) ?? parseYouTubeTimeParam(parsed.searchParams.get('start'));
	const embedParams = new URLSearchParams({
		autoplay: '1',
		rel: '0',
		modestbranding: '1',
		playsinline: '1',
	});
	if (startSeconds != null) {
		embedParams.set('start', String(startSeconds));
	}

	return {
		videoId,
		startSeconds,
		canonicalUrl: `https://www.youtube.com/watch?v=${videoId}${startSeconds ? `&t=${startSeconds}s` : ''}`,
		embedUrl: `https://www.youtube-nocookie.com/embed/${videoId}?${embedParams.toString()}`,
		thumbnailUrl: `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
	};
}

export function extractYouTubeUrlsFromText(text: string): Array<YouTubeVideoInfo> {
	if (!text) return [];
	const matches = text.match(URL_IN_TEXT_RE);
	if (!matches) return [];
	const seenIds = new Set<string>();
	const results: Array<YouTubeVideoInfo> = [];
	for (const raw of matches) {
		const cleaned = raw.replace(/[),.;!?]+$/, '');
		const info = extractYouTubeVideoInfo(cleaned);
		if (info && !seenIds.has(info.videoId)) {
			seenIds.add(info.videoId);
			results.push(info);
		}
	}
	return results;
}

export function isDirectVideoUrl(rawUrl: string): boolean {
	if (!rawUrl || typeof rawUrl !== 'string') return false;
	try {
		const parsed = new URL(rawUrl);
		if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
		return DIRECT_VIDEO_EXT_RE.test(parsed.pathname + parsed.search);
	} catch {
		return false;
	}
}

export function isVideoFilenameOrUrl(value?: string | null): boolean {
	if (!value || typeof value !== 'string') return false;
	return VIDEO_FILENAME_EXT_RE.test(value.trim());
}

export function getVideoFormatLabel(src?: string | null, filename?: string | null, contentType?: string | null): string {
	const fromName = filename ? VIDEO_FILENAME_EXT_RE.exec(filename.trim())?.[1] : undefined;
	if (fromName) return fromName.toUpperCase();
	if (src) {
		try {
			const parsed = new URL(src, 'https://placeholder.local');
			const fromPath = VIDEO_FILENAME_EXT_RE.exec(parsed.pathname)?.[1];
			if (fromPath) return fromPath.toUpperCase();
		} catch {
			const fromRaw = VIDEO_FILENAME_EXT_RE.exec(src)?.[1];
			if (fromRaw) return fromRaw.toUpperCase();
		}
	}
	const mime = (contentType || '').toLowerCase();
	if (mime.includes('matroska') || mime.includes('mkv')) return 'MKV';
	if (mime.includes('quicktime')) return 'MOV';
	if (mime.includes('webm')) return 'WEBM';
	if (mime.includes('mp4') || mime.includes('m4v')) return 'MP4';
	if (mime.includes('ogg')) return 'OGV';
	return 'VIDEO';
}

export function isPlayableVideoAttachment(attachment: {
	filename?: string | null;
	title?: string | null;
	url?: string | null;
	content_type?: string | null;
}): boolean {
	const mime = (attachment.content_type || '').toLowerCase();
	if (mime.startsWith('video/')) return true;
	return (
		isVideoFilenameOrUrl(attachment.filename) ||
		isVideoFilenameOrUrl(attachment.title) ||
		isVideoFilenameOrUrl(attachment.url)
	);
}

export function extractDirectVideoUrlsFromText(text: string): Array<string> {
	if (!text) return [];
	const matches = text.match(URL_IN_TEXT_RE);
	if (!matches) return [];
	const seen = new Set<string>();
	const results: Array<string> = [];
	for (const raw of matches) {
		const cleaned = raw.replace(/[),.;!?]+$/, '');
		if (isDirectVideoUrl(cleaned) && !seen.has(cleaned)) {
			seen.add(cleaned);
			results.push(cleaned);
		}
	}
	return results;
}

export function detectAspectRatioPreset(width: number, height: number): Exclude<VideoAspectPreset, 'auto'> {
	if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
		return '16:9';
	}
	const ratio = width / height;
	if (ratio <= 0.78) return '9:16';
	if (ratio >= 2.8) return '16:4';
	return '16:9';
}

export function getAspectRatioCssValue(
	preset: VideoAspectPreset,
	naturalWidth: number,
	naturalHeight: number,
): string {
	if (preset === '9:16') return '9 / 16';
	if (preset === '16:4') return '16 / 4';
	if (preset === '16:9') return '16 / 9';
	if (Number.isFinite(naturalWidth) && Number.isFinite(naturalHeight) && naturalWidth > 0 && naturalHeight > 0) {
		const ratio = naturalWidth / naturalHeight;
		// Clamp extreme ratios so the inline frame never collapses or blows up layout height.
		const clamped = Math.min(4.2, Math.max(0.45, ratio));
		return String(clamped);
	}
	return '16 / 9';
}

export function formatVideoTime(seconds: number): string {
	if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
	const total = Math.floor(seconds);
	const hrs = Math.floor(total / 3600);
	const mins = Math.floor((total % 3600) / 60);
	const secs = total % 60;
	if (hrs > 0) {
		return `${hrs}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
	}
	return `${mins}:${String(secs).padStart(2, '0')}`;
}
