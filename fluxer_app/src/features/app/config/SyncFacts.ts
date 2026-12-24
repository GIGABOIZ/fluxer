// SPDX-License-Identifier: AGPL-3.0-or-later

export type SyncFactCategory = 'origin' | 'feature' | 'dev_life' | 'community';

export interface SyncFact {
	readonly id: string;
	readonly category: SyncFactCategory;
	readonly categoryLabel: string;
	readonly text: string;
}

export const SYNC_FACTS: ReadonlyArray<SyncFact> = [
	{
		id: 'rebrand-new-name',
		category: 'origin',
		categoryLabel: 'ORIGIN',
		text: 'Once upon a time, the SYNC development team decided it was time for a new name.',
	},
	{
		id: 'fluxer-roots',
		category: 'origin',
		categoryLabel: 'ORIGIN',
		text: 'SYNC is built on open-source Fluxer roots, reimagined with its own black, yellow, and white punk identity.',
	},
	{
		id: 'multiple-redesigns',
		category: 'origin',
		categoryLabel: 'ORIGIN',
		text: 'SYNC has gone through multiple visual overhauls — including trading purple washes for sharp Neo-Brutalist contrast.',
	},
	{
		id: 'simple-idea',
		category: 'origin',
		categoryLabel: 'ORIGIN',
		text: 'SYNC started with a simple idea: building a faster, bolder place to hang out with your community.',
	},
	{
		id: 'adaptive-video',
		category: 'feature',
		categoryLabel: 'FEATURE',
		text: 'SYNC ships an adaptive video player supporting MP4, MOV, and MKV with Auto, 9:16, 16:9, and 16:4 ratios.',
	},
	{
		id: 'syncia-stickers',
		category: 'feature',
		categoryLabel: 'FEATURE',
		text: 'Twelve built-in Syncia stickers live right inside the picker — no extra uploads required.',
	},
	{
		id: 'p2p-voice',
		category: 'feature',
		categoryLabel: 'FEATURE',
		text: 'Voice channels support peer-to-peer calls and screen sharing alongside standard server rooms.',
	},
	{
		id: 'categories-preserve',
		category: 'feature',
		categoryLabel: 'FEATURE',
		text: 'Deleting a category on SYNC never deletes its channels — they safely move back to Uncategorized.',
	},
	{
		id: 'private-channels',
		category: 'feature',
		categoryLabel: 'FEATURE',
		text: 'Private channels lock down access at the backend permission layer so only invited roles and members can see them.',
	},
	{
		id: 'neko-mascot',
		category: 'feature',
		categoryLabel: 'FEATURE',
		text: 'That tiny pixel cat chasing your cursor is Neko — you can even pet or fling it once the app loads.',
	},
	{
		id: 'drag-drop-channels',
		category: 'feature',
		categoryLabel: 'FEATURE',
		text: 'You can drag and drop channels between categories, reorder them, or right-click to move them in one step.',
	},
	{
		id: 'custom-invites',
		category: 'feature',
		categoryLabel: 'FEATURE',
		text: 'Server invites can be customized with expiration timers, usage limits, and instant revocation.',
	},
	{
		id: 'badge-catalog',
		category: 'feature',
		categoryLabel: 'FEATURE',
		text: 'SYNC supports a 40-badge catalog, profile sharing links, and custom RGB founder display names.',
	},
	{
		id: 'realtime-gateway',
		category: 'feature',
		categoryLabel: 'FEATURE',
		text: 'Every channel rename, role update, and category move syncs over the gateway without needing a page refresh.',
	},
	{
		id: 'worked-yesterday',
		category: 'dev_life',
		categoryLabel: 'DEV LIFE',
		text: 'Behind every SYNC update is a developer fixing something that probably worked yesterday.',
	},
	{
		id: 'one-more-css-tweak',
		category: 'dev_life',
		categoryLabel: 'DEV LIFE',
		text: 'Legend says the button was only shifted by 1 pixel. Two hours and four coffee cups later, the layout was reborn.',
	},
	{
		id: 'works-on-my-machine',
		category: 'dev_life',
		categoryLabel: 'DEV LIFE',
		text: 'Warning: clearing cache has magically solved 73% of imaginary bugs since the dawn of web browsers.',
	},
	{
		id: 'missing-semicolon',
		category: 'dev_life',
		categoryLabel: 'DEV LIFE',
		text: 'No pixels were harmed while compiling this loading screen. Only a few innocent type errors.',
	},
	{
		id: 'midnight-deploy',
		category: 'dev_life',
		categoryLabel: 'DEV LIFE',
		text: 'Pro dev tip: never say "this is a quick 5-minute fix" right before closing your laptop.',
	},
	{
		id: 'console-log-archaeology',
		category: 'dev_life',
		categoryLabel: 'DEV LIFE',
		text: 'Somewhere deep in the git history lives a heroic console.log("here 2") that saved the day.',
	},
	{
		id: 'single-conversation',
		category: 'community',
		categoryLabel: 'COMMUNITY',
		text: 'Every great community starts with a single conversation in #general.',
	},
	{
		id: 'keep-it-organized',
		category: 'community',
		categoryLabel: 'COMMUNITY',
		text: 'Good categories turn a chaotic server into a hangout everyone actually enjoys browsing.',
	},
	{
		id: 'say-hi',
		category: 'community',
		categoryLabel: 'COMMUNITY',
		text: 'Be the friend who drops the first meme in a brand-new server.',
	},
	{
		id: 'late-night-voice',
		category: 'community',
		categoryLabel: 'COMMUNITY',
		text: 'The best gaming strategies are always invented at 2 AM in a voice channel called "Quick Match".',
	},
];

const LAST_FACT_STORAGE_KEY = 'sync.loading.last_fact_index';

function readLastFactIndex(): number {
	try {
		const raw = window.sessionStorage.getItem(LAST_FACT_STORAGE_KEY);
		if (raw === null) return -1;
		const parsed = Number.parseInt(raw, 10);
		return Number.isInteger(parsed) && parsed >= 0 && parsed < SYNC_FACTS.length ? parsed : -1;
	} catch {
		return -1;
	}
}

function writeLastFactIndex(index: number): void {
	try {
		window.sessionStorage.setItem(LAST_FACT_STORAGE_KEY, String(index));
	} catch {
		// Ignore restricted storage contexts.
	}
}

export function pickRandomSyncFact(excludeIndex?: number): {fact: SyncFact; index: number} {
	const count = SYNC_FACTS.length;
	const previousIndex = excludeIndex ?? readLastFactIndex();
	if (count <= 1) {
		writeLastFactIndex(0);
		return {fact: SYNC_FACTS[0], index: 0};
	}
	let nextIndex = Math.floor(Math.random() * count);
	if (nextIndex === previousIndex) {
		nextIndex = (nextIndex + 1 + Math.floor(Math.random() * (count - 1))) % count;
	}
	writeLastFactIndex(nextIndex);
	return {fact: SYNC_FACTS[nextIndex], index: nextIndex};
}
