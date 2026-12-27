// SPDX-License-Identifier: AGPL-3.0-or-later

import {UserSettingsModal} from '@app/features/app/components/dialogs/LoadableSettingsModals';
import styles from '@app/features/app/components/layout/SyncAccountBindingBanner.module.css';
import SyncNotificationsStore from '@app/features/app/state/SyncNotificationsStore';
import Authentication from '@app/features/auth/state/Authentication';
import {
	dismissBindingReminder,
	fetchBindingReminderState,
} from '@app/features/auth/utils/SyncAccountRecoveryClient';
import * as ModalCommands from '@app/features/ui/commands/ModalCommands';
import {modal} from '@app/features/ui/commands/ModalCommands';
import {ShieldCheckIcon} from '@phosphor-icons/react';
import {clsx} from 'clsx';
import {observer} from 'mobx-react-lite';
import {useCallback, useEffect, useState} from 'react';

const checkedUserIds = new Set<string>();
let handledOAuthReturn = false;

/**
 * Starts the shared SyncNotificationsStore (Inbox + Dynamic Island single source of truth),
 * handles OAuth/OpenID return navigation, and renders the one-time account recovery reminder.
 * Administrative updates now live persistently in Inbox → SYNC Updates and temporarily in Dynamic Island.
 */
export const SyncAccountBindingBanner = observer(() => {
	const userId = Authentication.isAuthenticated ? Authentication.currentUserId : null;
	const [visible, setVisible] = useState(false);
	const [dismissingReminder, setDismissingReminder] = useState(false);

	useEffect(() => {
		if (!userId) {
			SyncNotificationsStore.reset();
			return;
		}
		SyncNotificationsStore.startForUser(userId);
	}, [userId]);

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
			if (res.data.eligible) setVisible(true);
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

	const handleDismissReminder = useCallback(async () => {
		setDismissingReminder(true);
		try {
			await dismissBindingReminder();
		} finally {
			setDismissingReminder(false);
			setVisible(false);
		}
	}, []);

	if (!userId || !visible) return null;

	return (
		<div className={styles.dock} data-flx="app.sync-account-binding-banner-dock">
			<aside
				className={styles.reminderCard}
				role="region"
				aria-label="Secure Your SYNC Account"
				data-flx="app.sync-account-binding-banner"
			>
				<div className={styles.head}>
					<span className={clsx(styles.iconWrap, styles.iconCommunity)} aria-hidden="true">
						<ShieldCheckIcon size={16} weight="fill" />
					</span>
					<div className={styles.titleGroup}>
						<h3 className={styles.title}>Secure your SYNC account</h3>
					</div>
				</div>
				<p className={styles.body}>
					Bind Google, Microsoft, or GitHub to recover your account if you forget your password and lose your recovery kit.
				</p>
				<div className={styles.actions}>
					<button
						type="button"
						className={styles.primaryBtn}
						onClick={handleBindAccount}
						data-flx="app.sync-account-binding-banner.bind-button"
					>
						Bind account
					</button>
					<button
						type="button"
						className={styles.secondaryBtn}
						disabled={dismissingReminder}
						onClick={() => void handleDismissReminder()}
						data-flx="app.sync-account-binding-banner.dismiss-button"
					>
						Dismiss
					</button>
				</div>
			</aside>
		</div>
	);
});
