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

function sealBadge(id: string, c1: string, c2: string, inner: string, stroke = 'none'): string {
	return (
		`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none">` +
		`<defs><linearGradient id="${id}" x1="0" y1="0" x2="24" y2="24" gradientUnits="userSpaceOnUse">` +
		`<stop offset="0%" stop-color="${c1}"/><stop offset="100%" stop-color="${c2}"/>` +
		`</linearGradient></defs>` +
		`<rect x="2" y="2" width="20" height="20" rx="6" fill="url(#${id})"${stroke !== 'none' ? ` stroke="${stroke}" stroke-width="1.2"` : ''}/>` +
		inner +
		`</svg>`
	);
}

function circleBadge(id: string, c1: string, c2: string, inner: string, stroke = 'none'): string {
	return (
		`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none">` +
		`<defs><linearGradient id="${id}" x1="0" y1="0" x2="24" y2="24" gradientUnits="userSpaceOnUse">` +
		`<stop offset="0%" stop-color="${c1}"/><stop offset="100%" stop-color="${c2}"/>` +
		`</linearGradient></defs>` +
		`<circle cx="12" cy="12" r="10.5" fill="url(#${id})"${stroke !== 'none' ? ` stroke="${stroke}" stroke-width="1.2"` : ''}/>` +
		inner +
		`</svg>`
	);
}

function hexBadge(id: string, c1: string, c2: string, inner: string, stroke = 'none'): string {
	return (
		`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none">` +
		`<defs><linearGradient id="${id}" x1="0" y1="0" x2="24" y2="24" gradientUnits="userSpaceOnUse">` +
		`<stop offset="0%" stop-color="${c1}"/><stop offset="100%" stop-color="${c2}"/>` +
		`</linearGradient></defs>` +
		`<path d="M12 1.8L21 7V17L12 22.2L3 17V7L12 1.8Z" fill="url(#${id})"${stroke !== 'none' ? ` stroke="${stroke}" stroke-width="1.2"` : ''} stroke-linejoin="round"/>` +
		inner +
		`</svg>`
	);
}

function shieldBadge(id: string, c1: string, c2: string, inner: string, stroke = 'none'): string {
	return (
		`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none">` +
		`<defs><linearGradient id="${id}" x1="0" y1="0" x2="24" y2="24" gradientUnits="userSpaceOnUse">` +
		`<stop offset="0%" stop-color="${c1}"/><stop offset="100%" stop-color="${c2}"/>` +
		`</linearGradient></defs>` +
		`<path d="M12 2L20.5 5.4V11.6C20.5 16.8 16.9 20.7 12 22.4C7.1 20.7 3.5 16.8 3.5 11.6V5.4L12 2Z" fill="url(#${id})"${stroke !== 'none' ? ` stroke="${stroke}" stroke-width="1.2"` : ''} stroke-linejoin="round"/>` +
		inner +
		`</svg>`
	);
}

