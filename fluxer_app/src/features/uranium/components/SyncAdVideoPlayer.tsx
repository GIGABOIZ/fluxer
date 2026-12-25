// SPDX-License-Identifier: AGPL-3.0-or-later

import ActiveMediaCoordinator from '@app/features/channel/components/embeds/media/ActiveMediaCoordinator';
import styles from '@app/features/uranium/components/SyncAdVideoPlayer.module.css';
import VoiceActiveRoom from '@app/features/voice/state/VoiceActiveRoom';
import {observer} from 'mobx-react-lite';
import type React from 'react';
import {useEffect, useState} from 'react';

export interface ActiveAdSession {
	session_id: string;
	provider: string;
	mode: 'live_webhook' | 'development';
	reward_amount: number;
	expires_at: string;
}

interface SyncAdVideoPlayerProps {
	session: ActiveAdSession | null;
	adsEnabled: boolean;
	providerConfigured: boolean;
	devAdsEnabled: boolean;
	busy: boolean;
	onSkip: () => void;
	onDevComplete: () => void;
}

const DEV_PREVIEW_COUNTDOWN_SECONDS = 5;

export const SyncAdVideoPlayer: React.FC<SyncAdVideoPlayerProps> = observer(
	({session, adsEnabled, providerConfigured, devAdsEnabled, busy, onSkip, onDevComplete}) => {
		const isInVoiceCall = VoiceActiveRoom.connected || VoiceActiveRoom.connecting;
		const [elapsed, setElapsed] = useState(0);
		const [muted] = useState(true); // Never autoplay sound

		useEffect(() => {
			if (!session) {
				setElapsed(0);
				return;
			}
			// Pause any ordinary inline chat videos so the ad player stays isolated
			ActiveMediaCoordinator.pauseAll();
			setElapsed(0);
			if (session.mode !== 'development') return;
			const timer = window.setInterval(() => {
				setElapsed((prev) => Math.min(DEV_PREVIEW_COUNTDOWN_SECONDS, prev + 1));
			}, 1000);
			return () => {
				window.clearInterval(timer);
			};
		}, [session]);

		if (isInVoiceCall) {
			return (
				<div className={styles.shell} role="region" aria-label="Rewarded advertisement player">
					<div className={styles.header}>
						<span className={styles.adBadge}>AD · SPONSORED</span>
						<span className={styles.metaText}>Paused during active voice call</span>
					</div>
					<div className={styles.viewport}>
						<strong>Rewarded ads are paused while you are in a voice call.</strong>
						<span className={styles.metaText}>
							Leave the voice channel before watching an ad so your call is never interrupted.
						</span>
					</div>
				</div>
			);
		}

		if (!adsEnabled) {
			return (
				<div className={styles.shell} role="region" aria-label="Rewarded advertisement player">
					<div className={styles.header}>
						<span className={styles.adBadge}>AD · UNAVAILABLE</span>
						<span className={styles.metaText}>Disabled by administrator</span>
					</div>
					<div className={styles.viewport}>
						<strong>Rewarded ads are currently turned off.</strong>
						<span className={styles.metaText}>Normal SYNC features remain completely unaffected.</span>
					</div>
				</div>
			);
		}

		if (!providerConfigured && !devAdsEnabled) {
			return (
				<div className={styles.shell} role="region" aria-label="Rewarded advertisement player">
					<div className={styles.header}>
						<span className={styles.adBadge}>AD · NOT CONFIGURED</span>
						<span className={styles.metaText}>Provider setup required</span>
					</div>
					<div className={styles.viewport}>
						<strong>No live rewarded ad provider is connected yet.</strong>
						<span className={styles.metaText}>
							SYNC does not display fake ads. Configure a verified server-side ad provider to activate live rewards.
						</span>
					</div>
				</div>
			);
		}

		if (!session) {
			return null;
		}

		const remaining = Math.max(0, DEV_PREVIEW_COUNTDOWN_SECONDS - elapsed);
		const progressPct =
			session.mode === 'development'
				? Math.min(100, (elapsed / DEV_PREVIEW_COUNTDOWN_SECONDS) * 100)
				: 0;
		const devReady = session.mode === 'development' && remaining === 0;

		return (
			<div className={styles.shell} role="region" aria-label="Rewarded advertisement player">
				<div className={styles.header}>
					<span className={styles.adBadge}>
						{session.mode === 'development' ? 'AD TEST MODE · SPONSORED' : 'AD · SPONSORED'}
					</span>
					<span className={styles.metaText}>
						Reward: +{session.reward_amount} U &bull; {muted ? 'Muted by default' : 'Audio on'}
					</span>
				</div>

				<div className={styles.viewport}>
					{session.mode === 'development' ? (
						<>
							<strong>Development Test Session (Not a Real Advertisement)</strong>
							<span className={styles.metaText}>
								Session <code>{session.session_id}</code>
							</span>
							<span className={styles.metaText}>
								{remaining > 0
									? `Simulated verification window: ${remaining}s remaining…`
									: 'Test countdown complete. You may trigger the server-side test callback.'}
							</span>
						</>
					) : (
						<>
							<strong>Waiting for verified completion from {session.provider}</strong>
							<span className={styles.metaText}>
								Uranium is awarded only after the provider confirms completion via signed server webhook.
							</span>
						</>
					)}
				</div>

				<div className={styles.progressTrack} aria-hidden="true">
					<div className={styles.progressFill} style={{width: `${progressPct}%`}} />
				</div>

				<div className={styles.footer}>
					<button type="button" className={styles.btnSecondary} disabled={busy} onClick={onSkip}>
						Skip / Cancel
					</button>
					{session.mode === 'development' ? (
						<button
							type="button"
							className={styles.btnPrimary}
							disabled={busy || !devReady}
							onClick={onDevComplete}
						>
							{busy
								? 'Verifying…'
								: devReady
									? `Complete Test Callback (+${session.reward_amount} U)`
									: `Wait ${remaining}s`}
						</button>
					) : null}
				</div>
			</div>
		);
	},
);
