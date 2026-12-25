// SPDX-License-Identifier: AGPL-3.0-or-later

export type SyncFactCategory = 'feature' | 'dev_life' | 'community';

export interface SyncFact {
	readonly id: string;
	readonly category: SyncFactCategory;
	readonly categoryLabel: string;
	readonly text: string;
}

export const SYNC_FACTS: ReadonlyArray<SyncFact> = [
	{
		id: 'simple-idea',
		category: 'community',
		categoryLabel: 'TIP',
		text: 'Every great community starts with a single conversation in #general.',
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
		text: 'Voice channels support real-time voice, video, and screen sharing for your whole group.',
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
		text: 'Private channels enforce access permissions on the server so only invited roles and members can view them.',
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
		text: 'Drag and drop channels between categories, reorder them, or right-click to move them in one step.',
	},
	{
		id: 'custom-invites',
		category: 'feature',
		categoryLabel: 'FEATURE',
		text: 'Server invites support custom expiration timers, usage limits, and instant revocation.',
	},
	{
		id: 'badge-catalog',
		category: 'feature',
		categoryLabel: 'FEATURE',
		text: 'SYNC features custom profile badges, shareable profile links, and custom themes.',
	},
	{
		id: 'realtime-gateway',
		category: 'feature',
		categoryLabel: 'FEATURE',
		text: 'Channel updates, role edits, and category moves synchronize in real time with no refresh needed.',
	},
	{
		id: 'auto-call-cleanup',
		category: 'feature',
		categoryLabel: 'FEATURE',
		text: 'Empty voice calls and unanswered rings automatically clean up after 60 seconds.',
	},
	{
		id: 'worked-yesterday',
		category: 'dev_life',
		categoryLabel: 'DEV HUMOR',
		text: 'Behind every update is a developer fixing something that probably worked yesterday.',
	},
	{
		id: 'one-more-css-tweak',
		category: 'dev_life',
		categoryLabel: 'DEV HUMOR',
		text: 'Legend says the button was only off by 1 pixel. Two hours and four coffees later, it was fixed.',
	},
	{
		id: 'works-on-my-machine',
		category: 'dev_life',
		categoryLabel: 'DEV HUMOR',
		text: 'Clearing cache has magically solved 73% of imaginary bugs since the dawn of web browsers.',
	},
	{
		id: 'missing-semicolon',
		category: 'dev_life',
		categoryLabel: 'DEV HUMOR',
		text: 'No pixels were harmed while compiling this loading screen. Only a few innocent type errors.',
	},
	{
		id: 'midnight-deploy',
		category: 'dev_life',
		categoryLabel: 'DEV HUMOR',
		text: 'Pro dev tip: never say "this is a quick 5-minute fix" right before closing your laptop.',
	},
	{
		id: 'console-log-archaeology',
		category: 'dev_life',
		categoryLabel: 'DEV HUMOR',
		text: 'Somewhere in every codebase lives a heroic debug log that once saved the day.',
	},
	{
		id: 'keep-it-organized',
		category: 'community',
		categoryLabel: 'COMMUNITY',
		text: 'Clean categories turn a busy server into a hangout everyone enjoys browsing.',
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
	{
		id: 'shortcut-hint',
		category: 'feature',
		categoryLabel: 'TIP',
		text: 'Right-click any channel to jump straight to moving, muting, duplicating, or editing it.',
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
