// SPDX-License-Identifier: AGPL-3.0-or-later

export type DecorationCategory =
	| 'profile_frame'
	| 'animated_frame'
	| 'profile_effect'
	| 'profile_background'
	| 'name_decoration'
	| 'exclusive';

export type DecorationSlot = 'frame' | 'effect' | 'name' | 'background';

export interface DecorationDefinition {
	id: string;
	name: string;
	description: string;
	category: DecorationCategory;
	slot: DecorationSlot;
	defaultPriceUranium: number;
	cssKey: string;
	accentColor: string;
	secondaryColor: string;
	animated: boolean;
	rarity: 'common' | 'rare' | 'epic' | 'exclusive';
}

export const DECORATION_CATEGORY_LABELS: Record<DecorationCategory, string> = {
	profile_frame: 'Profile Frames',
	animated_frame: 'Animated Frames',
	profile_effect: 'Profile Effects',
	profile_background: 'Profile Backgrounds',
	name_decoration: 'Name Decorations',
	exclusive: 'Exclusive Cosmetics',
};

export const DEFAULT_DECORATION_CATALOG: ReadonlyArray<DecorationDefinition> = [
	// Profile Frames (static, 50 Uranium)
	{
		id: 'frame_neon_ring',
		name: 'Neon Ring',
		description: 'Breathing electric-lime ring with orbiting cyan glint.',
		category: 'profile_frame',
		slot: 'frame',
		defaultPriceUranium: 50,
		cssKey: 'frame-neon-ring',
		accentColor: '#b8ff00',
		secondaryColor: '#00f0ff',
		animated: true,
		rarity: 'common',
	},
	{
		id: 'frame_amber_orbit',
		name: 'Solar Orbit',
		description: 'Rotating SYNC yellow and amber double-rim comet arc.',
		category: 'profile_frame',
		slot: 'frame',
		defaultPriceUranium: 50,
		cssKey: 'frame-amber-orbit',
		accentColor: '#ffe600',
		secondaryColor: '#ff9500',
		animated: true,
		rarity: 'common',
	},
	{
		id: 'frame_frost_border',
		name: 'Frost Glass',
		description: 'Shimmering pearl ring with gliding icy cyan gleam.',
		category: 'profile_frame',
		slot: 'frame',
		defaultPriceUranium: 50,
		cssKey: 'frame-frost-border',
		accentColor: '#7dd3fc',
		secondaryColor: '#e0f2fe',
		animated: true,
		rarity: 'common',
	},

	// Animated Frames (150 Uranium)
	{
		id: 'anim_cyber_pulse',
		name: 'Cyber Pulse',
		description: 'Breathing cyan-and-lime energy halo around your avatar.',
		category: 'animated_frame',
		slot: 'frame',
		defaultPriceUranium: 150,
		cssKey: 'anim-cyber-pulse',
		accentColor: '#00f0ff',
		secondaryColor: '#b8ff00',
		animated: true,
		rarity: 'rare',
	},
	{
		id: 'anim_sync_volt',
		name: 'SYNC Volt',
		description: 'High-contrast rotating electric yellow arc.',
		category: 'animated_frame',
		slot: 'frame',
		defaultPriceUranium: 150,
		cssKey: 'anim-sync-volt',
		accentColor: '#ffe600',
		secondaryColor: '#b8ff00',
		animated: true,
		rarity: 'rare',
	},
	{
		id: 'anim_prism_sweep',
		name: 'Prism Sweep',
		description: 'Smooth prismatic shimmer orbiting your avatar.',
		category: 'animated_frame',
		slot: 'frame',
		defaultPriceUranium: 150,
		cssKey: 'anim-prism-sweep',
		accentColor: '#a855f7',
		secondaryColor: '#38bdf8',
		animated: true,
		rarity: 'rare',
	},

	// Profile Effects (250 Uranium)
	{
		id: 'fx_aurora_drift',
		name: 'Aurora Drift',
		description: 'Soft animated northern-lights wash across your profile header.',
		category: 'profile_effect',
		slot: 'effect',
		defaultPriceUranium: 250,
		cssKey: 'fx-aurora-drift',
		accentColor: '#22d3ee',
		secondaryColor: '#a855f7',
		animated: true,
		rarity: 'epic',
	},
	{
		id: 'fx_ember_sparks',
		name: 'Ember Sparks',
		description: 'Warm rising glow dots drifting across your profile card.',
		category: 'profile_effect',
		slot: 'effect',
		defaultPriceUranium: 250,
		cssKey: 'fx-ember-sparks',
		accentColor: '#f97316',
		secondaryColor: '#facc15',
		animated: true,
		rarity: 'epic',
	},
	{
		id: 'fx_starlight_mist',
		name: 'Starlight Mist',
		description: 'Subtle twinkling starfield sheen for your profile banner.',
		category: 'profile_effect',
		slot: 'effect',
		defaultPriceUranium: 250,
		cssKey: 'fx-starlight-mist',
		accentColor: '#e2e8f0',
		secondaryColor: '#38bdf8',
		animated: true,
		rarity: 'epic',
	},

	// Name Decorations (120–180 Uranium)
	{
		id: 'name_lime_glow',
		name: 'Acid Lime Name',
		description: 'Flowing electric-lime to cyan gradient shimmer for your name.',
		category: 'name_decoration',
		slot: 'name',
		defaultPriceUranium: 120,
		cssKey: 'name-lime-glow',
		accentColor: '#b8ff00',
		secondaryColor: '#00f0ff',
		animated: true,
		rarity: 'rare',
	},
	{
		id: 'name_cyan_wave',
		name: 'Cyber Cyan Wave',
		description: 'Flowing cyan-to-violet animated display name tint.',
		category: 'name_decoration',
		slot: 'name',
		defaultPriceUranium: 120,
		cssKey: 'name-cyan-wave',
		accentColor: '#00f0ff',
		secondaryColor: '#818cf8',
		animated: true,
		rarity: 'rare',
	},
	{
		id: 'name_solar_flare',
		name: 'Solar Flare Name',
		description: 'Warm gold-and-amber shimmer across your display name.',
		category: 'name_decoration',
		slot: 'name',
		defaultPriceUranium: 180,
		cssKey: 'name-solar-flare',
		accentColor: '#ffe600',
		secondaryColor: '#fb7185',
		animated: true,
		rarity: 'epic',
	},

	// Profile Backgrounds (200–350 Uranium)
	{
		id: 'bg_midnight_grid',
		name: 'Midnight Pulse Grid',
		description: 'Animated dark cyber grid softly drifting behind your profile card.',
		category: 'profile_background',
		slot: 'background',
		defaultPriceUranium: 200,
		cssKey: 'bg-midnight-grid',
		accentColor: '#00f0ff',
		secondaryColor: '#0b0b14',
		animated: true,
		rarity: 'rare',
	},
	{
		id: 'bg_aurora_glass',
		name: 'Aurora Silk Wash',
		description: 'Flowing cyan, violet, and emerald aurora gradient behind your profile.',
		category: 'profile_background',
		slot: 'background',
		defaultPriceUranium: 250,
		cssKey: 'bg-aurora-glass',
		accentColor: '#22d3ee',
		secondaryColor: '#a855f7',
		animated: true,
		rarity: 'epic',
	},
	{
		id: 'bg_solar_synth',
		name: 'Solar Horizon Flow',
		description: 'Warm sunset amber and rose synthwave sheen sliding softly across your card.',
		category: 'profile_background',
		slot: 'background',
		defaultPriceUranium: 250,
		cssKey: 'bg-solar-synth',
		accentColor: '#ffe600',
		secondaryColor: '#f43f5e',
		animated: true,
		rarity: 'epic',
	},
	{
		id: 'bg_punk_paper',
		name: 'SYNC Lime Blueprint',
		description: 'Editorial acid-lime halftone pattern drifting smoothly on deep obsidian.',
		category: 'profile_background',
		slot: 'background',
		defaultPriceUranium: 350,
		cssKey: 'bg-punk-paper',
		accentColor: '#b8ff00',
		secondaryColor: '#00f0ff',
		animated: true,
		rarity: 'exclusive',
	},

	// Exclusive Cosmetics (500 Uranium)
	{
		id: 'excl_uranium_halo',
		name: 'Uranium Core Halo',
		description: 'Signature glowing isotope ring — pure cosmetic prestige.',
		category: 'exclusive',
		slot: 'frame',
		defaultPriceUranium: 500,
		cssKey: 'excl-uranium-halo',
		accentColor: '#b8ff00',
		secondaryColor: '#22c55e',
		animated: true,
		rarity: 'exclusive',
	},
	{
		id: 'excl_punk_grid_fx',
		name: 'SYNC Punk Matrix',
		description: 'Editorial neon-lime halftone pulse across your profile card.',
		category: 'exclusive',
		slot: 'effect',
		defaultPriceUranium: 500,
		cssKey: 'excl-punk-grid-fx',
		accentColor: '#b8ff00',
		secondaryColor: '#00f0ff',
		animated: true,
		rarity: 'exclusive',
	},
];

export const DECORATION_BY_ID: ReadonlyMap<string, DecorationDefinition> = new Map(
	DEFAULT_DECORATION_CATALOG.map((item) => [item.id, item]),
);
