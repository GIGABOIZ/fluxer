// SPDX-License-Identifier: AGPL-3.0-or-later

import SessionManager from '@app/features/platform/state/AuthSession';
import styles from '@app/features/channel/components/syncia/SynciaRichContent.module.css';
import {clsx} from 'clsx';
import type React from 'react';
import {useCallback, useEffect, useState} from 'react';

export interface ParsedSynciaAttachment {
	kind: 'image' | 'file';
	url: string;
	label: string;
}

export interface ParsedSynciaRichContent {
	cleanText: string;
	gifUrl: string | null;
	attachments: Array<ParsedSynciaAttachment>;
	pollIds: Array<string>;
}

interface SynciaPollView {
	poll_id: string;
	question: string;
	multi_select: boolean;
	closed: boolean;
	total_voters: number;
	total_votes: number;
	options: Array<{id: string; label: string; votes: number; percentage: number}>;
	my_votes: Array<string>;
}

function isSafeUrl(url: string): boolean {
	if (url.startsWith('/api/media/') || url.startsWith('/media/')) return true;
	try {
		const u = new URL(url);
		return u.protocol === 'https:' || u.protocol === 'http:';
	} catch {
		return false;
	}
}

export function parseSynciaRichContent(raw: string): ParsedSynciaRichContent {
	let gifUrl: string | null = null;
	const attachments: Array<ParsedSynciaAttachment> = [];
	const pollIds: Array<string> = [];

	const lines = raw.split('\n');
	const kept: Array<string> = [];
	for (const line of lines) {
		const trimmed = line.trim();
		const gifMatch = /^\[\[SYNC_GIF:([^\]]+)\]\]$/.exec(trimmed);
		if (gifMatch && isSafeUrl(gifMatch[1]!)) {
			gifUrl = gifMatch[1]!;
			continue;
		}
		const attMatch = /^\[\[SYNC_ATT:(image|file)\|([^|\]]+)\|([^\]]*)\]\]$/.exec(trimmed);
		if (attMatch && isSafeUrl(attMatch[2]!)) {
			attachments.push({
				kind: attMatch[1] === 'image' ? 'image' : 'file',
				url: attMatch[2]!,
				label: attMatch[3] || 'Attachment',
			});
			continue;
		}
		const pollMatch = /^\[\[SYNC_POLL:([a-zA-Z0-9_-]{4,40})\]\]$/.exec(trimmed);
		if (pollMatch) {
			pollIds.push(pollMatch[1]!);
			continue;
		}
		kept.push(line);
	}
	return {
		cleanText: kept.join('\n').trim(),
		gifUrl,
		attachments,
		pollIds,
	};
}

const SynciaPollCard: React.FC<{pollId: string}> = ({pollId}) => {
	const [poll, setPoll] = useState<SynciaPollView | null>(null);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);

	const loadPoll = useCallback(async () => {
		try {
			const res = await fetch(`/api/v1/sync/polls/${encodeURIComponent(pollId)}`, {
				headers: SessionManager.token ? {Authorization: SessionManager.token} : {},
			});
			if (!res.ok) return;
			const data = (await res.json()) as {poll?: SynciaPollView};
			if (data.poll) setPoll(data.poll);
		} catch {
			// Ignore transient load error
		}
	}, [pollId]);

	useEffect(() => {
		void loadPoll();
	}, [loadPoll]);

	const vote = async (optionId: string) => {
		if (!poll || poll.closed || busy) return;
		setBusy(true);
		setError(null);
		let nextVotes: Array<string>;
		if (poll.multi_select) {
			const set = new Set(poll.my_votes);
			if (set.has(optionId)) set.delete(optionId);
			else set.add(optionId);
			nextVotes = Array.from(set);
		} else {
			nextVotes = poll.my_votes.includes(optionId) ? [] : [optionId];
		}
		try {
			const res = await fetch(`/api/v1/sync/polls/${encodeURIComponent(pollId)}/vote`, {
				method: 'POST',
				headers: {
					'Content-Type': 'application/json',
					...(SessionManager.token ? {Authorization: SessionManager.token} : {}),
				},
				body: JSON.stringify({option_ids: nextVotes}),
			});
			const data = (await res.json()) as {poll?: SynciaPollView; message?: string};
			if (!res.ok) {
				setError(data.message || 'Could not record vote.');
				return;
			}
			if (data.poll) setPoll(data.poll);
		} catch {
			setError('Network error while voting.');
		} finally {
			setBusy(false);
		}
	};

	if (!poll) return null;

	return (
		<div className={styles.pollCard} data-flx="syncia.poll-card">
			<div className={styles.pollHeader}>
				<span className={styles.pollBadge}>
					{poll.closed ? 'Poll Closed' : poll.multi_select ? 'Syncia Poll · Multi-choice' : 'Syncia Poll'}
				</span>
			</div>
			<h4 className={styles.pollQuestion}>{poll.question}</h4>
			{poll.options.map((opt) => {
				const selected = poll.my_votes.includes(opt.id);
				return (
					<button
						key={opt.id}
						type="button"
						disabled={poll.closed || busy}
						className={clsx(styles.pollOption, selected && styles.pollOptionSelected)}
						onClick={() => void vote(opt.id)}
					>
						<span className={styles.pollFill} style={{width: `${Math.min(100, opt.percentage)}%`}} />
						<span className={styles.pollOptionLabel}>
							{selected ? '✓ ' : ''}
							{opt.label}
						</span>
						<span className={styles.pollOptionStat}>
							{opt.percentage}% ({opt.votes})
						</span>
					</button>
				);
			})}
			{error && <div className={styles.pollError}>{error}</div>}
			<div className={styles.pollFooter}>
				{poll.total_voters} {poll.total_voters === 1 ? 'vote' : 'votes'}
				{poll.closed ? ' · Final results' : ' · Tap an option to vote'}
			</div>
		</div>
	);
};

export const SynciaRichAttachments: React.FC<{parsed: ParsedSynciaRichContent}> = ({parsed}) => {
	if (!parsed.gifUrl && parsed.attachments.length === 0 && parsed.pollIds.length === 0) {
		return null;
	}
	return (
		<div className={styles.wrap}>
			{parsed.gifUrl && (
				<div className={styles.gifCard}>
					<img src={parsed.gifUrl} alt="Syncia GIF" className={styles.gifImg} loading="lazy" />
				</div>
			)}
			{parsed.attachments.map((att, idx) =>
				att.kind === 'image' ? (
					<a key={`${att.url}-${idx}`} href={att.url} target="_blank" rel="noopener noreferrer" className={styles.gifCard}>
						<img src={att.url} alt={att.label} className={styles.gifImg} loading="lazy" />
					</a>
				) : (
					<a key={`${att.url}-${idx}`} href={att.url} target="_blank" rel="noopener noreferrer" className={styles.fileCard}>
						<span>📎</span>
						<span>{att.label}</span>
					</a>
				),
			)}
			{parsed.pollIds.map((pollId) => (
				<SynciaPollCard key={pollId} pollId={pollId} />
			))}
		</div>
	);
};
