// SPDX-License-Identifier: AGPL-3.0-or-later

import {UserSettingsModal} from '@app/features/app/components/dialogs/LoadableSettingsModals';
import styles from '@app/features/app/components/layout/SyncAccountBindingBanner.module.css';
import Authentication from '@app/features/auth/state/Authentication';
import {
	dismissBindingReminder,
	fetchBindingReminderState,
} from '@app/features/auth/utils/SyncAccountRecoveryClient';
import * as ModalCommands from '@app/features/ui/commands/ModalCommands';
import {modal} from '@app/features/ui/commands/ModalCommands';
import {ShieldCheckIcon} from '@phosphor-icons/react';
import {observer} from 'mobx-react-lite';
import {useCallback, useEffect, useState} from 'react';

const checkedUserIds = new Set<string>();
let handledOAuthReturn = false;

/**
 * One-time dismissible security reminder shown only to existing SYNC accounts
 * (created prior to the recovery-binding rollout) that have no linked provider yet.
 * Also handles automatic return navigation back to Settings -> Connections after OAuth/OpenID callbacks.
 */
export const SyncAccountBindingBanner = observer(() => {
	const userId = Authentication.isAuthenticated ? Authentication.currentUserId : null;
	const [visible, setVisible] = useState(false);
	const [dismissing, setDismissing] = useState(false);

	useEffect(() => {
		if (!userId || handledOAuthReturn || typeof window === 'undefined') return;
		const url = new URL(window.location.href);
		if (url.searchParams.get('sync_settings') === 'connections') {
			handledOAuthReturn = true;
			ModalCommands.push(
				modal(
					() => (
						<UserSettingsModal
							initialTab="linked_accounts"
							data-flx="app.sync-integrations-return.user-settings-modal"
						/>
					),
					'user-settings',
				),
			);
		}
	}, [userId]);

	useEffect(() => {
		if (!userId || checkedUserIds.has(userId)) {
			setVisible(false);
			return;
		}
		checkedUserIds.add(userId);
		let cancelled = false;
		void fetchBindingReminderState().then((res) => {
			if (cancelled || !res.ok) return;
			if (res.data.eligible) {
				setVisible(true);
			}
		});
		return () => {
			cancelled = true;
		};
	}, [userId]);

	const handleBindAccount = useCallback(() => {
		setVisible(false);
		ModalCommands.push(
			modal(
				() => (
					<UserSettingsModal
						initialTab="account_security"
						initialSubtab="security"
						data-flx="app.sync-account-binding-banner.user-settings-modal"
					/>
				),
				'user-settings',
			),
		);
	}, []);

	const handleDismiss = useCallback(async () => {
		setDismissing(true);
		try {
			await dismissBindingReminder();
		} finally {
			setDismissing(false);
			setVisible(false);
		}
	}, []);

	if (!visible || !userId) return null;

	return (
		<aside
			className={styles.banner}
			role="region"
			aria-label="Secure Your SYNC Account"
			data-flx="app.sync-account-binding-banner"
		>
			<div className={styles.head}>
				<ShieldCheckIcon size={18} weight="fill" color="#FFE600" aria-hidden="true" />
				<h3 className={styles.title}>Secure Your SYNC Account</h3>
			</div>
			<p className={styles.body}>
				Bind your Google, Microsoft, or GitHub account to SYNC so you can recover your account if you ever forget your
				password and lose your recovery kit.
			</p>
			<div className={styles.actions}>
				<button
					type="button"
					className={styles.bindBtn}
					onClick={handleBindAccount}
					data-flx="app.sync-account-binding-banner.bind-button"
				>
					Bind Account
				</button>
				<button
					type="button"
					className={styles.dismissBtn}
					disabled={dismissing}
					onClick={() => void handleDismiss()}
					data-flx="app.sync-account-binding-banner.dismiss-button"
				>
					Dismiss
				</button>
			</div>
		</aside>
	);
});
