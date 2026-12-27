// SPDX-License-Identifier: AGPL-3.0-or-later

import SyncNotificationsStore, {
	type DynamicIslandPositionPreset,
} from '@app/features/app/state/SyncNotificationsStore';
import Authentication from '@app/features/auth/state/Authentication';
import {Button} from '@app/features/ui/button/Button';
import styles from '@app/features/user/components/modals/tabs/DynamicIslandTab.module.css';
import {clsx} from 'clsx';
import {observer} from 'mobx-react-lite';
import {useEffect} from 'react';

const POSITION_OPTIONS: Array<{id: Exclude<DynamicIslandPositionPreset, 'custom'>; label: string}> = [
	{id: 'top-left', label: 'Top Left'},
	{id: 'top-center', label: 'Top Center'},
	{id: 'top-right', label: 'Top Right'},
	{id: 'bottom-left', label: 'Bottom Left'},
	{id: 'bottom-center', label: 'Bottom Center'},
	{id: 'bottom-right', label: 'Bottom Right'},
];

function ToggleRow({
	label,
	description,
	checked,
	onChange,
}: {
	label: string;
	description?: string;
	checked: boolean;
	onChange: (next: boolean) => void;
}) {
	return (
		<div className={styles.toggleRow}>
			<div className={styles.toggleInfo}>
				<span className={styles.toggleLabel}>{label}</span>
				{description && <span className={styles.toggleDesc}>{description}</span>}
			</div>
			<button
				type="button"
				role="switch"
				aria-checked={checked}
				aria-label={label}
				className={clsx(styles.switch, checked && styles.switchChecked)}
				onClick={() => onChange(!checked)}
			>
				<span className={styles.switchKnob} />
			</button>
		</div>
	);
}

/**
 * Account-synced customization settings for SYNC's existing Dynamic Island floating hub.
 * Preferences persist to the backend via /api/v1/sync/dynamic-island/preferences.
 */
