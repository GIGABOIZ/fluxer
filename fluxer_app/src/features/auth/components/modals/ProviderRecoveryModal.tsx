// SPDX-License-Identifier: AGPL-3.0-or-later

import styles from '@app/features/auth/components/modals/ProviderRecoveryModal.module.css';
import {
	authenticateWithFirebaseProvider,
	completeForgotRecoveryRequest,
	fetchRecoveryConfig,
	getProviderDisplayName,
	type RecoveryConfigResponse,
	type RecoveryProviderSlug,
	startForgotRecoveryRequest,
	verifyForgotRecoveryRequest,
} from '@app/features/auth/utils/SyncAccountRecoveryClient';
import {useEffect, useState} from 'react';

interface ProviderRecoveryModalProps {
	onClose: () => void;
}

type RecoveryStep = 'identify' | 'verify' | 'reset' | 'done';

const PROVIDERS: ReadonlyArray<RecoveryProviderSlug> = ['google', 'microsoft', 'github'];

export function ProviderRecoveryModal({onClose}: ProviderRecoveryModalProps) {
	const [step, setStep] = useState<RecoveryStep>('identify');
	const [config, setConfig] = useState<RecoveryConfigResponse | null>(null);
	const [login, setLogin] = useState('');
	const [transactionId, setTransactionId] = useState('');
	const [resetToken, setResetToken] = useState('');
	const [newPassword, setNewPassword] = useState('');
	const [confirmPassword, setConfirmPassword] = useState('');
	const [newRecoveryKey, setNewRecoveryKey] = useState('');
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);

	useEffect(() => {
		void fetchRecoveryConfig().then((res) => {
			if (res.ok) setConfig(res.data);
		});
	}, []);

	const handleStart = async (event: React.FormEvent) => {
		event.preventDefault();
		setError(null);
		if (!login.trim()) {
			setError('Enter your SYNC username or email address.');
			return;
		}
		setBusy(true);
		try {
			const res = await startForgotRecoveryRequest(login.trim());
			if (!res.ok) {
				setError(res.message);
				return;
			}
			setTransactionId(res.data.transaction_id);
			setStep('verify');
		} finally {
			setBusy(false);
		}
	};

	const handleVerify = async (provider: RecoveryProviderSlug) => {
		setError(null);
		if (!config?.configured || !config.firebase) {
			setError('External recovery providers are not configured on this server yet.');
			return;
		}
		setBusy(true);
		try {
			const idToken = await authenticateWithFirebaseProvider(provider, config.firebase);
			const res = await verifyForgotRecoveryRequest({
				transaction_id: transactionId,
				id_token: idToken,
			});
			if (!res.ok) {
				setError(res.message);
				return;
			}
			setResetToken(res.data.reset_token);
			setStep('reset');
		} catch (err) {
			setError(err instanceof Error ? err.message : 'Verification cancelled or failed.');
		} finally {
			setBusy(false);
		}
	};

	const handleComplete = async (event: React.FormEvent) => {
		event.preventDefault();
		setError(null);
		if (newPassword.length < 8) {
			setError('Your new password must be at least 8 characters.');
			return;
		}
		if (newPassword !== confirmPassword) {
			setError('Passwords do not match.');
			return;
		}
		setBusy(true);
		try {
			const res = await completeForgotRecoveryRequest({
				transaction_id: transactionId,
				reset_token: resetToken,
				new_password: newPassword,
			});
			if (!res.ok) {
				setError(res.message);
				return;
			}
			setNewRecoveryKey(res.data.recovery_key);
			setStep('done');
		} finally {
			setBusy(false);
		}
	};

	return (
		<div className={styles.overlay} role="dialog" aria-modal="true" aria-labelledby="sync-provider-recovery-title">
			<div className={styles.panel}>
				<div className={styles.top}>
					<h2 id="sync-provider-recovery-title" className={styles.title}>
						Forgot Recovery Code?
					</h2>
					<button type="button" className={styles.closeBtn} onClick={onClose} aria-label="Close">
						×
					</button>
				</div>

				{step === 'identify' && (
					<form onSubmit={(e) => void handleStart(e)} style={{display: 'flex', flexDirection: 'column', gap: '0.85rem'}}>
						<p className={styles.desc}>
							Recover access using the Google, Microsoft, or GitHub account previously linked to this exact SYNC
							account.
						</p>
						<label className={styles.label}>
							<span>SYNC username or email</span>
							<input
								className={styles.input}
								value={login}
								onChange={(e) => setLogin(e.target.value)}
								placeholder="username or email"
								autoComplete="username"
								required
							/>
						</label>
						{error && <div className={styles.error}>{error}</div>}
						<button type="submit" className={styles.primaryBtn} disabled={busy}>
							{busy ? 'Starting verification…' : 'Continue'}
						</button>
					</form>
				)}

				{step === 'verify' && (
					<>
						<p className={styles.desc}>
							Authenticate with the exact Google, Microsoft, or GitHub account previously linked to your SYNC account.
							Email-only matches are not accepted.
						</p>
						{!config?.configured && (
							<div className={styles.notice}>
								External recovery verification is awaiting Firebase Web Auth configuration (
								{(config?.missing_config ?? ['SYNC_FIREBASE_WEB_API_KEY']).join(', ')}).
							</div>
						)}
						<div className={styles.providerList}>
							{PROVIDERS.map((provider) => (
								<button
									key={provider}
									type="button"
									className={styles.providerBtn}
									disabled={!config?.configured || busy}
									onClick={() => void handleVerify(provider)}
								>
									{busy ? 'Verifying…' : `Verify with ${getProviderDisplayName(provider)}`}
								</button>
							))}
						</div>
						{error && <div className={styles.error}>{error}</div>}
					</>
				)}

				{step === 'reset' && (
					<form
						onSubmit={(e) => void handleComplete(e)}
						style={{display: 'flex', flexDirection: 'column', gap: '0.85rem'}}
					>
						<p className={styles.desc}>
							Identity verified. Choose a new SYNC password. Completing this step will sign out existing sessions,
							generate a new recovery kit, and permanently invalidate your old recovery kit.
						</p>
						<label className={styles.label}>
							<span>New password</span>
							<input
								type="password"
								className={styles.input}
								value={newPassword}
								onChange={(e) => setNewPassword(e.target.value)}
								autoComplete="new-password"
								required
							/>
						</label>
						<label className={styles.label}>
							<span>Confirm new password</span>
							<input
								type="password"
								className={styles.input}
								value={confirmPassword}
								onChange={(e) => setConfirmPassword(e.target.value)}
								autoComplete="new-password"
								required
							/>
						</label>
						{error && <div className={styles.error}>{error}</div>}
						<button type="submit" className={styles.primaryBtn} disabled={busy}>
							{busy ? 'Resetting password…' : 'Reset Password & Rotate Recovery Kit'}
						</button>
					</form>
				)}

				{step === 'done' && (
					<>
						<p className={styles.desc}>
							Your SYNC password has been reset and all previous sessions have been signed out. Save this new
							recovery key immediately — your previous recovery kit is permanently invalid and this key will not be
							shown again.
						</p>
						<div className={styles.kitBox}>{newRecoveryKey}</div>
						<button type="button" className={styles.primaryBtn} onClick={onClose}>
							I have saved my new recovery kit
						</button>
					</>
				)}
			</div>
		</div>
	);
}
