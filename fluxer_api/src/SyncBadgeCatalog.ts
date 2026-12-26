// SPDX-License-Identifier: AGPL-3.0-or-later

export type SyncBadgeCategory = 'Core' | 'VIP & Support' | 'Dev & Tech' | 'Creative' | 'Gaming' | 'Special';

export interface SyncBadgeDefinition {
	id: string;
	position: number;
	slug: string;
	name: string;
	description: string;
	category: SyncBadgeCategory;
	asset: string;
	color: string;
	svg: string;
}

export interface SyncTierLimits {
	maxUploadSizeMB: number;
	maxGuilds: number;
	maxMessageLength: number;
	maxBioLength: number;
	maxCustomBadgesPerUser: number;
	maxPinnedMessages: number;
	customEmojiLimit: number;
	voiceBitrateKbps: number;
	maxScreenShareRes: '720p' | '1080p' | '1440p' | '4k';
	allowAnimatedAvatars: boolean;
	allowPunkTheme: boolean;
}

export interface SyncLimitsConfig {
	free: SyncTierLimits;
	premium: SyncTierLimits;
	updatedAt?: string;
	updatedBy?: string;
}

export type SyncUserLimitOverrides = Partial<SyncTierLimits>;

export const DEFAULT_SYNC_TIER_LIMITS: SyncLimitsConfig = {
	free: {
		maxUploadSizeMB: 25,
		maxGuilds: 100,
		maxMessageLength: 2000,
		maxBioLength: 190,
		maxCustomBadgesPerUser: 8,
		maxPinnedMessages: 50,
		customEmojiLimit: 50,
		voiceBitrateKbps: 96,
		maxScreenShareRes: '720p',
		allowAnimatedAvatars: true,
		allowPunkTheme: false,
	},
	premium: {
		maxUploadSizeMB: 500,
		maxGuilds: 200,
		maxMessageLength: 4000,
		maxBioLength: 500,
		maxCustomBadgesPerUser: 40,
		maxPinnedMessages: 250,
		customEmojiLimit: 500,
		voiceBitrateKbps: 384,
		maxScreenShareRes: '4k',
		allowAnimatedAvatars: true,
		allowPunkTheme: true,
	},
};

type RimAlloy = 'gold' | 'silver' | 'platinum' | 'rosegold' | 'bronze' | 'chrome' | 'titanium' | 'obsidianGold';

const RIM_PALETTES: Record<RimAlloy, [string, string, string, string]> = {
	gold: ['#FFF9C4', '#FACC15', '#B45309', '#451A03'],
	silver: ['#FFFFFF', '#CBD5E1', '#64748B', '#1E293B'],
	platinum: ['#F8FAFC', '#E2E8F0', '#94A3B8', '#334155'],
	rosegold: ['#FFE4E6', '#F4A2A8', '#BE5166', '#4C0519'],
	bronze: ['#FDE68A', '#D97706', '#92400E', '#2A1205'],
	chrome: ['#F1F5F9', '#64748B', '#1E293B', '#475569'],
	titanium: ['#CBD5E1', '#475569', '#0F172A', '#334155'],
	obsidianGold: ['#FEF08A', '#EAB308', '#3F3F46', '#09090B'],
};

function rimGradientDef(id: string, alloy: RimAlloy): string {
	const [s0, s1, s2, s3] = RIM_PALETTES[alloy];
	return (
		`<linearGradient id="${id}_rim" x1="2" y1="1" x2="22" y2="23" gradientUnits="userSpaceOnUse">` +
		`<stop offset="0%" stop-color="${s0}"/>` +
		`<stop offset="32%" stop-color="${s1}"/>` +
		`<stop offset="68%" stop-color="${s2}"/>` +
		`<stop offset="100%" stop-color="${s3}"/>` +
		`</linearGradient>`
	);
}

function enamelDefs(id: string, c1: string, c2: string, alloy: RimAlloy): string {
	return (
		`<defs>` +
		rimGradientDef(id, alloy) +
		`<radialGradient id="${id}_face" cx="35%" cy="28%" r="78%" gradientUnits="objectBoundingBox">` +
		`<stop offset="0%" stop-color="${c1}"/>` +
		`<stop offset="72%" stop-color="${c2}"/>` +
		`<stop offset="100%" stop-color="#050608" stop-opacity="0.92"/>` +
		`</radialGradient>` +
		`<linearGradient id="${id}_enamel" x1="4" y1="3" x2="20" y2="21" gradientUnits="userSpaceOnUse">` +
		`<stop offset="0%" stop-color="${c1}"/>` +
		`<stop offset="58%" stop-color="${c2}"/>` +
		`<stop offset="100%" stop-color="${c2}" stop-opacity="0.88"/>` +
		`</linearGradient>` +
		`<linearGradient id="${id}_sheen" x1="3" y1="2" x2="15" y2="14" gradientUnits="userSpaceOnUse">` +
		`<stop offset="0%" stop-color="#FFFFFF" stop-opacity="0.52"/>` +
		`<stop offset="55%" stop-color="#FFFFFF" stop-opacity="0.14"/>` +
		`<stop offset="100%" stop-color="#FFFFFF" stop-opacity="0"/>` +
		`</linearGradient>` +
		`<linearGradient id="${id}_shade" x1="12" y1="12" x2="12" y2="22" gradientUnits="userSpaceOnUse">` +
		`<stop offset="0%" stop-color="#000000" stop-opacity="0"/>` +
		`<stop offset="100%" stop-color="#000000" stop-opacity="0.34"/>` +
		`</linearGradient>` +
		`</defs>`
	);
}

function defaultAlloyForStroke(stroke: string, c1: string): RimAlloy {
	const s = stroke.toLowerCase();
	const k = c1.toLowerCase();
	if (s === '#fbbf24' || k === '#fde047' || k === '#fef08a' || k === '#ffe600') return 'gold';
	if (s === '#000000') return 'obsidianGold';
	if (s === '#6366f1') return 'chrome';
	if (k === '#fda4af' || k === '#fdba74' || k === '#f9a8d4' || k === '#f472b6') return 'rosegold';
	if (k === '#fcd34d') return 'bronze';
	if (k === '#475569' || k === '#312e81' || k === '#18181b') return 'titanium';
	if (k === '#f8fafc') return 'platinum';
	return 'silver';
}

function raisedEmblem(inner: string): string {
	// Subtle dark recessed cast offset creates physical stamped pin relief even at 16px
	const shadowLayer = inner
		.replace(/fill="(?!none)[^"]+"/g, 'fill="#000000"')
		.replace(/stroke="(?!none)[^"]+"/g, 'stroke="#000000"');
	return `<g transform="translate(0,0.65)" opacity="0.38">${shadowLayer}</g><g>${inner}</g>`;
}

