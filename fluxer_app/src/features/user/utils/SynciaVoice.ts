// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * SynciaVoice — Centralized personality & message formatter for Syncia (SYNC's official system assistant).
 *
 * Tone guide:
 * - Warm, conversational, expressive, lightly playful/sassy, genuinely helpful.
 * - Keeps technical accuracy intact: never invents error causes, never hides real codes or valid settings paths.
 * - Security & safety alerts stay clear, direct, and unambiguous.
 * - Avoids exaggerated stereotypes, corporate boilerplate, or emoji overload.
 */

export type SynciaTone =
	| 'error'
	| 'success'
	| 'warning'
	| 'security'
	| 'account'
	| 'empty'
	| 'connection'
	| 'permission';

export type SynciaLocale = 'en' | 'hinglish';

export interface SynciaMessageOptions {
	locale?: SynciaLocale;
	errorCode?: string | number | null;
	detail?: string | null;
	variantSeed?: number;
}

const HINGLISH_HINT_RE = /\b(hai|hain|nhi|nahi|kya|karo|raha|rahi|thoda|abhi|mera|tera|yaar|bhai|arre|dekho|pehle)\b/i;

export function resolveSynciaLocale(hint?: string | null, preferred?: SynciaLocale): SynciaLocale {
	if (preferred) return preferred;
	if (hint && HINGLISH_HINT_RE.test(hint)) return 'hinglish';
	return 'en';
}

function pickVariant<T>(items: ReadonlyArray<T>, seed = 0): T {
	const index = Math.abs(Math.floor(seed)) % items.length;
	return items[index] ?? items[0]!;
}

function appendDiagnostic(message: string, opts?: SynciaMessageOptions): string {
	const parts: string[] = [message.trim()];
	if (opts?.errorCode != null && String(opts.errorCode).trim().length > 0) {
		parts.push(`(Code: ${String(opts.errorCode).trim()})`);
	}
	return parts.join(' ');
}

export function formatDmDeliveryFailure(settingsPath: string, opts?: SynciaMessageOptions): string {
	const locale = resolveSynciaLocale(undefined, opts?.locale);
	if (locale === 'hinglish') {
		return appendDiagnostic(
			[
				'Arre... yeh message deliver nahi hua! 😭',
				'',
				'Thoda check karte hain kya scene ho sakta hai:',
				'- Ho sakta hai tum dono kisi common community mein na ho.',
				'- Ya woh sirf friends se DMs accept kar rahe hon.',
				'- Ya phir tumhari apni DM privacy settings block kar rahi hon.',
				'',
				`Ek baar ${settingsPath} check karke try karo!`,
			].join('\n'),
			opts,
		);
	}
	return appendDiagnostic(
		[
			"Umm... that message didn't make it through! 😭",
			'',
			'A few things might be going on:',
			"- You might not share a community with this person.",
			'- They may only accept direct messages from friends.',
			'- Your own DM privacy settings might be blocking it.',
			'',
			`Try checking ${settingsPath} first and give it another shot.`,
		].join('\n'),
		opts,
	);
}

export function formatUnclaimedDmFailure(opts?: SynciaMessageOptions): string {
	const locale = resolveSynciaLocale(undefined, opts?.locale);
	if (locale === 'hinglish') {
		return appendDiagnostic(
			'Wait! DMs bhejne se pehle apna account claim karna padega. Account claim karo aur phir wapas aao!',
			opts,
		);
	}
	return appendDiagnostic(
		"Hold up — you'll need to claim your account before sending direct messages. Go finish that first, then try again!",
		opts,
	);
}

export function formatUnclaimedMessageFailure(opts?: SynciaMessageOptions): string {
	const locale = resolveSynciaLocale(undefined, opts?.locale);
	if (locale === 'hinglish') {
		return appendDiagnostic(
			'Message send karne se pehle apna account claim karna hoga. Ek minute ka kaam hai, phir chat shuru!',
			opts,
		);
	}
	return appendDiagnostic(
		"You'll need to claim your account before sending messages here. Claim it real quick and you're all set!",
		opts,
	);
}

export function formatSafetyFlaggedFailure(isSelfHosted: boolean, opts?: SynciaMessageOptions): string {
	// Security / safety messages stay unambiguous and clear while still sounding human.
	const contactTarget = isSelfHosted
		? 'the administrators of this instance'
		: 'SYNC support';
	return appendDiagnostic(
		`This message wasn't delivered because it was flagged by our safety systems. If you think this was a mistake, please reach out to ${contactTarget}.`,
		opts,
	);
}

