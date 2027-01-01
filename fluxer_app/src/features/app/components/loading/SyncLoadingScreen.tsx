// SPDX-License-Identifier: AGPL-3.0-or-later

import styles from '@app/features/app/components/loading/SyncLoadingScreen.module.css';
import {pickRandomSyncFact, type SyncFact} from '@app/features/app/config/SyncFacts';
import synciaWaveUrl from '@app/media/images/syncia/syncia-wave.png';
import syncLogoUrl from '@app/media/images/sync-logo.png';
import {useCallback, useEffect, useState} from 'react';
import ReactDOM from 'react-dom/client';

export interface SyncLoadingState {
	readonly label: string;
	readonly completedSteps: number;
	readonly totalSteps: number;
	readonly exiting: boolean;
	readonly error: string | null;
}

const MIN_DISPLAY_MS = 0;
const SLOW_CONNECTION_MS = 4500;
const AUTO_DISMISS_SAFETY_MS = 10000;
const EXIT_TRANSITION_MS = 160;

export function SyncLoadingScreen({
	state,
	onDismiss,
}: {
	readonly state: SyncLoadingState;
	readonly onDismiss: () => void;
}) {
	const [factState, setFactState] = useState<{fact: SyncFact; index: number}>(() => pickRandomSyncFact());
	const [isSlow, setIsSlow] = useState(false);

	useEffect(() => {
		const timer = window.setTimeout(() => setIsSlow(true), SLOW_CONNECTION_MS);
		return () => window.clearTimeout(timer);
	}, []);

	const handleNextFact = useCallback(() => {
		setFactState((prev) => pickRandomSyncFact(prev.index));
	}, []);

	const safeTotal = Math.max(1, state.totalSteps);
	const clampedCompleted = Math.min(Math.max(0, state.completedSteps), safeTotal);
	const percent = Math.round((clampedCompleted / safeTotal) * 100);

	return (
		<div
			className={`${styles.overlay} ${state.exiting ? styles.overlayExiting : ''}`}
			role="status"
			aria-live="polite"
			aria-busy={!state.exiting}
			data-flx="app.sync-loading-screen.overlay"
		>
			<div className={styles.shell} data-flx="app.sync-loading-screen.card">
				<div className={styles.brandRow}>
					<div className={styles.logoFrame}>
						<img
							src={syncLogoUrl}
							alt="SYNC logo"
							className={styles.logoImage}
							draggable={false}
							decoding="async"
						/>
					</div>
					<h1 className={styles.brandTitle}>SYNC</h1>
				</div>

				<div className={styles.mascotRow}>
					<div className={styles.mascotBadge} aria-hidden="true">
						<img
							src={synciaWaveUrl}
							alt=""
							className={styles.mascotSprite}
							draggable={false}
							decoding="async"
						/>
					</div>
					<div className={styles.stageText}>
						<span className={styles.stageLabel}>{state.label}</span>
						<span className={styles.stageCounter}>
							Step {clampedCompleted} of {safeTotal}
						</span>
					</div>
				</div>

				<div
					className={styles.progressTrack}
					role="progressbar"
					aria-valuemin={0}
					aria-valuemax={safeTotal}
					aria-valuenow={clampedCompleted}
					aria-valuetext={`${state.label} (${clampedCompleted} of ${safeTotal})`}
				>
					<div className={styles.progressFill} style={{width: `${percent}%`}}>
						<span className={styles.progressShimmer} aria-hidden="true" />
					</div>
				</div>

				<div className={styles.factSection} data-flx="app.sync-loading-screen.fact-card">
					<div className={styles.factHeader}>
						<span className={styles.factBadge}>{factState.fact.categoryLabel}</span>
						<button
							type="button"
							className={styles.nextFactButton}
							onClick={handleNextFact}
							data-flx="app.sync-loading-screen.next-fact"
						>
							Next
						</button>
					</div>
					<p key={factState.fact.id} className={styles.factText}>
						{factState.fact.text}
					</p>
				</div>

				{(isSlow || state.error !== null) && !state.exiting ? (
					<div className={styles.slowNotice} data-flx="app.sync-loading-screen.slow-notice">
						<p className={styles.slowNoticeText}>
							{state.error ?? 'Connection is taking longer than usual.'}
						</p>
						<div className={styles.noticeActions}>
							<button
								type="button"
								className={styles.retryButton}
								onClick={() => window.location.reload()}
								data-flx="app.sync-loading-screen.retry"
							>
								Reload
							</button>
							{state.error === null ? (
								<button
									type="button"
									className={styles.nextFactButton}
									onClick={onDismiss}
									data-flx="app.sync-loading-screen.continue"
								>
									Continue
								</button>
							) : null}
						</div>
					</div>
				) : null}
			</div>
		</div>
	);
}

