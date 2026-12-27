// SPDX-License-Identifier: AGPL-3.0-or-later

import styles from '@app/features/guild/components/modals/guild_tabs/GuildDiscoveryTab.module.css';
import SessionManager from '@app/features/platform/state/AuthSession';
import {Button} from '@app/features/ui/button/Button';
import * as ToastCommands from '@app/features/ui/commands/ToastCommands';
import {Spinner} from '@app/features/ui/components/Spinner';
import {
	DISCOVERY_DEFAULT_LANGUAGE,
	DISCOVERY_DESCRIPTION_MAX_LENGTH,
	DISCOVERY_DESCRIPTION_MIN_LENGTH,
	DISCOVERY_MAX_TAGS,
	DISCOVERY_TAG_MAX_LENGTH,
	DiscoveryCategoryLabels,
	DiscoverySupportedLanguages,
	isValidDiscoveryTag,
	normalizeDiscoveryTag,
} from '@fluxer/constants/src/DiscoveryConstants';
import {InfoIcon, WarningIcon} from '@phosphor-icons/react';
import {clsx} from 'clsx';
import type React from 'react';
import {useCallback, useEffect, useState} from 'react';

type SubmissionStatus = 'pending' | 'under_review' | 'approved' | 'rejected' | 'suspended';

interface SubmissionHistoryEntry {
	at: string;
	byUserId: string;
	byUsername: string;
	fromStatus: string;
	toStatus: string;
	note: string | null;
}

interface CommunitySubmission {
	submissionId: string;
	guildId: string;
	submittedByUserId: string;
	submittedByUsername: string;
	guildName: string;
	description: string;
	categoryType: number;
	primaryLanguage: string;
	customTags: Array<string>;
	status: SubmissionStatus;
	changesRequested: boolean;
	reviewReason: string | null;
	createdAt: string;
	updatedAt: string;
	reviewedAt: string | null;
	reviewedByUsername: string | null;
	history: Array<SubmissionHistoryEntry>;
}

const STATUS_META: Record<SubmissionStatus, {label: string; className: string}> = {
	pending: {label: 'Pending Review', className: styles.statusPending},
	under_review: {label: 'Under Review', className: styles.statusPending},
	approved: {label: 'Approved & Listed', className: styles.statusApproved},
	rejected: {label: 'Rejected', className: styles.statusRejected},
	suspended: {label: 'Suspended', className: styles.statusRemoved},
};

function authHeaders(): Record<string, string> {
	const h: Record<string, string> = {'Content-Type': 'application/json', Accept: 'application/json'};
	if (SessionManager.token) h.Authorization = SessionManager.token;
	return h;
}