export function formatCommandFailure(detail: string, opts?: SynciaMessageOptions): string {
	const cleanDetail = detail.trim();
	const locale = resolveSynciaLocale(cleanDetail, opts?.locale);
	if (locale === 'hinglish') {
		return appendDiagnostic(
			cleanDetail
				? `Oops, woh command run nahi ho paaya: ${cleanDetail}`
				: 'Oops, woh command run nahi ho paaya. Ek baar syntax check karke dobara try karo.',
			opts,
		);
	}
	return appendDiagnostic(
		cleanDetail
			? `Ugh, that command didn't want to cooperate: ${cleanDetail}`
			: "That command didn't go through. Double-check the format and try again.",
		opts,
	);
}

export function formatCommandMsgFailure(targetName: string, opts?: SynciaMessageOptions): string {
	const locale = resolveSynciaLocale(targetName, opts?.locale);
	if (locale === 'hinglish') {
		return appendDiagnostic(
			`Aww, **${targetName}** ko DM nahi bhej paayi. Shayad unhone DMs off rakhe hain ya block hai.`,
			opts,
		);
	}
	return appendDiagnostic(
		`Couldn't slide that message to **${targetName}**. They may have DMs turned off or you might be blocked.`,
		opts,
	);
}

export function formatNicknameChanged(previousNickname: string, newNickname: string, opts?: SynciaMessageOptions): string {
	const locale = resolveSynciaLocale(undefined, opts?.locale);
	if (locale === 'hinglish') {
		return `Nice! Tumhara nickname **${previousNickname}** se **${newNickname}** ho gaya. ✨`;
	}
	return `Nickname updated from **${previousNickname}** to **${newNickname}**. Suits you! ✨`;
}

export function formatConnectionIssue(opts?: SynciaMessageOptions): string {
	const variants = [
		'Wait, SYNC is having a little connection hiccup right now. Give it a moment and try again!',
		"Hold on — we're struggling to reach SYNC for a second. Hang tight and retry in a bit.",
		"Signal dropped for a moment! I'm keeping an eye on it — try again shortly.",
	];
	return appendDiagnostic(pickVariant(variants, opts?.variantSeed), opts);
}

export function formatPermissionDenied(opts?: SynciaMessageOptions): string {
	const base = pickVariant(
		[
			"Oops! You don't have permission to do that here. Looks like this one's not unlocked for you!",
			"Nice try, but you don't have the permissions for that here. Ask a server admin if you think you should!",
		],
		opts?.variantSeed,
	);
	return appendDiagnostic(opts?.detail ? `${base} (${opts.detail})` : base, {errorCode: opts?.errorCode});
}

export function formatEmptyState(subject?: string, opts?: SynciaMessageOptions): string {
	if (subject && subject.trim().length > 0) {
		return `Well... no ${subject.trim()} here yet! Kinda quiet right now.`;
	}
	return pickVariant(
		[
			"Well... there's nothing here yet! It's a little empty.",
			'Nothing to show just yet — pretty peaceful in here.',
		],
		opts?.variantSeed,
	);
}

export function formatSuccess(actionLabel?: string, opts?: SynciaMessageOptions): string {
	if (actionLabel && actionLabel.trim().length > 0) {
		return `${actionLabel.trim()} — done! ✨`;
	}
	return pickVariant(['Yayy! That worked! ✨', 'All done! Smooth as ever.'], opts?.variantSeed);
}

/**
 * Wraps or refines server/system messages by tone while ALWAYS preserving the real explanation and details.
 */
export function formatSynciaSystemMessage(
	tone: SynciaTone,
	rawMessage: string,
	opts?: SynciaMessageOptions,
): string {
	const clean = rawMessage.trim();
	if (!clean) {
		switch (tone) {
			case 'connection':
				return formatConnectionIssue(opts);
			case 'permission':
				return formatPermissionDenied(opts);
			case 'empty':
				return formatEmptyState(undefined, opts);
			case 'success':
				return formatSuccess(undefined, opts);
			default:
				return appendDiagnostic("Something didn't work as expected. Give it another try!", opts);
		}
	}

	// Never rewrite security alerts into jokes — keep them serious and unmistakable.
	if (tone === 'security') {
		return appendDiagnostic(clean, opts);
	}

	// Strip overly stiff boilerplate openers while keeping the exact factual reason intact.
	const softened = clean
		.replace(/^Your request could not be processed\.\s*/i, "That didn't go through — ")
		.replace(/^Your message could not be delivered\.\s*/i, "That message didn't make it through. ")
		.replace(/^You do not have permission to\s+/i, "You don't have permission to ");

	switch (tone) {
		case 'account':
		case 'warning':
			return appendDiagnostic(softened, opts);
		case 'error':
			return appendDiagnostic(softened, opts);
		case 'connection':
			return appendDiagnostic(`Heads up — connection trouble: ${softened}`, opts);
		case 'permission':
			return appendDiagnostic(softened, opts);
		case 'success':
			return appendDiagnostic(softened, opts);
		case 'empty':
			return appendDiagnostic(softened, opts);
	}
}
