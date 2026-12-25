// SPDX-License-Identifier: AGPL-3.0-or-later

export interface YouTubeVideoInfo {
	videoId: string;
	startSeconds?: number;
	canonicalUrl: string;
	embedUrl: string;
	thumbnailUrl: string;
}

export type SocialVideoPlatform = 'youtube' | 'instagram' | 'x' | 'dailymotion' | 'vimeo';

export interface SocialVideoEmbedInfo {
	platform: SocialVideoPlatform;
	platformLabel: string;
	accentColor: string;
	id: string;
	canonicalUrl: string;
	embedUrl: string;
	thumbnailUrl: string | null;
	isVertical?: boolean;
	aspectRatio: string;
	note?: string;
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

const INSTAGRAM_HOSTS = new Set(['instagram.com', 'www.instagram.com', 'm.instagram.com']);
const X_HOSTS = new Set(['x.com', 'www.x.com', 'twitter.com', 'www.twitter.com', 'mobile.twitter.com']);
const DAILYMOTION_HOSTS = new Set(['dailymotion.com', 'www.dailymotion.com', 'dai.ly']);
const VIMEO_HOSTS = new Set(['vimeo.com', 'www.vimeo.com', 'player.vimeo.com']);

const VIDEO_ID_RE = /^[A-Za-z0-9_-]{11}$/;
const SHORTCODE_RE = /^[A-Za-z0-9_-]{5,32}$/;
const NUMERIC_ID_RE = /^\d{5,25}$/;
const DM_ID_RE = /^[A-Za-z0-9]{5,12}$/;
const URL_IN_TEXT_RE = /https?:\/\/[^\s<>()[\]"']+/gi;
const DIRECT_VIDEO_EXT_RE = /\.(?:mp4|mov|mkv|webm|m4v|ogg|ogv)(?:[?#].*)?$/i;
const VIDEO_FILENAME_EXT_RE = /\.(mp4|mov|mkv|webm|m4v|ogg|ogv)(?:[?#].*)?$/i;

function isSafeHttpUrl(rawUrl: string): URL | null {
	try {
		const parsed = new URL(rawUrl);
		if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
		if (parsed.username || parsed.password) return null;
		return parsed;
	} catch {
		return null;
	}
}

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
	const parsed = isSafeHttpUrl(rawUrl);
	if (!parsed) return null;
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

export function extractSocialVideoEmbedInfo(rawUrl: string): SocialVideoEmbedInfo | null {
	const parsed = isSafeHttpUrl(rawUrl);
	if (!parsed) return null;
	const host = parsed.hostname.toLowerCase();
	const parts = parsed.pathname.split('/').filter(Boolean);

	// YouTube (videos, Shorts, live)
	if (YOUTUBE_HOSTS.has(host)) {
		const yt = extractYouTubeVideoInfo(rawUrl);
		if (!yt) return null;
		const isShort = parts[0] === 'shorts';
		return {
			platform: 'youtube',
			platformLabel: isShort ? 'YouTube Shorts' : 'YouTube',
			accentColor: '#ff0033',
			id: yt.videoId,
			canonicalUrl: yt.canonicalUrl,
			embedUrl: yt.embedUrl,
			thumbnailUrl: yt.thumbnailUrl,
			isVertical: isShort,
			aspectRatio: isShort ? '9 / 16' : '16 / 9',
		};
	}

	// Instagram Reels & public posts (official embed endpoint)
	if (INSTAGRAM_HOSTS.has(host)) {
		const kind = parts[0];
		const shortcode = parts[1];
		if ((kind === 'reel' || kind === 'reels' || kind === 'p' || kind === 'tv') && shortcode && SHORTCODE_RE.test(shortcode)) {
			const embedKind = kind === 'reels' ? 'reel' : kind;
			return {
				platform: 'instagram',
				platformLabel: embedKind === 'reel' ? 'Instagram Reel' : 'Instagram',
				accentColor: '#e1306c',
				id: shortcode,
				canonicalUrl: `https://www.instagram.com/${embedKind}/${shortcode}/`,
				embedUrl: `https://www.instagram.com/${embedKind}/${shortcode}/embed/`,
				thumbnailUrl: null,
				isVertical: embedKind === 'reel',
				aspectRatio: embedKind === 'reel' ? '9 / 13' : '4 / 5',
				note: 'Official Instagram embed — private or restricted posts must be opened on Instagram.',
			};
		}
		return null;
	}

	// X / Twitter posts with official Tweet embed
	if (X_HOSTS.has(host)) {
		const statusIdx = parts.indexOf('status');
		const statusId = statusIdx >= 0 ? parts[statusIdx + 1] : null;
		if (statusId && NUMERIC_ID_RE.test(statusId)) {
			return {
				platform: 'x',
				platformLabel: 'X Post',
				accentColor: '#ffffff',
				id: statusId,
				canonicalUrl: `https://x.com/i/status/${statusId}`,
				embedUrl: `https://platform.twitter.com/embed/Tweet.html?id=${statusId}&dnt=true&theme=dark`,
				thumbnailUrl: null,
				aspectRatio: '16 / 11',
				note: 'Official X embed — protected or age-gated posts may require opening on X.',
			};
		}
		return null;
	}

	// Dailymotion videos
	if (DAILYMOTION_HOSTS.has(host)) {
		let videoId: string | null = null;
		if (host === 'dai.ly') {
			videoId = parts[0] ?? null;
		} else if (parts[0] === 'video') {
			videoId = parts[1]?.split('_')[0] ?? null;
		}
		if (videoId && DM_ID_RE.test(videoId)) {
			return {
				platform: 'dailymotion',
				platformLabel: 'Dailymotion',
				accentColor: '#00aaff',
				id: videoId,
				canonicalUrl: `https://www.dailymotion.com/video/${videoId}`,
				embedUrl: `https://www.dailymotion.com/embed/video/${videoId}?autoplay=1`,
				thumbnailUrl: `https://www.dailymotion.com/thumbnail/video/${videoId}`,
				aspectRatio: '16 / 9',
			};
		}
		return null;
	}

	// Vimeo videos
	if (VIMEO_HOSTS.has(host)) {
		const candidate = host === 'player.vimeo.com' && parts[0] === 'video' ? parts[1] : parts[0];
		if (candidate && NUMERIC_ID_RE.test(candidate)) {
			return {
				platform: 'vimeo',
				platformLabel: 'Vimeo',
				accentColor: '#1ab7ea',
				id: candidate,
				canonicalUrl: `https://vimeo.com/${candidate}`,
				embedUrl: `https://player.vimeo.com/video/${candidate}?autoplay=1&dnt=1`,
				thumbnailUrl: null,
				aspectRatio: '16 / 9',
			};
		}
		return null;
	}

	return null;
}

export function extractSocialVideoEmbedsFromText(text: string): Array<SocialVideoEmbedInfo> {
	if (!text) return [];
	const matches = text.match(URL_IN_TEXT_RE);
	if (!matches) return [];
	const seen = new Set<string>();
	const results: Array<SocialVideoEmbedInfo> = [];
	for (const raw of matches) {
		const cleaned = raw.replace(/[),.;!?]+$/, '');
		const info = extractSocialVideoEmbedInfo(cleaned);
		if (!info) continue;
		const key = `${info.platform}:${info.id}`;
		if (!seen.has(key)) {
			seen.add(key);
			results.push(info);
		}
	}
	return results;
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
	const parsed = isSafeHttpUrl(rawUrl);
	if (!parsed) return false;
	return DIRECT_VIDEO_EXT_RE.test(parsed.pathname + parsed.search);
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

export function checkBrowserVideoSupport(formatLabel: string, contentType?: string | null): {
	likelySupported: boolean;
	hint?: string;
} {
	if (typeof document === 'undefined') return {likelySupported: true};
	const v = document.createElement('video');
	const normalized = formatLabel.toUpperCase();
	const mimeCandidates: Record<string, string[]> = {
		MP4: ['video/mp4; codecs="avc1.42E01E, mp4a.40.2"', 'video/mp4'],
		M4V: ['video/mp4', 'video/x-m4v'],
		WEBM: ['video/webm; codecs="vp9, opus"', 'video/webm; codecs="vp8, vorbis"', 'video/webm'],
		OGG: ['video/ogg; codecs="theora, vorbis"', 'video/ogg'],
		OGV: ['video/ogg; codecs="theora, vorbis"', 'video/ogg'],
		MOV: ['video/quicktime', 'video/mp4'],
		MKV: ['video/x-matroska', 'video/webm'],
	};
	const tests = [...(contentType ? [contentType] : []), ...(mimeCandidates[normalized] ?? [])];
	for (const mime of tests) {
		const res = v.canPlayType(mime);
		if (res === 'probably' || res === 'maybe') {
			return {likelySupported: true};
		}
	}
	if (normalized === 'MKV' || normalized === 'MOV') {
		return {
			likelySupported: false,
			hint: `Your browser reports limited native support for ${normalized}. Convert to H.264 MP4 or WebM for universal playback, or download to open locally.`,
		};
	}
	return {likelySupported: tests.length === 0};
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