function sealBadge(id: string, c1: string, c2: string, inner: string, stroke = 'none', alloy?: RimAlloy): string {
	const rim = alloy ?? defaultAlloyForStroke(stroke, c1);
	return (
		`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none">` +
		enamelDefs(id, c1, c2, rim) +
		// Outer drop rim + machined metallic squircle bezel
		`<rect x="1.2" y="1.5" width="21.6" height="21.6" rx="6.5" fill="#000000" fill-opacity="0.45"/>` +
		`<rect x="1.2" y="1.0" width="21.6" height="21.6" rx="6.5" fill="url(#${id}_rim)" stroke="#0A0A0D" stroke-width="0.65"/>` +
		// Inner chamfer recess
		`<rect x="2.8" y="2.6" width="18.4" height="18.4" rx="5.1" fill="#07080B" fill-opacity="0.72"/>` +
		// Enamel well plate
		`<rect x="3.2" y="3.0" width="17.6" height="17.6" rx="4.7" fill="url(#${id}_enamel)"/>` +
		`<rect x="3.2" y="3.0" width="17.6" height="17.6" rx="4.7" fill="url(#${id}_shade)"/>` +
		// Micro rivets at bezel corners for collectible hardware feel
		`<circle cx="3.3" cy="3.1" r="0.55" fill="#FFFFFF" fill-opacity="0.55"/>` +
		`<circle cx="20.7" cy="3.1" r="0.55" fill="#FFFFFF" fill-opacity="0.42"/>` +
		`<circle cx="3.3" cy="20.5" r="0.55" fill="#FFFFFF" fill-opacity="0.28"/>` +
		`<circle cx="20.7" cy="20.5" r="0.55" fill="#000000" fill-opacity="0.4"/>` +
		// Engraved inner hairline
		`<rect x="3.7" y="3.5" width="16.6" height="16.6" rx="4.2" stroke="#FFFFFF" stroke-opacity="0.28" stroke-width="0.5"/>` +
		// Top-left glass specular crescent
		`<path d="M4.2 8.8V7.2A3.2 3.2 0 0 1 7.4 4H16.6A3.2 3.2 0 0 1 19.7 6.5C15.5 5.8 9.2 6.8 4.2 11.4Z" fill="url(#${id}_sheen)"/>` +
		raisedEmblem(inner) +
		`</svg>`
	);
}

function circleBadge(id: string, c1: string, c2: string, inner: string, stroke = 'none', alloy?: RimAlloy): string {
	const rim = alloy ?? defaultAlloyForStroke(stroke, c1);
	return (
		`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none">` +
		enamelDefs(id, c1, c2, rim) +
		// Cast contact shadow
		`<circle cx="12" cy="12.55" r="10.7" fill="#000000" fill-opacity="0.45"/>` +
		// Die-struck metallic coin bezel
		`<circle cx="12" cy="11.9" r="10.7" fill="url(#${id}_rim)" stroke="#0A0A0D" stroke-width="0.65"/>` +
		// Subtle milled coin-edge engraving
		`<circle cx="12" cy="11.9" r="9.75" stroke="#000000" stroke-opacity="0.28" stroke-width="0.55" stroke-dasharray="1.1 1.25"/>` +
		// Recessed inner well
		`<circle cx="12" cy="11.9" r="8.85" fill="#07080B" fill-opacity="0.72"/>` +
		`<circle cx="12" cy="11.9" r="8.35" fill="url(#${id}_enamel)"/>` +
		`<circle cx="12" cy="11.9" r="8.35" fill="url(#${id}_shade)"/>` +
		// Inner engraved bevel highlight
		`<circle cx="12" cy="11.9" r="7.85" stroke="#FFFFFF" stroke-opacity="0.28" stroke-width="0.48"/>` +
		// Curved glass lacquer highlight (upper-left arc)
		`<path d="M5.1 9.6A7.6 7.6 0 0 1 17.8 6.4C14.3 5.9 9.5 6.8 5.1 11.4Z" fill="url(#${id}_sheen)"/>` +
		raisedEmblem(inner) +
		`</svg>`
	);
}

function hexBadge(id: string, c1: string, c2: string, inner: string, stroke = 'none', alloy?: RimAlloy): string {
	const rim = alloy ?? defaultAlloyForStroke(stroke, c1);
	return (
		`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none">` +
		enamelDefs(id, c1, c2, rim) +
		// Cast drop shadow
		`<path d="M12 1.85L21.35 7.25V17.45L12 22.85L2.65 17.45V7.25L12 1.85Z" fill="#000000" fill-opacity="0.46" stroke-linejoin="round"/>` +
		// Outer chamfered metallic hexagon rim
		`<path d="M12 1.2L21.35 6.6V16.8L12 22.2L2.65 16.8V6.6L12 1.2Z" fill="url(#${id}_rim)" stroke="#0A0A0D" stroke-width="0.65" stroke-linejoin="round"/>` +
		// Subtle top facet bevels
		`<path d="M12 1.2L21.35 6.6L19.45 7.7L12 3.4L4.55 7.7L2.65 6.6L12 1.2Z" fill="#FFFFFF" fill-opacity="0.32"/>` +
		// Recessed dark channel + enamel face
		`<path d="M12 3.05L19.7 7.5V15.9L12 20.35L4.3 15.9V7.5L12 3.05Z" fill="#07080B" fill-opacity="0.72" stroke-linejoin="round"/>` +
		`<path d="M12 3.55L19.25 7.75V15.65L12 19.85L4.75 15.65V7.75L12 3.55Z" fill="url(#${id}_enamel)" stroke-linejoin="round"/>` +
		`<path d="M12 3.55L19.25 7.75V15.65L12 19.85L4.75 15.65V7.75L12 3.55Z" fill="url(#${id}_shade)" stroke-linejoin="round"/>` +
		// Engraved inner hex hairline
		`<path d="M12 4.2L18.65 8.05V15.35L12 19.2L5.35 15.35V8.05L12 4.2Z" stroke="#FFFFFF" stroke-opacity="0.3" stroke-width="0.48" stroke-linejoin="round"/>` +
		// Faceted specular sheen across upper-left facets
		`<path d="M12 3.55L19.25 7.75L19.25 8.45C14.8 7.5 9.2 8.7 4.75 12.1V7.75L12 3.55Z" fill="url(#${id}_sheen)"/>` +
		raisedEmblem(inner) +
		`</svg>`
	);
}