const GuildDiscoveryTab: React.FC<{guildId: string}> = ({guildId}) => {
	const [loading, setLoading] = useState(true);
	const [saving, setSaving] = useState(false);
	const [withdrawing, setWithdrawing] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [submission, setSubmission] = useState<CommunitySubmission | null>(null);

	const [description, setDescription] = useState('');
	const [categoryType, setCategoryType] = useState(0);
	const [primaryLanguage, setPrimaryLanguage] = useState(DISCOVERY_DEFAULT_LANGUAGE);
	const [customTags, setCustomTags] = useState<Array<string>>([]);
	const [tagInput, setTagInput] = useState('');

	const hydrateForm = useCallback((sub: CommunitySubmission | null) => {
		if (!sub) {
			setDescription('');
			setCategoryType(0);
			setPrimaryLanguage(DISCOVERY_DEFAULT_LANGUAGE);
			setCustomTags([]);
			return;
		}
		setDescription(sub.description);
		setCategoryType(sub.categoryType);
		setPrimaryLanguage(sub.primaryLanguage || DISCOVERY_DEFAULT_LANGUAGE);
		setCustomTags(sub.customTags ?? []);
	}, []);

	const loadStatus = useCallback(async () => {
		setLoading(true);
		setError(null);
		try {
			const res = await fetch(`/api/v1/sync/communities/guilds/${encodeURIComponent(guildId)}`, {
				method: 'GET',
				headers: authHeaders(),
			});
			const data = (await res.json().catch(() => null)) as {
				submission?: CommunitySubmission | null;
				message?: string;
			} | null;
			if (!res.ok) {
				setError(data?.message ?? 'Could not load community submission status.');
			} else {
				setSubmission(data?.submission ?? null);
				hydrateForm(data?.submission ?? null);
			}
		} catch {
			setError('Network error while checking submission status.');
		} finally {
			setLoading(false);
		}
	}, [guildId, hydrateForm]);

	useEffect(() => {
		void loadStatus();
	}, [loadStatus]);

	const isSuspended = submission?.status === 'suspended';
	const hasActiveRecord = Boolean(
		submission && (submission.status === 'pending' || submission.status === 'under_review' || submission.status === 'approved'),
	);

	const handleAddTag = () => {
		const normalized = normalizeDiscoveryTag(tagInput);
		if (!normalized) return;
		if (!isValidDiscoveryTag(normalized)) {
			setError(`Tags must be 2–${DISCOVERY_TAG_MAX_LENGTH} alphanumeric characters.`);
			return;
		}
		if (customTags.includes(normalized)) {
			setTagInput('');
			return;
		}
		if (customTags.length >= DISCOVERY_MAX_TAGS) {
			setError(`Maximum ${DISCOVERY_MAX_TAGS} tags allowed.`);
			return;
		}
		setError(null);
		setCustomTags((prev) => [...prev, normalized]);
		setTagInput('');
	};

	const handleSubmit = async (e: React.FormEvent) => {
		e.preventDefault();
		const cleanDesc = description.trim();
		if (cleanDesc.length < DISCOVERY_DESCRIPTION_MIN_LENGTH || cleanDesc.length > DISCOVERY_DESCRIPTION_MAX_LENGTH) {
			setError(
				`Description must be between ${DISCOVERY_DESCRIPTION_MIN_LENGTH} and ${DISCOVERY_DESCRIPTION_MAX_LENGTH} characters.`,
			);
			return;
		}
		setSaving(true);
		setError(null);
		try {
			const method = hasActiveRecord ? 'PATCH' : 'POST';
			const res = await fetch(`/api/v1/sync/communities/guilds/${encodeURIComponent(guildId)}`, {
				method,
				headers: authHeaders(),
				body: JSON.stringify({
					description: cleanDesc,
					category_type: categoryType,
					primary_language: primaryLanguage,
					custom_tags: customTags,
					resubmit: Boolean(submission?.changesRequested || submission?.status === 'rejected'),
				}),
			});
			const data = (await res.json().catch(() => null)) as {
				submission?: CommunitySubmission;
				message?: string;
			} | null;
			if (!res.ok || !data?.submission) {
				setError(data?.message ?? 'Could not save community submission.');
				return;
			}
			setSubmission(data.submission);
			hydrateForm(data.submission);
			ToastCommands.createToast({
				type: 'success',
				children: hasActiveRecord ? 'SYNC Community listing updated' : 'Submitted to SYNC Community review',
			});
		} catch {
			setError('Network error while saving submission.');
		} finally {
			setSaving(false);
		}
	};

	const handleWithdraw = async () => {
		setWithdrawing(true);
		setError(null);
		try {
			const res = await fetch(`/api/v1/sync/communities/guilds/${encodeURIComponent(guildId)}`, {
				method: 'DELETE',
				headers: authHeaders(),
			});
			if (!res.ok) {
				const data = (await res.json().catch(() => null)) as {message?: string} | null;
				setError(data?.message ?? 'Could not withdraw submission.');
				return;
			}
			setSubmission(null);
			hydrateForm(null);
			ToastCommands.createToast({type: 'success', children: 'Submission withdrawn'});
		} catch {
			setError('Network error while withdrawing submission.');
		} finally {
			setWithdrawing(false);
		}
	};

	if (loading) {
		return (
			<div className={styles.spinnerContainer}>
				<Spinner />
			</div>
		);
	}

	const statusMeta = submission ? STATUS_META[submission.status] : null;

	return (
		<div className={styles.container}>
			<div className={styles.header}>
				<h2 className={styles.title}>SYNC Community Directory</h2>
				<p className={styles.subtitle}>
					Submit your server directly to SYNC staff for review. Once approved, it appears in the public Explore
					directory. No external services required.
				</p>
			</div>

			{error && (
				<div className={styles.warning} role="alert">
					<div className={styles.warningContent}>
						<WarningIcon size={20} weight="fill" className={styles.warningIcon} />
						<div className={styles.warningBody}>
							<p className={styles.warningText}>{error}</p>
						</div>
					</div>
				</div>
			)}

			{submission && statusMeta && (
				<div className={styles.statusCard}>
					<div className={styles.statusRow} style={{justifyContent: 'space-between', flexWrap: 'wrap'}}>
						<div style={{display: 'flex', alignItems: 'center', gap: '0.5rem'}}>
							<span className={styles.statusLabel}>Status:</span>
							<span className={clsx(styles.statusBadge, statusMeta.className)}>{statusMeta.label}</span>
							{submission.changesRequested && (
								<span className={clsx(styles.statusBadge, styles.statusPending)}>Changes Requested</span>
							)}
						</div>
						<span className={styles.helpText} style={{marginTop: 0}}>
							ID: <code>{submission.submissionId.slice(0, 8)}</code>
						</span>
					</div>
					<div className={styles.helpText} style={{marginTop: 0}}>
						Submitted {new Date(submission.createdAt).toLocaleString()}
						{submission.reviewedAt ? ` • Reviewed ${new Date(submission.reviewedAt).toLocaleString()}` : ''}
					</div>
					{submission.reviewReason && (
						<p className={styles.reviewReason}>
							<strong>Staff note:</strong> {submission.reviewReason}
						</p>
					)}
				</div>
			)}

			{isSuspended ? (
				<div className={styles.info}>
					<div className={styles.infoContent}>
						<InfoIcon size={20} weight="fill" className={styles.infoIcon} />
						<p className={styles.infoText}>
							This server&apos;s community listing is currently suspended by SYNC moderation. You cannot edit or
							re-submit while suspended.
						</p>
					</div>
				</div>
			) : (
				<form onSubmit={handleSubmit} className={styles.formCard}>
					<div>
						<label className={styles.fieldLabel} htmlFor="sync-comm-desc">
							Description ({description.length}/{DISCOVERY_DESCRIPTION_MAX_LENGTH})
						</label>
						<textarea
							id="sync-comm-desc"
							value={description}
							onChange={(e) => setDescription(e.target.value)}
							maxLength={DISCOVERY_DESCRIPTION_MAX_LENGTH}
							rows={4}
							placeholder="Describe what your community is about and why people should join..."
							style={{
								width: '100%',
								borderRadius: '0.5rem',
								padding: '0.65rem 0.75rem',
								border: '1px solid var(--background-modifier-accent)',
								background: 'var(--background-primary)',
								color: 'var(--text-primary)',
								fontFamily: 'inherit',
								fontSize: '0.875rem',
								boxSizing: 'border-box',
							}}
						/>
					</div>

					<div style={{display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(12rem, 1fr))', gap: '0.75rem'}}>
						<div>
							<label className={styles.fieldLabel} htmlFor="sync-comm-cat">
								Category
							</label>
							<select
								id="sync-comm-cat"
								value={categoryType}
								onChange={(e) => setCategoryType(Number(e.target.value))}
								style={{
									width: '100%',
									height: '2.35rem',
									borderRadius: '0.5rem',
									padding: '0 0.6rem',
									border: '1px solid var(--background-modifier-accent)',
									background: 'var(--background-primary)',
									color: 'var(--text-primary)',
								}}
							>
								{Object.entries(DiscoveryCategoryLabels).map(([id, label]) => (
									<option key={id} value={Number(id)}>
										{label}
									</option>
								))}
							</select>
						</div>

						<div>
							<label className={styles.fieldLabel} htmlFor="sync-comm-lang">
								Primary language
							</label>
							<select
								id="sync-comm-lang"
								value={primaryLanguage}
								onChange={(e) => setPrimaryLanguage(e.target.value)}
								style={{
									width: '100%',
									height: '2.35rem',
									borderRadius: '0.5rem',
									padding: '0 0.6rem',
									border: '1px solid var(--background-modifier-accent)',
									background: 'var(--background-primary)',
									color: 'var(--text-primary)',
								}}
							>
								{DiscoverySupportedLanguages.map((lang) => (
									<option key={lang.code} value={lang.code}>
										{lang.name}
									</option>
								))}
							</select>
						</div>
					</div>

					<div className={styles.tagsField}>
						<label className={styles.fieldLabel} htmlFor="sync-comm-tags">
							Tags ({customTags.length}/{DISCOVERY_MAX_TAGS})
						</label>
						{customTags.length > 0 && (
							<div className={styles.tagsList}>
								{customTags.map((tag) => (
									<span key={tag} className={styles.tagChip}>
										{tag}
										<button
											type="button"
											className={styles.tagChipRemove}
											aria-label={`Remove tag ${tag}`}
											onClick={() => setCustomTags((prev) => prev.filter((t) => t !== tag))}
										>
											×
										</button>
									</span>
								))}
							</div>
						)}
						<div className={styles.tagsInputRow}>
							<input
								id="sync-comm-tags"
								type="text"
								value={tagInput}
								maxLength={DISCOVERY_TAG_MAX_LENGTH}
								placeholder="Add a tag and press Enter"
								onChange={(e) => setTagInput(e.target.value)}
								onKeyDown={(e) => {
									if (e.key === 'Enter' || e.key === ',') {
										e.preventDefault();
										handleAddTag();
									}
								}}
								style={{
									height: '2.3rem',
									borderRadius: '0.5rem',
									padding: '0 0.7rem',
									border: '1px solid var(--background-modifier-accent)',
									background: 'var(--background-primary)',
									color: 'var(--text-primary)',
								}}
							/>
							<Button type="button" variant="secondary" onClick={handleAddTag}>
								Add
							</Button>
						</div>
					</div>

					<div className={styles.actions}>
						{hasActiveRecord && (
							<Button type="button" variant="danger" submitting={withdrawing} onClick={() => void handleWithdraw()}>
								Withdraw
							</Button>
						)}
						<Button type="submit" submitting={saving}>
							{submission?.changesRequested || submission?.status === 'rejected'
								? 'Resubmit for Review'
								: hasActiveRecord
									? 'Save Changes'
									: 'Submit to SYNC'}
						</Button>
					</div>
				</form>
			)}

			{submission && submission.history?.length > 0 && (
				<div className={styles.statusCard}>
					<h3 className={styles.fieldLabel} style={{marginBottom: 0}}>
						Submission History
					</h3>
					<div style={{display: 'flex', flexDirection: 'column', gap: '0.4rem'}}>
						{[...submission.history].reverse().map((h, i) => (
							<div key={`${h.at}-${i}`} className={styles.helpText} style={{marginTop: 0}}>
								<strong>{h.toStatus.replace('_', ' ').toUpperCase()}</strong> •{' '}
								{new Date(h.at).toLocaleString()} by {h.byUsername}
								{h.note ? ` — ${h.note}` : ''}
							</div>
						))}
					</div>
				</div>
			)}
		</div>
	);
};

export default GuildDiscoveryTab;
