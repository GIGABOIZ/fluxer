// SPDX-License-Identifier: AGPL-3.0-or-later

export interface YouTubeVideoInfo {
	videoId: string;
	startSeconds?: number;
	canonicalUrl: string;
	embedUrl: string;
	thumbnailUrl: string;
}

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
const DIRECT_VIDEO_EXT_RE = /\.(?:mp4|webm|mov|m4v|ogv)(?:[?#].*)?$/i;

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
	try {
		const parsed = new URL(rawUrl);
		if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
		return DIRECT_VIDEO_EXT_RE.test(parsed.pathname + parsed.search);
	} catch {
		return false;
	}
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
