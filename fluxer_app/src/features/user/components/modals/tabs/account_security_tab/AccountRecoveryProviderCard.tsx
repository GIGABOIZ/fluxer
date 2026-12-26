// SPDX-License-Identifier: AGPL-3.0-or-later

import {
	authenticateWithFirebaseProvider,
	fetchRecoveryConfig,
	fetchRecoveryStatus,
	getProviderDisplayName,
	linkRecoveryProviderRequest,
	type RecoveryConfigResponse,
	type RecoveryProviderSlug,
	type RecoveryStatusResponse,
	unlinkRecoveryProviderRequest,
} from '@app/features/auth/utils/SyncAccountRecoveryClient';
import styles from '@app/features/user/components/modals/tabs/account_security_tab/AccountRecoveryProviderCard.module.css';
import {ShieldCheckIcon} from '@phosphor-icons/react';
import {observer} from 'mobx-react-lite';
import {useCallback, useEffect, useState} from 'react';

const PROVIDERS: ReadonlyArray<RecoveryProviderSlug> = ['google', 'microsoft', 'github'];

export const AccountRecoveryProviderCard = observer(() => {
	const [config, setConfig] = useState<RecoveryConfigResponse | null>(null);
	const [status, setStatus] = useState<RecoveryStatusResponse | null>(null);
	const [loading, setLoading] = useState(true);
	const [loadError, setLoadError] = useState<string | null>(null);
	const [currentPassword, setCurrentPassword] = useState('');
	const [confirmReplace, setConfirmReplace] = useState(false);
	const [acknowledgeOnlyMethod, setAcknowledgeOnlyMethod] = useState(false);
	const [busyProvider, setBusyProvider] = useState<RecoveryProviderSlug | null>(null);
	const [unlinking, setUnlinking] = useState(false);
	const [successMsg, setSuccessMsg] = useState<string | null>(null);
	const [errorMsg, setErrorMsg] = useState<string | null>(null);

	const loadState = useCallback(async () => {
		setLoading(true);
		setLoadError(null);
		try {
			const [cfgRes, stRes] = await Promise.all([fetchRecoveryConfig(), fetchRecoveryStatus()]);
			if (cfgRes.ok) {
				setConfig(cfgRes.data);
			}
			if (stRes.ok) {
				setStatus(stRes.data);
			}
			if (!cfgRes.ok && !stRes.ok) {
				setLoadError(cfgRes.message || stRes.message || 'Could not load account recovery settings.');
			} else if (!cfgRes.ok) {
				setLoadError(cfgRes.message);
			} else if (!stRes.ok) {
				setLoadError(stRes.message);
			}
		} catch {
			setLoadError('Could not load account recovery settings. Please try again.');
		} finally {
			setLoading(false);
		}
	}, []);

	useEffect(() => {
		void loadState();
	}, [loadState]);

	const handleLink = useCallback(
		async (provider: RecoveryProviderSlug) => {
			setSuccessMsg(null);
			setErrorMsg(null);
			if (!config?.configured || !config.firebase) {
				setErrorMsg('External recovery providers are not configured on this server yet.');
				return;
			}
			if (!currentPassword.trim()) {
				setErrorMsg('Enter your current SYNC password to verify this security change.');
				return;
			}
			if (status?.linked_provider && !confirmReplace) {
				setErrorMsg('Check the confirmation box below before replacing your existing recovery provider.');
				return;
			}
			setBusyProvider(provider);
			try {
				const idToken = await authenticateWithFirebaseProvider(provider, config.firebase);
				const res = await linkRecoveryProviderRequest({
					id_token: idToken,
					current_password: currentPassword,
					confirm_replace: confirmReplace,
				});
				if (!res.ok) {
					setErrorMsg(res.message);
					return;
				}
				setCurrentPassword('');
				setConfirmReplace(false);
				setSuccessMsg(
					res.data.replaced
						? `Replaced your recovery provider with ${getProviderDisplayName(res.data.linked_provider.provider)}.`
						: `Linked ${getProviderDisplayName(res.data.linked_provider.provider)} as your account recovery provider.`,
				);
				await loadState();
			} catch (err) {
				setErrorMsg(err instanceof Error ? err.message : 'Provider authentication cancelled or failed.');
			} finally {
				setBusyProvider(null);
			}
		},
		[config, confirmReplace, currentPassword, loadState, status?.linked_provider],
	);

	const handleUnlink = useCallback(async () => {
		setSuccessMsg(null);
		setErrorMsg(null);
		if (!currentPassword.trim()) {
			setErrorMsg('Enter your current SYNC password to unlink your recovery provider.');
			return;
		}
		if (status && !status.has_recovery_kit && !acknowledgeOnlyMethod) {
			setErrorMsg('Create a recovery kit first, or check the acknowledgment box before removing your only recovery method.');
			return;
		}
		setUnlinking(true);
		try {
			const res = await unlinkRecoveryProviderRequest({
				current_password: currentPassword,
				confirm_unlink: true,
				acknowledge_only_method: acknowledgeOnlyMethod,
			});
			if (!res.ok) {
				setErrorMsg(res.message);
				return;
			}
			setCurrentPassword('');
			setAcknowledgeOnlyMethod(false);
			setSuccessMsg(`Unlinked ${getProviderDisplayName(res.data.unlinked_provider)} from account recovery.`);
			await loadState();
		} finally {
			setUnlinking(false);
		}
	}, [acknowledgeOnlyMethod, currentPassword, loadState, status]);

	const linked = status?.linked_provider ?? null;
	const isConfigured = Boolean(config?.configured && config?.firebase);

	return (
		<div className={styles.card} data-flx="user.account-recovery-provider-card">
			<div className={styles.header}>
				<h3 className={styles.title}>
					<ShieldCheckIcon size={18} weight="fill" color="#FFE600" aria-hidden="true" />
					<span>Account Recovery</span>
				</h3>
				<p className={styles.desc}>
					Connect a trusted external account to recover access to SYNC if you forget your password and lose your
					recovery kit. This is only for account recovery — normal login stays username/email and password.
				</p>
			</div>

			{loading ? (
				<div className={styles.notice}>Loading recovery provider settings…</div>
			) : (
				<>
					{loadError && (
						<div className={styles.notice} role="alert" data-flx="user.account-recovery-provider-card.load-error">
							<div>{loadError}</div>
							<button
								type="button"
								className={styles.providerBtn}
								style={{marginTop: '0.5rem', height: '2rem'}}
								onClick={() => void loadState()}
							>
								Retry
							</button>
						</div>
					)}
					{linked && (
						<div className={styles.statusBox} data-flx="user.account-recovery-provider-card.linked-status">
							<div className={styles.statusText}>
								<span className={styles.statusProvider}>
									Linked: {getProviderDisplayName(linked.provider)}
								</span>
								<span className={styles.statusMeta}>
									{linked.email_masked ? `Account: ${linked.email_masked} · ` : ''}
									Linked {new Date(linked.linked_at).toLocaleDateString()}
								</span>
							</div>
						</div>
					)}

					{!isConfigured && (
						<div className={styles.notice} role="status" data-flx="user.account-recovery-provider-card.unconfigured">
							Firebase Web Auth is awaiting server configuration (
							{(config?.missing_config ?? ['SYNC_FIREBASE_WEB_API_KEY']).join(', ')}). Once configured and enabled
							for Google, Microsoft, and GitHub in Firebase Console, linking will activate automatically.
						</div>
					)}

					<form
						autoComplete="off"
						onSubmit={(e) => e.preventDefault()}
						style={{display: 'contents'}}
					>
						{/* Hidden decoy prevents browsers from autofilling saved usernames into the Settings search bar */}
						<input
							type="text"
							name="sync-recovery-username-decoy"
							autoComplete="username"
							tabIndex={-1}
							aria-hidden="true"
							style={{position: 'absolute', width: 0, height: 0, opacity: 0, pointerEvents: 'none'}}
						/>
						<label className={styles.fieldLabel}>
							<span>Current SYNC password (required to link, replace, or unlink)</span>
							<input
								type="password"
								name="sync-recovery-stepup-password"
								autoComplete="new-password"
								data-lpignore="true"
								data-1p-ignore="true"
								data-form-type="other"
								className={styles.input}
								value={currentPassword}
								onChange={(e) => setCurrentPassword(e.target.value)}
								placeholder="Enter your current SYNC password"
								data-flx="user.account-recovery-provider-card.password-input"
							/>
						</label>
					</form>

					{linked && (
						<label className={styles.checkboxRow}>
							<input
								type="checkbox"
								checked={confirmReplace}
								onChange={(e) => setConfirmReplace(e.target.checked)}
							/>
							<span>
								I confirm I want to replace {getProviderDisplayName(linked.provider)} with a different recovery
								provider.
							</span>
						</label>
					)}

					<div className={styles.providerGrid}>
						{PROVIDERS.map((provider) => (
							<button
								key={provider}
								type="button"
								className={styles.providerBtn}
								disabled={!isConfigured || busyProvider !== null || unlinking}
								onClick={() => void handleLink(provider)}
								data-flx={`user.account-recovery-provider-card.link-${provider}`}
							>
								{busyProvider === provider
									? `Connecting ${getProviderDisplayName(provider)}…`
									: linked
										? `Replace with ${getProviderDisplayName(provider)}`
										: `Link ${getProviderDisplayName(provider)}`}
							</button>
						))}
					</div>

					{linked && (
						<>
							{!status?.has_recovery_kit && (
								<label className={styles.checkboxRow}>
									<input
										type="checkbox"
										checked={acknowledgeOnlyMethod}
										onChange={(e) => setAcknowledgeOnlyMethod(e.target.checked)}
									/>
									<span>
										I understand I do not have a recovery kit saved, and removing{' '}
										{getProviderDisplayName(linked.provider)} removes my only self-service recovery method.
									</span>
								</label>
							)}
							<div className={styles.actionsRow}>
								<button
									type="button"
									className={styles.dangerBtn}
									disabled={unlinking || busyProvider !== null}
									onClick={() => void handleUnlink()}
									data-flx="user.account-recovery-provider-card.unlink-btn"
								>
									{unlinking ? 'Unlinking…' : `Unlink ${getProviderDisplayName(linked.provider)}`}
								</button>
							</div>
						</>
					)}

					{successMsg && (
						<div className={styles.successMsg} role="status">
							{successMsg}
						</div>
					)}
					{errorMsg && (
						<div className={styles.errorMsg} role="alert">
							{errorMsg}
						</div>
					)}
				</>
			)}
		</div>
	);
});