export const VERIFIED_BADGE_ID = 900000000000000001n;
export const FOUNDER_BADGE_ID = 900000000000000002n;
export const RGB_NAMEPLATE_BADGE_ID = 900000000000000041n;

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
			'<defs><linearGradient id="fg" x1="0" y1="0" x2="24" y2="24" gradientUnits="userSpaceOnUse">' +
			'<stop offset="0%" stop-color="#FFF066"/><stop offset="45%" stop-color="#FFB800"/><stop offset="100%" stop-color="#FF5100"/>' +
			'</linearGradient></defs>' +
			'<path d="M12 1.2L15.1 4.1L19.4 3.5L20.3 7.7L23.2 11L21.3 15L22.1 19.3L17.9 20.6L15 23.3L12 21.8L9 23.3L6.1 20.6L1.9 19.3L2.7 15L0.8 11L3.7 7.7L4.6 3.5L8.9 4.1L12 1.2Z" fill="url(#fg)" stroke="#000000" stroke-width="1"/>' +
			'<path d="M6.2 16.5L5.2 9.4L9.2 12.2L12 6.8L14.8 12.2L18.8 9.4L17.8 16.5H6.2Z" fill="#FFFFFF" stroke="#000000" stroke-width="0.9" stroke-linejoin="round"/>' +
			'<rect x="6.6" y="17.3" width="10.8" height="1.8" rx="0.9" fill="#FFF7A6" stroke="#000000" stroke-width="0.7"/>' +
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
			'<path d="M8.58 3.73 A3.72 3.72 0 0 1 15.42 3.73 A3.72 3.72 0 0 1 20.27 8.58 A3.72 3.72 0 0 1 20.27 15.42 A3.72 3.72 0 0 1 15.42 20.27 A3.72 3.72 0 0 1 8.58 20.27 A3.72 3.72 0 0 1 3.73 15.42 A3.72 3.72 0 0 1 3.73 8.58 A3.72 3.72 0 0 1 8.58 3.73 Z" fill="#0095F6"/>' +
			'<path d="M8.1 12.6L10.7 15.2L16.1 9.5" stroke="#FFFFFF" stroke-width="2.75" stroke-linecap="round" stroke-linejoin="round"/>' +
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
			'<path d="M8.5 12A2.5 2.5 0 1 1 12 14.2A2.5 2.5 0 1 1 15.5 12" stroke="#FFFFFF" stroke-width="2.1" stroke-linecap="round"/><circle cx="8.5" cy="12" r="1" fill="#FFFFFF"/><circle cx="15.5" cy="12" r="1" fill="#FFFFFF"/>',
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
			'<path d="M7.5 16.5L15 9M14 6.5L15 8L16.5 9L15 10L14 11.5L13 10L11.5 9L13 8L14 6.5Z" stroke="#FFFFFF" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/><circle cx="17.5" cy="14" r="1.1" fill="#FDE047"/>',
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
			'<defs><linearGradient id="b39" x1="0" y1="0" x2="24" y2="24" gradientUnits="userSpaceOnUse">' +
			'<stop offset="0%" stop-color="#FDE047"/><stop offset="50%" stop-color="#F43F5E"/><stop offset="100%" stop-color="#6D28D9"/>' +
			'</linearGradient></defs>' +
			'<path d="M12 1.5L14.9 7.9L21.8 8.8L16.8 13.7L18 20.5L12 17.2L6 20.5L7.2 13.7L2.2 8.8L9.1 7.9L12 1.5Z" fill="url(#b39)" stroke="#000000" stroke-width="0.9" stroke-linejoin="round"/>' +
			'<circle cx="12" cy="12" r="2.6" fill="#FFFFFF"/>' +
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
	{
		id: '900000000000000041',
		position: 41,
		slug: 'rgb_nameplate',
		name: 'RGB Nameplate',
		description: 'Animated RGB username and avatar glow across SYNC',
		category: 'Special',
		asset: 'badges/rgb_nameplate.webp',
		color: '#A855F7',
		svg:
			'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none">' +
			'<defs><linearGradient id="b41" x1="0" y1="0" x2="24" y2="24" gradientUnits="userSpaceOnUse">' +
			'<stop offset="0%" stop-color="#FF3B8D"/><stop offset="25%" stop-color="#FFE94D"/><stop offset="55%" stop-color="#3BFF9C"/><stop offset="80%" stop-color="#3BD1FF"/><stop offset="100%" stop-color="#9B5CFF"/>' +
			'</linearGradient></defs>' +
			'<rect x="2" y="5" width="20" height="14" rx="4.5" fill="url(#b41)" stroke="#000000" stroke-width="1.1"/>' +
			'<path d="M7.5 14.5L10.2 9.5L12.8 14.5M8.4 12.8H11.9M14.6 9.5H17.2C18.1 9.5 18.7 10 18.7 10.8C18.7 11.6 18.1 12.1 17.2 12.1H14.6V9.5ZM14.6 12.1H17.3" stroke="#000000" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round"/>' +
			'</svg>',
	},
];

const BADGE_BY_ASSET = new Map<string, SyncBadgeDefinition>();
for (const badge of SYNC_BADGE_CATALOG) {
	BADGE_BY_ASSET.set(badge.asset, badge);
}

export function getSyncBadgeByAssetPath(rawPath: string): SyncBadgeDefinition | null {
	return BADGE_BY_ASSET.get(rawPath) ?? null;
}