const OVERLAY_CONTAINER_ID = 'sync-loading-overlay';
let activeCleanup: (() => void) | null = null;

export interface SyncLoadingController {
	setStage(completedSteps: number, label: string): void;
	fail(message: string): void;
	finish(options?: {immediate?: boolean}): void;
}

export function mountSyncLoadingOverlay(totalSteps: number, initialLabel: string): SyncLoadingController {
	if (activeCleanup !== null) {
		activeCleanup();
	}
	let state: SyncLoadingState = {
		label: initialLabel,
		completedSteps: 0,
		totalSteps,
		exiting: false,
		error: null,
	};
	const mountedAt = Date.now();
	let unmounted = false;
	let exitTimer: number | null = null;
	let minDisplayTimer: number | null = null;
	let safetyTimer: number | null = null;

	const existing = document.getElementById(OVERLAY_CONTAINER_ID);
	if (existing !== null) {
		existing.remove();
	}
	const container = document.createElement('div');
	container.id = OVERLAY_CONTAINER_ID;
	document.body.appendChild(container);
	const root = ReactDOM.createRoot(container);

	const cleanup = () => {
		if (unmounted) return;
		unmounted = true;
		if (activeCleanup === cleanup) {
			activeCleanup = null;
		}
		if (exitTimer !== null) {
			window.clearTimeout(exitTimer);
			exitTimer = null;
		}
		if (minDisplayTimer !== null) {
			window.clearTimeout(minDisplayTimer);
			minDisplayTimer = null;
		}
		if (safetyTimer !== null) {
			window.clearTimeout(safetyTimer);
			safetyTimer = null;
		}
		root.unmount();
		container.remove();
	};
	activeCleanup = cleanup;

	const startExit = () => {
		if (unmounted || state.exiting) return;
		if (minDisplayTimer !== null) {
			window.clearTimeout(minDisplayTimer);
			minDisplayTimer = null;
		}
		if (safetyTimer !== null) {
			window.clearTimeout(safetyTimer);
			safetyTimer = null;
		}
		state = {...state, completedSteps: state.totalSteps, label: 'Ready', exiting: true};
		render();
		exitTimer = window.setTimeout(cleanup, EXIT_TRANSITION_MS);
	};

	const render = () => {
		if (unmounted) return;
		root.render(<SyncLoadingScreen state={state} onDismiss={startExit} />);
	};

	const finish = (options?: {immediate?: boolean}) => {
		if (unmounted) return;
		if (options?.immediate) {
			cleanup();
			return;
		}
		if (state.exiting) return;
		const elapsed = Date.now() - mountedAt;
		const remaining = Math.max(0, MIN_DISPLAY_MS - elapsed);
		state = {...state, completedSteps: state.totalSteps, label: 'Ready'};
		render();
		if (remaining > 0) {
			if (minDisplayTimer === null) {
				minDisplayTimer = window.setTimeout(startExit, remaining);
			}
			return;
		}
		startExit();
	};

	safetyTimer = window.setTimeout(() => {
		startExit();
	}, AUTO_DISMISS_SAFETY_MS);

	render();

	return {
		setStage(completedSteps: number, label: string) {
			if (unmounted || state.exiting) return;
			state = {...state, completedSteps, label};
			render();
		},
		fail(message: string) {
			if (unmounted) return;
			if (minDisplayTimer !== null) {
				window.clearTimeout(minDisplayTimer);
				minDisplayTimer = null;
			}
			if (safetyTimer !== null) {
				window.clearTimeout(safetyTimer);
				safetyTimer = null;
			}
			state = {...state, exiting: false, error: message};
			render();
		},
		finish,
	};
}