function shieldBadge(id: string, c1: string, c2: string, inner: string, stroke = 'none', alloy?: RimAlloy): string {
	const rim = alloy ?? defaultAlloyForStroke(stroke, c1);
	return (
		`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none">` +
		enamelDefs(id, c1, c2, rim) +
		// Cast drop shadow
		`<path d="M12 1.8L21 5.4V11.95C21 17.55 17.2 21.45 12 23.1C6.8 21.45 3 17.55 3 11.95V5.4L12 1.8Z" fill="#000000" fill-opacity="0.46" stroke-linejoin="round"/>` +
		// Outer metallic armored shield bezel
		`<path d="M12 1.2L21 4.8V11.35C21 16.95 17.2 20.85 12 22.5C6.8 20.85 3 16.95 3 11.35V4.8L12 1.2Z" fill="url(#${id}_rim)" stroke="#0A0A0D" stroke-width="0.65" stroke-linejoin="round"/>` +
		// Inner dark recess + enamel inlay
		`<path d="M12 2.95L19.45 5.95V11.3C19.45 16.05 16.28 19.35 12 20.8C7.72 19.35 4.55 16.05 4.55 11.3V5.95L12 2.95Z" fill="#07080B" fill-opacity="0.74" stroke-linejoin="round"/>` +
		`<path d="M12 3.4L19.0 6.22V11.25C19.0 15.72 16.0 18.85 12 20.22C8.0 18.85 5.0 15.72 5.0 11.25V6.22L12 3.4Z" fill="url(#${id}_enamel)" stroke-linejoin="round"/>` +
		`<path d="M12 3.4L19.0 6.22V11.25C19.0 15.72 16.0 18.85 12 20.22C8.0 18.85 5.0 15.72 5.0 11.25V6.22L12 3.4Z" fill="url(#${id}_shade)" stroke-linejoin="round"/>` +
		// Heraldic center split ridge (subtle brushed satin plane difference)
		`<path d="M12 3.4L5.0 6.22V11.25C5.0 15.72 8.0 18.85 12 20.22V3.4Z" fill="#FFFFFF" fill-opacity="0.1"/>` +
		// Engraved inner hairline
		`<path d="M12 4.1L18.3 6.65V11.2C18.3 15.25 15.6 18.12 12 19.42C8.4 18.12 5.7 15.25 5.7 11.2V6.65L12 4.1Z" stroke="#FFFFFF" stroke-opacity="0.3" stroke-width="0.46" stroke-linejoin="round"/>` +
		// Specular glass sweep
		`<path d="M12 3.4L19.0 6.22V7.2C14.8 6.8 9.2 8.3 5.0 11.9V6.22L12 3.4Z" fill="url(#${id}_sheen)"/>` +
		raisedEmblem(inner) +
		`</svg>`
	);
}

export const VERIFIED_BADGE_ID = 900000000000000001n;
export const FOUNDER_BADGE_ID = 900000000000000002n;

