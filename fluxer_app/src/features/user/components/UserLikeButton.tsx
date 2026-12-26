// SPDX-License-Identifier: AGPL-3.0-or-later

import Authentication from '@app/features/auth/state/Authentication';
import {
	fetchAccountLikes,
	submitPermanentAccountLike,
} from '@app/features/auth/utils/SyncAccountRecoveryClient';
import styles from '@app/features/user/components/UserLikeButton.module.css';
import {HeartIcon} from '@phosphor-icons/react';
import clsx from 'clsx';
import {observer} from 'mobx-react-lite';
import {useCallback, useEffect, useState} from 'react';

function formatLikeCount(count: number): string {
	if (count >= 1_000_000) {
		const m = count / 1_000_000;
		return `${Number.isInteger(m) ? m : m.toFixed(1).replace(/\.0$/, '')}M`;
	}
	if (count >= 1_000) {
		const k = count / 1_000;
		return `${Number.isInteger(k) ? k : k.toFixed(1).replace(/\.0$/, '')}k`;
	}
	return String(count);
}

interface UserLikeButtonProps {
	userId: string;
	compact?: boolean;
	'data-flx'?: string;
}

export const UserLikeButton = observer(
	({userId, compact = false, 'data-flx': dataFlx = 'user.permanent-like'}: UserLikeButtonProps) => {
		const isSelf = userId === Authentication.currentUserId;
		const [count, setCount] = useState<number | null>(null);
		const [liked, setLiked] = useState(false);
		const [submitting, setSubmitting] = useState(false);
		const [feedback, setFeedback] = useState<string | null>(null);
		const [error, setError] = useState<string | null>(null);

		useEffect(() => {
			let cancelled = false;
			setCount(null);
			setLiked(false);
			setFeedback(null);
			setError(null);
			void fetchAccountLikes(userId).then((summary) => {
				if (cancelled || !summary) return;
				setCount(summary.count);
				setLiked(summary.liked_by_me);
			});
			return () => {
				cancelled = true;
			};
		}, [userId]);

		const handleLike = useCallback(async () => {
			if (isSelf || liked || submitting) return;
			setSubmitting(true);
			setError(null);
			setFeedback(null);
			try {
				const res = await submitPermanentAccountLike(userId);
				if (res.ok) {
					setCount(res.data.count);
					setLiked(true);
					setFeedback('Liked permanently');
					return;
				}
				if (res.status === 409 && res.code === 'ALREADY_LIKED') {
					if (typeof res.data?.count === 'number') setCount(res.data.count);
					setLiked(true);
					setFeedback('Already liked');
					return;
				}
				setError(res.message);
			} catch {
				setError('Network error. Try again.');
			} finally {
				setSubmitting(false);
			}
		}, [isSelf, liked, submitting, userId]);

		if (isSelf) {
			return (
				<div className={styles.wrap} data-flx={dataFlx}>
					<span
						className={clsx(styles.readOnly, compact && styles.compact)}
						title={count === null ? undefined : `${count.toLocaleString()} account likes received`}
						aria-label={`${count ?? 0} account likes received`}
						data-flx={`${dataFlx}.self-count`}
					>
						<HeartIcon size={compact ? 12 : 14} weight="fill" aria-hidden="true" />
						<span>{count === null ? '—' : `${formatLikeCount(count)} ${count === 1 ? 'Like' : 'Likes'}`}</span>
					</span>
				</div>
			);
		}

		return (
			<div className={styles.wrap} data-flx={dataFlx}>
				<div className={styles.row}>
					<button
						type="button"
						className={clsx(styles.button, liked && styles.liked, compact && styles.compact)}
						disabled={liked || submitting}
						onClick={handleLike}
						aria-pressed={liked}
						title={liked ? 'You have permanently liked this account' : 'Send a permanent like to this account'}
						data-flx={`${dataFlx}.button`}
					>
						<HeartIcon size={compact ? 12 : 14} weight={liked ? 'fill' : 'bold'} aria-hidden="true" />
						<span>{submitting ? 'Liking…' : liked ? 'Liked' : 'Like'}</span>
						<span className={styles.count} title={count === null ? undefined : count.toLocaleString()} data-flx={`${dataFlx}.count`}>
							{count === null ? '—' : formatLikeCount(count)}
						</span>
					</button>
				</div>
				{feedback && !compact && (
					<span className={styles.hint} role="status" data-flx={`${dataFlx}.feedback`}>
						{feedback}
					</span>
				)}
				{error && (
					<span className={styles.error} role="alert" data-flx={`${dataFlx}.error`}>
						{error}
					</span>
				)}
			</div>
		);
	},
);