export const DynamicIslandTab = observer(() => {
	const userId = Authentication.isAuthenticated ? Authentication.currentUserId : null;
	const {prefs, prefsSaving, prefsError} = SyncNotificationsStore;

	useEffect(() => {
		if (userId) {
			SyncNotificationsStore.startForUser(userId);
		}
	}, [userId]);

	return (
		<div className={styles.root} data-flx="user.dynamic-island-tab">
			<div className={styles.headerRow}>
				<div>
					<h2 className={styles.title}>Dynamic Island</h2>
					<p className={styles.subtitle}>
						Customize SYNC&apos;s floating activity hub for calls, uploads, unread indicators, and temporary updates. Preferences sync across your signed-in devices.
					</p>
				</div>
				<span className={styles.statusBadge}>{prefsSaving ? 'Saving…' : 'Synced to account'}</span>
			</div>

			{prefsError && (
				<div className={styles.error} role="alert">
					{prefsError}
				</div>
			)}

			<div className={styles.previewBox}>
				<div
					className={clsx(
						styles.previewPill,
						prefs.collapsedStyle === 'compact' && styles.previewPillCompact,
						prefs.collapsedStyle === 'minimal' && styles.previewPillMinimal,
					)}
				>
					<span className={styles.previewDot} aria-hidden="true" />
					{prefs.collapsedStyle === 'minimal' ? (
						<span>02:14</span>
					) : prefs.collapsedStyle === 'compact' ? (
						<span>Voice · 02:14</span>
					) : (
						<span>SYNC Voice · 02:14 · Live</span>
					)}
				</div>
			</div>

			<section className={styles.card}>
				<h3 className={styles.cardTitle}>General &amp; Appearance</h3>
				<ToggleRow
					label="Enable Dynamic Island"
					description="Show the floating pill during active calls, uploads, or temporary updates."
					checked={prefs.enabled}
					onChange={(enabled) => void SyncNotificationsStore.updatePreferences({enabled})}
				/>
				<div className={styles.selectRow}>
					<div className={styles.toggleInfo}>
						<span className={styles.toggleLabel}>Collapsed Appearance</span>
						<span className={styles.toggleDesc}>Choose how compact the resting pill looks.</span>
					</div>
				</div>
				<div className={styles.segmented} role="group" aria-label="Collapsed appearance">
					{(['pill', 'compact', 'minimal'] as const).map((style) => (
						<button
							key={style}
							type="button"
							className={clsx(styles.choiceBtn, prefs.collapsedStyle === style && styles.choiceBtnActive)}
							onClick={() => void SyncNotificationsStore.updatePreferences({collapsedStyle: style})}
						>
							{style === 'pill' ? 'Standard Pill' : style === 'compact' ? 'Compact' : 'Minimal'}
						</button>
					))}
				</div>

				<div className={styles.toggleInfo}>
					<span className={styles.toggleLabel}>Animation Intensity</span>
					<span className={styles.toggleDesc}>Respects your operating system&apos;s reduced-motion setting automatically.</span>
				</div>
				<div className={styles.segmented} role="group" aria-label="Animation intensity">
					{(['smooth', 'subtle', 'off'] as const).map((intensity) => (
						<button
							key={intensity}
							type="button"
							className={clsx(styles.choiceBtn, prefs.animationIntensity === intensity && styles.choiceBtnActive)}
							onClick={() => void SyncNotificationsStore.updatePreferences({animationIntensity: intensity})}
						>
							{intensity === 'smooth' ? 'Smooth' : intensity === 'subtle' ? 'Subtle' : 'Off'}
						</button>
					))}
				</div>
			</section>

			<section className={styles.card}>
				<h3 className={styles.cardTitle}>Screen Position</h3>
				<p className={styles.cardHint}>
					Pick a preset anchor, or grab and drag the live Dynamic Island anywhere on screen (edges snap automatically; use Shift + Arrow keys when focused).
				</p>
				<div className={styles.positionGrid} role="group" aria-label="Preferred screen position">
					{POSITION_OPTIONS.map((opt) => (
						<button
							key={opt.id}
							type="button"
							className={clsx(styles.choiceBtn, prefs.positionPreset === opt.id && styles.choiceBtnActive)}
							onClick={() =>
								void SyncNotificationsStore.updatePreferences({
									positionPreset: opt.id,
									customX: null,
									customY: null,
								})
							}
						>
							{opt.label}
						</button>
					))}
				</div>
				{prefs.positionPreset === 'custom' && (
					<div className={styles.notice}>
						Currently using a custom dragged position ({Math.round((prefs.customX ?? 0.5) * 100)}%,{' '}
						{Math.round((prefs.customY ?? 0.05) * 100)}%). Choose a preset above to snap back.
					</div>
				)}
			</section>

			<section className={styles.card}>
				<h3 className={styles.cardTitle}>Timing</h3>
				<div className={styles.selectRow}>
					<div className={styles.toggleInfo}>
						<span className={styles.toggleLabel}>Auto-collapse Delay</span>
						<span className={styles.toggleDesc}>Collapse an expanded pill automatically after inactivity.</span>
					</div>
					<select
						className={styles.select}
						value={prefs.autoCollapseSeconds}
						onChange={(e) =>
							void SyncNotificationsStore.updatePreferences({autoCollapseSeconds: Number(e.target.value)})
						}
					>
						<option value={0}>Manual only</option>
						<option value={3}>3 seconds</option>
						<option value={6}>6 seconds</option>
						<option value={10}>10 seconds</option>
						<option value={15}>15 seconds</option>
						<option value={30}>30 seconds</option>
					</select>
				</div>
				<div className={styles.selectRow}>
					<div className={styles.toggleInfo}>
						<span className={styles.toggleLabel}>Temporary Update Duration</span>
						<span className={styles.toggleDesc}>How long temporary alerts stay visible before returning to Inbox only.</span>
					</div>
					<select
						className={styles.select}
						value={prefs.tempDurationSeconds}
						onChange={(e) =>
							void SyncNotificationsStore.updatePreferences({tempDurationSeconds: Number(e.target.value)})
						}
					>
						<option value={3}>3 seconds</option>
						<option value={6}>6 seconds</option>
						<option value={10}>10 seconds</option>
						<option value={15}>15 seconds</option>
						<option value={20}>20 seconds</option>
					</select>
				</div>
			</section>

			<section className={styles.card}>
				<h3 className={styles.cardTitle}>Activities</h3>
				<ToggleRow
					label="Active Voice &amp; DM Calls"
					description="Show elapsed call duration, mute/speaking state, and quick controls when outside the call channel."
					checked={prefs.activities.calls}
					onChange={(calls) => void SyncNotificationsStore.updatePreferences({activities: {calls}})}
				/>
				<ToggleRow
					label="Incoming Calls"
					description="Show incoming call alerts with quick jump-to-call controls."
					checked={prefs.activities.incomingCalls}
					onChange={(incomingCalls) => void SyncNotificationsStore.updatePreferences({activities: {incomingCalls}})}
				/>
				<ToggleRow
					label="File Uploads"
					description="Display real active attachment upload progress."
					checked={prefs.activities.uploads}
					onChange={(uploads) => void SyncNotificationsStore.updatePreferences({activities: {uploads}})}
				/>
				<ToggleRow
					label="Unread Update Indicator"
					description="Show a compact pill when unread Official SYNC Updates are waiting in your Inbox."
					checked={prefs.activities.unreads}
					onChange={(unreads) => void SyncNotificationsStore.updatePreferences({activities: {unreads}})}
				/>
				<ToggleRow
					label="Temporary Admin Updates"
					description="Briefly surface eligible updates here. Sensitive moderation details stay hidden until expanded or opened in Inbox."
					checked={prefs.activities.adminUpdates}
					onChange={(adminUpdates) => void SyncNotificationsStore.updatePreferences({activities: {adminUpdates}})}
				/>
			</section>

			{prefs.activities.adminUpdates && (
				<section className={styles.card}>
					<h3 className={styles.cardTitle}>Notification Categories</h3>
					<ToggleRow
						label="Community Reviews"
						description="Approvals, rejections, suspensions, and change requests."
						checked={prefs.adminCategories.community}
						onChange={(community) => void SyncNotificationsStore.updatePreferences({adminCategories: {community}})}
					/>
					<ToggleRow
						label="Gifts &amp; Badges"
						description="Official badges and items granted to your account."
						checked={prefs.adminCategories.gift}
						onChange={(gift) => void SyncNotificationsStore.updatePreferences({adminCategories: {gift}})}
					/>
					<ToggleRow
						label="Warnings &amp; Account Notices"
						description="Moderation warnings and restrictions (details only shown inside Inbox or after expanding)."
						checked={prefs.adminCategories.warning}
						onChange={(warning) => void SyncNotificationsStore.updatePreferences({adminCategories: {warning}})}
					/>
					<ToggleRow
						label="Security Alerts"
						description="New device sign-ins and account security events."
						checked={prefs.adminCategories.security}
						onChange={(security) => void SyncNotificationsStore.updatePreferences({adminCategories: {security}})}
					/>
					<ToggleRow
						label="System Announcements"
						description="Account restorations and official platform notices."
						checked={prefs.adminCategories.system}
						onChange={(system) => void SyncNotificationsStore.updatePreferences({adminCategories: {system}})}
					/>
				</section>
			)}

			<div className={styles.notice}>
				On Android, active calls also use native foreground call notifications via SYNC&apos;s Android service rather than relying solely on the web pill.
			</div>

			<div className={styles.footerRow}>
				<Button
					type="button"
					variant="secondary"
					small
					disabled={prefsSaving}
					onClick={() => void SyncNotificationsStore.resetPreferences()}
				>
					Restore Default Settings
				</Button>
			</div>
		</div>
	);
});