export const SYNC_BADGE_CATALOG: ReadonlyArray<SyncBadgeDefinition> = [
	// ===== CORE / AUTHORITY (8) =====
	{
		id: '900000000000000002',
		position: 1,
		slug: 'founder',
		name: 'Founder',
		description: 'Founder of SYNC',
		category: 'Core',
		asset: 'badges/founder.webp',
		color: '#FFB800',
		svg:
			'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none">' +
			'<defs>' +
			'<linearGradient id="fg_rim" x1="1" y1="1" x2="23" y2="23" gradientUnits="userSpaceOnUse">' +
			'<stop offset="0%" stop-color="#FFFDE7"/><stop offset="28%" stop-color="#FFE600"/><stop offset="68%" stop-color="#D97706"/><stop offset="100%" stop-color="#451A03"/>' +
			'</linearGradient>' +
			'<radialGradient id="fg_enamel" cx="38%" cy="30%" r="72%">' +
			'<stop offset="0%" stop-color="#27272A"/><stop offset="65%" stop-color="#0C0C0E"/><stop offset="100%" stop-color="#000000"/>' +
			'</radialGradient>' +
			'<linearGradient id="fg_crown" x1="5" y1="6" x2="19" y2="18" gradientUnits="userSpaceOnUse">' +
			'<stop offset="0%" stop-color="#FFFBEB"/><stop offset="40%" stop-color="#FFE600"/><stop offset="100%" stop-color="#B45309"/>' +
			'</linearGradient>' +
			'<linearGradient id="fg_sheen" x1="4" y1="3" x2="15" y2="13" gradientUnits="userSpaceOnUse">' +
			'<stop offset="0%" stop-color="#FFFFFF" stop-opacity="0.55"/><stop offset="100%" stop-color="#FFFFFF" stop-opacity="0"/>' +
			'</linearGradient>' +
			'</defs>' +
			'<path d="M12 1.6L15.1 4.4L19.4 3.8L20.3 8.0L23.2 11.3L21.3 15.3L22.1 19.6L17.9 20.9L15 23.6L12 22.1L9 23.6L6.1 20.9L1.9 19.6L2.7 15.3L0.8 11.3L3.7 8.0L4.6 3.8L8.9 4.4L12 1.6Z" fill="#000000" fill-opacity="0.48"/>' +
			'<path d="M12 1.0L15.1 3.8L19.4 3.2L20.3 7.4L23.2 10.7L21.3 14.7L22.1 19.0L17.9 20.3L15 23.0L12 21.5L9 23.0L6.1 20.3L1.9 19.0L2.7 14.7L0.8 10.7L3.7 7.4L4.6 3.2L8.9 3.8L12 1.0Z" fill="url(#fg_rim)" stroke="#09090B" stroke-width="0.65" stroke-linejoin="round"/>' +
			'<circle cx="12" cy="12" r="8.4" fill="url(#fg_enamel)" stroke="#FDE047" stroke-opacity="0.72" stroke-width="0.75"/>' +
			'<circle cx="12" cy="12" r="7.5" stroke="#FFFFFF" stroke-opacity="0.14" stroke-width="0.4"/>' +
			'<path d="M5.4 9.6A7.2 7.2 0 0 1 17.5 6.8C13.8 6.4 9.2 7.4 5.4 11.2Z" fill="url(#fg_sheen)"/>' +
			'<path d="M6.6 16.0L5.8 9.6L9.5 12.1L12 7.1L14.5 12.1L18.2 9.6L17.4 16.0H6.6Z" fill="#000000" fill-opacity="0.55" transform="translate(0,0.6)"/>' +
			'<path d="M6.6 16.0L5.8 9.6L9.5 12.1L12 7.1L14.5 12.1L18.2 9.6L17.4 16.0H6.6Z" fill="url(#fg_crown)" stroke="#451A03" stroke-width="0.65" stroke-linejoin="round"/>' +
			'<circle cx="12" cy="7.2" r="0.95" fill="#FFFBEB"/>' +
			'<rect x="7.0" y="16.45" width="10.0" height="1.55" rx="0.75" fill="url(#fg_crown)" stroke="#451A03" stroke-width="0.55"/>' +
			'<circle cx="12" cy="14.0" r="0.85" fill="#FFFFFF" fill-opacity="0.9"/>' +
			'</svg>',
	},
	{
		id: '900000000000000001',
		position: 2,
		slug: 'verified',
		name: 'Verified',
		description: 'Verified SYNC account',
		category: 'Core',
		asset: 'badges/verified.webp',
		color: '#0095F6',
		svg:
			'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none">' +
			'<defs>' +
			'<linearGradient id="vf_rim" x1="2" y1="1" x2="22" y2="23" gradientUnits="userSpaceOnUse">' +
			'<stop offset="0%" stop-color="#FFFFFF"/><stop offset="35%" stop-color="#CBD5E1"/><stop offset="72%" stop-color="#64748B"/><stop offset="100%" stop-color="#1E293B"/>' +
			'</linearGradient>' +
			'<linearGradient id="vf_enamel" x1="3" y1="2" x2="21" y2="22" gradientUnits="userSpaceOnUse">' +
			'<stop offset="0%" stop-color="#38BDF8"/><stop offset="48%" stop-color="#0284C7"/><stop offset="100%" stop-color="#1E3A8A"/>' +
			'</linearGradient>' +
			'<linearGradient id="vf_sheen" x1="4" y1="3" x2="15" y2="12" gradientUnits="userSpaceOnUse">' +
			'<stop offset="0%" stop-color="#FFFFFF" stop-opacity="0.55"/><stop offset="100%" stop-color="#FFFFFF" stop-opacity="0"/>' +
			'</linearGradient>' +
			'</defs>' +
			'<path d="M8.58 4.23 A3.72 3.72 0 0 1 15.42 4.23 A3.72 3.72 0 0 1 20.27 9.08 A3.72 3.72 0 0 1 20.27 15.92 A3.72 3.72 0 0 1 15.42 20.77 A3.72 3.72 0 0 1 8.58 20.77 A3.72 3.72 0 0 1 3.73 15.92 A3.72 3.72 0 0 1 3.73 9.08 A3.72 3.72 0 0 1 8.58 4.23 Z" fill="#000000" fill-opacity="0.44"/>' +
			'<path d="M8.58 3.63 A3.72 3.72 0 0 1 15.42 3.63 A3.72 3.72 0 0 1 20.27 8.48 A3.72 3.72 0 0 1 20.27 15.32 A3.72 3.72 0 0 1 15.42 20.17 A3.72 3.72 0 0 1 8.58 20.17 A3.72 3.72 0 0 1 3.73 15.32 A3.72 3.72 0 0 1 3.73 8.48 A3.72 3.72 0 0 1 8.58 3.63 Z" fill="url(#vf_rim)" stroke="#0F172A" stroke-width="0.6"/>' +
			'<circle cx="12" cy="11.9" r="7.9" fill="url(#vf_enamel)" stroke="#E0F2FE" stroke-opacity="0.65" stroke-width="0.55"/>' +
			'<path d="M5.4 9.5A7.2 7.2 0 0 1 17.5 6.8C13.8 6.4 9.4 7.4 5.4 11.2Z" fill="url(#vf_sheen)"/>' +
			'<path d="M8.2 12.8L10.8 15.4L16.1 9.6" stroke="#0C2461" stroke-opacity="0.5" stroke-width="3.0" stroke-linecap="round" stroke-linejoin="round" transform="translate(0,0.6)"/>' +
			'<path d="M8.2 12.8L10.8 15.4L16.1 9.6" stroke="#FFFFFF" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/>' +
			'</svg>',
	},
	{
		id: '900000000000000003',
		position: 3,
		slug: 'co_founder',
		name: 'Co-Founder',
		description: 'Co-founder and founding executive of SYNC',
		category: 'Core',
		asset: 'badges/co_founder.webp',
		color: '#F472B6',
		svg: hexBadge(
			'b3',
			'#FDA4AF',
			'#BE123C',
			'<path d="M12 6.2L16.8 11.4L12 17.8L7.2 11.4L12 6.2Z" fill="#FFF1F2" stroke="#881337" stroke-width="0.8"/><path d="M7.5 11.4H16.5" stroke="#FB7185" stroke-width="1"/>',
		),
	},
	{
		id: '900000000000000004',
		position: 4,
		slug: 'core_staff',
		name: 'Core Staff',
		description: 'Official SYNC Staff team member',
		category: 'Core',
		asset: 'badges/core_staff.webp',
		color: '#6366F1',
		svg: shieldBadge(
			'b4',
			'#818CF8',
			'#4338CA',
			'<path d="M13.2 5.8L7.8 13H12L10.8 18.2L16.2 11H12L13.2 5.8Z" fill="#FFFFFF"/>',
		),
	},
	{
		id: '900000000000000005',
		position: 5,
		slug: 'admin',
		name: 'Administrator',
		description: 'SYNC platform administrator',
		category: 'Core',
		asset: 'badges/admin.webp',
		color: '#A855F7',
		svg: hexBadge(
			'b5',
			'#C084FC',
			'#6D28D9',
			'<path d="M12 6L13.8 10.1L18.2 10.5L14.9 13.4L15.9 17.8L12 15.4L8.1 17.8L9.1 13.4L5.8 10.5L10.2 10.1L12 6Z" fill="#FFFFFF"/>',
		),
	},
	{
		id: '900000000000000006',
		position: 6,
		slug: 'moderator',
		name: 'Moderator',
		description: 'Trusted community moderator',
		category: 'Core',
		asset: 'badges/moderator.webp',
		color: '#10B981',
		svg: shieldBadge(
			'b6',
			'#34D399',
			'#047857',
			'<path d="M8.5 12L10.9 14.4L15.8 9.2" stroke="#FFFFFF" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/>',
		),
	},
	{
		id: '900000000000000007',
		position: 7,
		slug: 'bug_hunter',
		name: 'Bug Hunter',
		description: 'Discovered and reported critical bugs',
		category: 'Core',
		asset: 'badges/bug_hunter.webp',
		color: '#F59E0B',
		svg: circleBadge(
			'b7',
			'#FCD34D',
			'#B45309',
			'<ellipse cx="12" cy="13" rx="4.2" ry="5" fill="#18181B"/><circle cx="12" cy="7.5" r="2.2" fill="#18181B"/><path d="M7.5 10L5.5 8.5M16.5 10L18.5 8.5M7 13H4.8M17 13H19.2M7.5 16L5.5 17.5M16.5 16L18.5 17.5" stroke="#18181B" stroke-width="1.4" stroke-linecap="round"/>',
		),
	},
	{
		id: '900000000000000008',
		position: 8,
		slug: 'security_sentinel',
		name: 'Security Sentinel',
		description: 'Helped harden SYNC security and encryption',
		category: 'Core',
		asset: 'badges/security_sentinel.webp',
		color: '#06B6D4',
		svg: shieldBadge(
			'b8',
			'#22D3EE',
			'#0E7490',
			'<rect x="8.5" y="11" width="7" height="5.5" rx="1.2" fill="#FFFFFF"/><path d="M9.8 11V9.2A2.2 2.2 0 0 1 14.2 9.2V11" stroke="#FFFFFF" stroke-width="1.6"/>',
		),
	},

	// ===== VIP & SUPPORT (8) =====
	{
		id: '900000000000000009',
		position: 9,
		slug: 'early_supporter',
		name: 'Early Supporter',
		description: 'Supported SYNC from the very beginning',
		category: 'VIP & Support',
		asset: 'badges/early_supporter.webp',
		color: '#FB7185',
		svg: circleBadge(
			'b9',
			'#FDBA74',
			'#E11D48',
			'<path d="M12 17.5C12 17.5 6.5 13.7 6.5 9.8C6.5 7.9 8 6.5 9.7 6.5C10.8 6.5 11.6 7.1 12 7.9C12.4 7.1 13.2 6.5 14.3 6.5C16 6.5 17.5 7.9 17.5 9.8C17.5 13.7 12 17.5 12 17.5Z" fill="#FFFFFF"/>',
		),
	},
	{
		id: '900000000000000010',
		position: 10,
		slug: 'og_member',
		name: 'OG Member',
		description: 'Original pioneer account on SYNC',
		category: 'VIP & Support',
		asset: 'badges/og_member.webp',
		color: '#EAB308',
		svg: hexBadge(
			'b10',
			'#FEF08A',
			'#CA8A04',
			'<text x="12" y="15.2" text-anchor="middle" font-family="Arial,sans-serif" font-size="8.5" font-weight="900" fill="#18181B">OG</text>',
			'#000000',
		),
	},
	{
		id: '900000000000000011',
		position: 11,
		slug: 'sync_plus',
		name: 'SYNC+ VIP',
		description: 'Premium SYNC+ subscriber perks',
		category: 'VIP & Support',
		asset: 'badges/sync_plus.webp',
		color: '#38BDF8',
		svg: sealBadge(
			'b11',
			'#00E5FF',
			'#7C3AED',
			'<path d="M12 5.8L13.7 10.3L18.2 12L13.7 13.7L12 18.2L10.3 13.7L5.8 12L10.3 10.3L12 5.8Z" fill="#FFFFFF"/>',
		),
	},
	{
		id: '900000000000000012',
		position: 12,
		slug: 'platinum_patron',
		name: 'Platinum Patron',
		description: 'Elite patron keeping SYNC independent',
		category: 'VIP & Support',
		asset: 'badges/platinum_patron.webp',
		color: '#E2E8F0',
		svg: hexBadge(
			'b12',
			'#F8FAFC',
			'#64748B',
			'<path d="M12 6.5L15.8 12L12 17.5L8.2 12L12 6.5Z" fill="#FFFFFF" stroke="#334155" stroke-width="0.9"/><circle cx="12" cy="12" r="1.8" fill="#38BDF8"/>',
		),
	},
	{
		id: '900000000000000013',
		position: 13,
		slug: 'diamond_vip',
		name: 'Diamond Elite',
		description: 'Ultra-rare Diamond tier VIP badge',
		category: 'VIP & Support',
		asset: 'badges/diamond_vip.webp',
		color: '#2563EB',
		svg: circleBadge(
			'b13',
			'#60A5FA',
			'#1D4ED8',
			'<path d="M7.5 9.2H16.5L18.5 12.2L12 18L5.5 12.2L7.5 9.2Z" fill="#E0F2FE" stroke="#1E3A8A" stroke-width="0.8"/><path d="M5.5 12.2H18.5M9.5 9.2L12 18L14.5 9.2" stroke="#1D4ED8" stroke-width="0.8"/>',
		),
	},
	{
		id: '900000000000000014',
		position: 14,
		slug: 'booster',
		name: 'Server Booster',
		description: 'Boosted SYNC communities to the next level',
		category: 'VIP & Support',
		asset: 'badges/booster.webp',
		color: '#EC4899',
		svg: circleBadge(
			'b14',
			'#F9A8D4',
			'#BE185D',
			'<path d="M12 6L16.8 12L14 12.6L15.5 17.8L12 15L8.5 17.8L10 12.6L7.2 12L12 6Z" fill="#FFFFFF"/>',
		),
	},
	{
		id: '900000000000000015',
		position: 15,
		slug: 'partner',
		name: 'Official Partner',
		description: 'Recognized SYNC Partner community leader',
		category: 'VIP & Support',
		asset: 'badges/partner.webp',
		color: '#14B8A6',
		svg: sealBadge(
			'b15',
			'#2DD4BF',
			'#0F766E',
			'<circle cx="9.5" cy="12" r="2.7" fill="none" stroke="#FFFFFF" stroke-width="1.65"/><circle cx="14.5" cy="12" r="2.7" fill="none" stroke="#CCFBF1" stroke-width="1.65"/><path d="M11.6 10.1A2.7 2.7 0 0 1 12.2 12" fill="none" stroke="#FFFFFF" stroke-width="1.65" stroke-linecap="round"/>',
		),
	},
	{
		id: '900000000000000016',
		position: 16,
		slug: 'ambassador',
		name: 'Ambassador',
		description: 'Spreads SYNC across communities worldwide',
		category: 'VIP & Support',
		asset: 'badges/ambassador.webp',
		color: '#0EA5E9',
		svg: circleBadge(
			'b16',
			'#38BDF8',
			'#0369A1',
			'<path d="M6.5 13.5V10.5L15.5 7V17L6.5 13.5Z" fill="#FFFFFF"/><path d="M9.5 14.6L10.6 18H8.6L7.6 14" fill="#E0F2FE"/><path d="M17.5 10.2V13.8" stroke="#FFFFFF" stroke-width="1.6" stroke-linecap="round"/>',
		),
	},

	// ===== DEV & TECH (6) =====
	{
		id: '900000000000000017',
		position: 17,
		slug: 'developer',
		name: 'Developer',
		description: 'Builds apps, scripts, or core features for SYNC',
		category: 'Dev & Tech',
		asset: 'badges/developer.webp',
		color: '#22C55E',
		svg: sealBadge(
			'b17',
			'#4ADE80',
			'#15803D',
			'<path d="M9 8.8L5.8 12L9 15.2M15 8.8L18.2 12L15 15.2M13 7.5L11 16.5" stroke="#052E16" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>',
		),
	},
	{
		id: '900000000000000018',
		position: 18,
		slug: 'open_source',
		name: 'Open Source Hero',
		description: 'Contributed code or fixes to open-source repos',
		category: 'Dev & Tech',
		asset: 'badges/open_source.webp',
		color: '#2DD4BF',
		svg: circleBadge(
			'b18',
			'#5EEAD4',
			'#0D9488',
			'<circle cx="9" cy="8" r="2" fill="#FFFFFF"/><circle cx="9" cy="16" r="2" fill="#FFFFFF"/><circle cx="15.5" cy="10" r="2" fill="#FFFFFF"/><path d="M9 10V14M15.5 12C15.5 14 11 13.5 11 16" stroke="#FFFFFF" stroke-width="1.6" stroke-linecap="round"/>',
		),
	},
	{
		id: '900000000000000019',
		position: 19,
		slug: 'architect',
		name: 'System Architect',
		description: 'Master of distributed infrastructure and realtime',
		category: 'Dev & Tech',
		asset: 'badges/architect.webp',
		color: '#0284C7',
		svg: hexBadge(
			'b19',
			'#38BDF8',
			'#1E40AF',
			'<path d="M12 6.5L17 9.4V15L12 17.8L7 15V9.4L12 6.5Z" stroke="#FFFFFF" stroke-width="1.5" fill="none"/><path d="M12 12L17 9.4M12 12L7 9.4M12 12V17.8" stroke="#FFFFFF" stroke-width="1.3"/>',
		),
	},
	{
		id: '900000000000000020',
		position: 20,
		slug: 'api_wizard',
		name: 'API Wizard',
		description: 'Crafted integrations using SYNC APIs',
		category: 'Dev & Tech',
		asset: 'badges/api_wizard.webp',
		color: '#8B5CF6',
		svg: circleBadge(
			'b20',
			'#C4B5FD',
			'#5B21B6',
			'<path d="M7.6 16.4L13.2 10.8" fill="none" stroke="#FFFFFF" stroke-width="1.75" stroke-linecap="round"/><path d="M14.6 6.8L15.45 9.05L17.7 9.9L15.45 10.75L14.6 13.0L13.75 10.75L11.5 9.9L13.75 9.05L14.6 6.8Z" fill="#FFFFFF"/><circle cx="17.2" cy="14.6" r="1.05" fill="#FDE047"/>',
		),
	},
	{
		id: '900000000000000021',
		position: 21,
		slug: 'bot_creator',
		name: 'Bot Creator',
		description: 'Created verified automation bots for SYNC',
		category: 'Dev & Tech',
		asset: 'badges/bot_creator.webp',
		color: '#84CC16',
		svg: sealBadge(
			'b21',
			'#BEF264',
			'#4D7C0F',
			'<rect x="7" y="8.5" width="10" height="8" rx="2.2" fill="#18181B"/><circle cx="10" cy="12.5" r="1.2" fill="#A8FF00"/><circle cx="14" cy="12.5" r="1.2" fill="#A8FF00"/><path d="M12 8.5V6.2" stroke="#18181B" stroke-width="1.5" stroke-linecap="round"/>',
		),
	},
	{
		id: '900000000000000022',
		position: 22,
		slug: 'ai_pioneer',
		name: 'AI Pioneer',
		description: 'Innovator in AI tooling and automation',
		category: 'Dev & Tech',
		asset: 'badges/ai_pioneer.webp',
		color: '#00E5FF',
		svg: hexBadge(
			'b22',
			'#00E5FF',
			'#0891B2',
			'<circle cx="12" cy="12" r="2.6" fill="#FFFFFF"/><circle cx="12" cy="6.2" r="1.2" fill="#FEF08A"/><circle cx="17" cy="14.8" r="1.2" fill="#FEF08A"/><circle cx="7" cy="14.8" r="1.2" fill="#FEF08A"/><path d="M12 7.4V9.4M14.3 13.3L16 14.3M9.7 13.3L8 14.3" stroke="#FFFFFF" stroke-width="1.3"/>',
		),
	},

	// ===== CREATIVE (6) =====
	{
		id: '900000000000000023',
		position: 23,
		slug: 'designer',
		name: 'UI Designer',
		description: 'Shapes SYNC themes, visuals, and icons',
		category: 'Creative',
		asset: 'badges/designer.webp',
		color: '#F43F5E',
		svg: sealBadge(
			'b23',
			'#FB923C',
			'#E11D48',
			'<path d="M12 5.8L16.2 13.2L14 17.5H10L7.8 13.2L12 5.8Z" fill="#FFFFFF"/><circle cx="12" cy="12.5" r="1.4" fill="#E11D48"/>',
		),
	},
	{
		id: '900000000000000024',
		position: 24,
		slug: 'creator',
		name: 'Content Creator',
		description: 'Official video & social media creator',
		category: 'Creative',
		asset: 'badges/creator.webp',
		color: '#EF4444',
		svg: sealBadge(
			'b24',
			'#F87171',
			'#B91C1C',
			'<path d="M9.6 8.2L16.5 12L9.6 15.8V8.2Z" fill="#FFFFFF"/>',
		),
	},
	{
		id: '900000000000000025',
		position: 25,
		slug: 'streamer',
		name: 'Live Streamer',
		description: 'Broadcasts live streams and watch parties',
		category: 'Creative',
		asset: 'badges/streamer.webp',
		color: '#9333EA',
		svg: circleBadge(
			'b25',
			'#A855F7',
			'#6B21A8',
			'<circle cx="12" cy="12" r="2.2" fill="#FFFFFF"/><path d="M8.5 8.5A5 5 0 0 0 8.5 15.5M15.5 8.5A5 5 0 0 1 15.5 15.5M6.2 6.2A8.2 8.2 0 0 0 6.2 17.8M17.8 6.2A8.2 8.2 0 0 1 17.8 17.8" stroke="#FFFFFF" stroke-width="1.35" stroke-linecap="round"/>',
		),
	},
	{
		id: '900000000000000026',
		position: 26,
		slug: 'musician',
		name: 'Musician / DJ',
		description: 'Brings beats and live audio vibes to SYNC',
		category: 'Creative',
		asset: 'badges/musician.webp',
		color: '#F59E0B',
		svg: circleBadge(
			'b26',
			'#FDE047',
			'#EA580C',
			'<path d="M10.5 15.8V8.5L16.2 7.2V14.4" stroke="#18181B" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/><circle cx="9" cy="15.8" r="1.9" fill="#18181B"/><circle cx="14.7" cy="14.4" r="1.9" fill="#18181B"/>',
		),
	},
	{
		id: '900000000000000027',
		position: 27,
		slug: 'photographer',
		name: 'Photographer',
		description: 'Captures stunning moments and media',
		category: 'Creative',
		asset: 'badges/photographer.webp',
		color: '#38BDF8',
		svg: sealBadge(
			'b27',
			'#475569',
			'#0F172A',
			'<circle cx="12" cy="12" r="5" stroke="#38BDF8" stroke-width="1.7" fill="none"/><circle cx="12" cy="12" r="2.2" fill="#FFFFFF"/><circle cx="16.2" cy="7.8" r="0.9" fill="#FDE047"/>',
		),
	},
	{
		id: '900000000000000028',
		position: 28,
		slug: 'artist',
		name: 'Digital Artist',
		description: 'Creates illustrations, banners, and sticker packs',
		category: 'Creative',
		asset: 'badges/artist.webp',
		color: '#E879F9',
		svg: circleBadge(
			'b28',
			'#F472B6',
			'#8B5CF6',
			'<path d="M12 6.5C8.5 6.5 6 9 6 12C6 15 8.5 17.5 11.5 17.5C12.8 17.5 13.5 16.6 13.5 15.6C13.5 14.5 14.3 13.9 15.4 13.9H16.2C17.4 13.9 18.2 12.9 18.2 11.6C18.2 8.7 15.4 6.5 12 6.5Z" fill="#FFFFFF"/><circle cx="9.2" cy="11" r="1.1" fill="#EF4444"/><circle cx="11.8" cy="9" r="1.1" fill="#FACC15"/><circle cx="14.7" cy="10.2" r="1.1" fill="#22C55E"/>',
		),
	},

	// ===== GAMING (5) =====
	{
		id: '900000000000000029',
		position: 29,
		slug: 'gamer',
		name: 'Gamer Legend',
		description: 'Top-tier squad player on SYNC voice',
		category: 'Gaming',
		asset: 'badges/gamer.webp',
		color: '#A8FF00',
		svg: sealBadge(
			'b29',
			'#A8FF00',
			'#16A34A',
			'<path d="M8.5 10.5H15.5C17 10.5 18 11.6 18 13.2L17.4 15.6C17.2 16.4 16.4 16.8 15.6 16.4L13.8 15.2H10.2L8.4 16.4C7.6 16.8 6.8 16.4 6.6 15.6L6 13.2C6 11.6 7 10.5 8.5 10.5Z" fill="#18181B"/><path d="M9.5 11.8V14M8.4 12.9H10.6" stroke="#A8FF00" stroke-width="1.2" stroke-linecap="round"/><circle cx="14.6" cy="12.4" r="0.8" fill="#FFE600"/><circle cx="15.8" cy="13.6" r="0.8" fill="#00E5FF"/>',
			'#000000',
		),
	},
	{
		id: '900000000000000030',
		position: 30,
		slug: 'esports',
		name: 'Esports Champion',
		description: 'Tournament winner and ranked legend',
		category: 'Gaming',
		asset: 'badges/esports.webp',
		color: '#FBBF24',
		svg: shieldBadge(
			'b30',
			'#18181B',
			'#27272A',
			'<path d="M8.5 7H15.5V10.5C15.5 12.5 14 14 12 14C10 14 8.5 12.5 8.5 10.5V7Z" fill="#FBBF24"/><path d="M12 14V16.8M9.5 17H14.5" stroke="#FDE047" stroke-width="1.6" stroke-linecap="round"/>',
			'#FBBF24',
		),
	},
	{
		id: '900000000000000031',
		position: 31,
		slug: 'speedrunner',
		name: 'Speedrunner',
		description: 'Blazing fast reflexes and record runs',
		category: 'Gaming',
		asset: 'badges/speedrunner.webp',
		color: '#06B6D4',
		svg: circleBadge(
			'b31',
			'#00E5FF',
			'#2563EB',
			'<circle cx="12" cy="12.8" r="5" stroke="#FFFFFF" stroke-width="1.6" fill="none"/><path d="M10 6.5H14M12 12.8L14.5 10.3" stroke="#FFFFFF" stroke-width="1.7" stroke-linecap="round"/>',
		),
	},
	{
		id: '900000000000000032',
		position: 32,
		slug: 'clutch_king',
		name: 'Clutch Master',
		description: 'Always wins the 1v5 final round',
		category: 'Gaming',
		asset: 'badges/clutch_king.webp',
		color: '#EF4444',
		svg: hexBadge(
			'b32',
			'#F87171',
			'#7F1D1D',
			'<circle cx="12" cy="12" r="5" stroke="#FFFFFF" stroke-width="1.5" fill="none"/><path d="M12 5.2V8.2M12 15.8V18.8M5.2 12H8.2M15.8 12H18.8" stroke="#FFFFFF" stroke-width="1.5" stroke-linecap="round"/><circle cx="12" cy="12" r="1.4" fill="#FDE047"/>',
		),
	},
	{
		id: '900000000000000033',
		position: 33,
		slug: 'voice_master',
		name: 'Voice Master',
		description: 'Always active in crystal-clear voice calls',
		category: 'Gaming',
		asset: 'badges/voice_master.webp',
		color: '#10B981',
		svg: circleBadge(
			'b33',
			'#34D399',
			'#059669',
			'<rect x="9.8" y="6.2" width="4.4" height="7.4" rx="2.2" fill="#FFFFFF"/><path d="M7.5 12A4.5 4.5 0 0 0 16.5 12M12 16.5V18.6" stroke="#FFFFFF" stroke-width="1.6" stroke-linecap="round"/>',
		),
	},

	// ===== SPECIAL / PRESTIGE (7) =====
	{
		id: '900000000000000034',
		position: 34,
		slug: 'night_owl',
		name: 'Night Owl',
		description: 'Rules the late-night voice channels',
		category: 'Special',
		asset: 'badges/night_owl.webp',
		color: '#4F46E5',
		svg: circleBadge(
			'b34',
			'#312E81',
			'#0F172A',
			'<path d="M14.5 6.8A5.6 5.6 0 1 0 17.2 15.4A4.6 4.6 0 1 1 14.5 6.8Z" fill="#FDE047"/><circle cx="16.5" cy="8.5" r="1" fill="#FFFFFF"/>',
			'#6366F1',
		),
	},
	{
		id: '900000000000000035',
		position: 35,
		slug: 'translator',
		name: 'Translator',
		description: 'Helped localize SYNC for global users',
		category: 'Special',
		asset: 'badges/translator.webp',
		color: '#0EA5E9',
		svg: sealBadge(
			'b35',
			'#7DD3FC',
			'#0284C7',
			'<circle cx="12" cy="12" r="5.5" stroke="#FFFFFF" stroke-width="1.5" fill="none"/><ellipse cx="12" cy="12" rx="2.6" ry="5.5" stroke="#FFFFFF" stroke-width="1.2" fill="none"/><path d="M6.8 12H17.2" stroke="#FFFFFF" stroke-width="1.2"/>',
		),
	},
	{
		id: '900000000000000036',
		position: 36,
		slug: 'event_champ',
		name: 'Event Champion',
		description: 'Won an official SYNC community event',
		category: 'Special',
		asset: 'badges/event_champ.webp',
		color: '#F97316',
		svg: hexBadge(
			'b36',
			'#FDBA74',
			'#C2410C',
			'<circle cx="12" cy="10.2" r="4" fill="#FEF08A" stroke="#7C2D12" stroke-width="0.8"/><path d="M9.5 13.8L8.5 18.2L12 16.5L15.5 18.2L14.5 13.8" fill="#FFFFFF"/>',
		),
	},
	{
		id: '900000000000000037',
		position: 37,
		slug: 'trendsetter',
		name: 'Trendsetter',
		description: 'Sets the vibe across the whole server',
		category: 'Special',
		asset: 'badges/trendsetter.webp',
		color: '#EC4899',
		svg: circleBadge(
			'b37',
			'#FB7185',
			'#DB2777',
			'<path d="M12.5 5.6C13.8 8.2 17 9.8 17 13.4C17 16.2 14.8 18.4 12 18.4C9.2 18.4 7 16.2 7 13.4C7 11.4 8 9.8 9.4 8.8C9.2 10.6 10.4 11.4 11 11.4C10.5 9.2 11.5 7 12.5 5.6Z" fill="#FEF08A"/>',
		),
	},
	{
		id: '900000000000000038',
		position: 38,
		slug: 'chaos_punk',
		name: 'Chaos Punk',
		description: 'Official Neo-Brutalist Punk Club badge',
		category: 'Special',
		asset: 'badges/chaos_punk.webp',
		color: '#FFE600',
		svg: sealBadge(
			'b38',
			'#FFE600',
			'#A8FF00',
			'<path d="M13.5 5.2L7 13H11.8L10.4 18.8L17 11H12.2L13.5 5.2Z" fill="#000000"/>',
			'#000000',
		),
	},
	{
		id: '900000000000000039',
		position: 39,
		slug: 'mythic',
		name: 'Mythic Legend',
		description: 'Extremely rare legendary honor on SYNC',
		category: 'Special',
		asset: 'badges/mythic.webp',
		color: '#F43F5E',
		svg:
			'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none">' +
			'<defs>' +
			'<linearGradient id="b39_rim" x1="1" y1="1" x2="23" y2="23" gradientUnits="userSpaceOnUse">' +
			'<stop offset="0%" stop-color="#FFFBEB"/><stop offset="32%" stop-color="#FDE047"/><stop offset="68%" stop-color="#B45309"/><stop offset="100%" stop-color="#451A03"/>' +
			'</linearGradient>' +
			'<radialGradient id="b39_gem" cx="40%" cy="32%" r="72%">' +
			'<stop offset="0%" stop-color="#FDA4AF"/><stop offset="48%" stop-color="#BE123C"/><stop offset="100%" stop-color="#3B0764"/>' +
			'</radialGradient>' +
			'<linearGradient id="b39_sheen" x1="4" y1="2" x2="16" y2="12" gradientUnits="userSpaceOnUse">' +
			'<stop offset="0%" stop-color="#FFFFFF" stop-opacity="0.55"/><stop offset="100%" stop-color="#FFFFFF" stop-opacity="0"/>' +
			'</linearGradient>' +
			'</defs>' +
			'<path d="M12 1.8L15.1 8.1L22.1 9.0L17.0 13.9L18.2 20.8L12 17.5L5.8 20.8L7.0 13.9L1.9 9.0L8.9 8.1L12 1.8Z" fill="#000000" fill-opacity="0.5" stroke-linejoin="round"/>' +
			'<path d="M12 1.2L15.1 7.5L22.1 8.4L17.0 13.3L18.2 20.2L12 16.9L5.8 20.2L7.0 13.3L1.9 8.4L8.9 7.5L12 1.2Z" fill="url(#b39_rim)" stroke="#09090B" stroke-width="0.65" stroke-linejoin="round"/>' +
			'<path d="M12 3.8L14.2 8.4L19.2 9.1L15.6 12.6L16.5 17.6L12 15.2L7.5 17.6L8.4 12.6L4.8 9.1L9.8 8.4L12 3.8Z" fill="url(#b39_gem)" stroke="#FFFBEB" stroke-opacity="0.35" stroke-width="0.45" stroke-linejoin="round"/>' +
			'<path d="M12 3.8L9.8 8.4L4.8 9.1L12 11.4Z" fill="url(#b39_sheen)"/>' +
			'<circle cx="12" cy="11.6" r="2.25" fill="#000000" fill-opacity="0.4" transform="translate(0,0.45)"/>' +
			'<circle cx="12" cy="11.6" r="2.1" fill="#FFFBEB" stroke="#FDE047" stroke-width="0.7"/>' +
			'</svg>',
	},
	{
		id: '900000000000000040',
		position: 40,
		slug: 'galaxy_brain',
		name: 'Galaxy Brain',
		description: '200 IQ ideas, memes, and problem-solving',
		category: 'Special',
		asset: 'badges/galaxy_brain.webp',
		color: '#6366F1',
		svg: circleBadge(
			'b40',
			'#4C1D95',
			'#0EA5E9',
			'<circle cx="12" cy="12" r="3.6" fill="#FDE047"/><ellipse cx="12" cy="12" rx="8.2" ry="2.8" transform="rotate(-24 12 12)" stroke="#FFFFFF" stroke-width="1.5" fill="none"/>',
		),
	},
];

const BADGE_BY_ASSET = new Map<string, SyncBadgeDefinition>();
for (const badge of SYNC_BADGE_CATALOG) {
	BADGE_BY_ASSET.set(badge.asset, badge);
}

export function getSyncBadgeByAssetPath(rawPath: string): SyncBadgeDefinition | null {
	return BADGE_BY_ASSET.get(rawPath) ?? null;
}
