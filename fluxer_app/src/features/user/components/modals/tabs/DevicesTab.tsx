// SPDX-License-Identifier: AGPL-3.0-or-later

import * as Modal from '@app/features/app/components/dialogs/Modal';
import {
	SettingsTabContainer,
	SettingsTabContent,
	SettingsTabSection,
} from '@app/features/app/components/dialogs/shared/SettingsTabLayout';
import {StatusSlate} from '@app/features/app/components/dialogs/shared/StatusSlate';
import {useElementOverflow} from '@app/features/app/hooks/useTextOverflow';
import * as AuthSessionCommands from '@app/features/auth/commands/AuthSessionCommands';
import {DeviceRevokeModal} from '@app/features/auth/components/modals/DeviceRevokeModal';
import type {AuthSession} from '@app/features/auth/models/AuthSession';
import AuthSessionState from '@app/features/auth/state/AuthSession';
import {TRY_AGAIN_DESCRIPTOR, UNKNOWN_DESCRIPTOR} from '@app/features/i18n/utils/CommonMessageDescriptors';
import {formatTimestamp} from '@app/features/messaging/utils/markdown/DateFormatter';
import {TimestampStyle} from '@app/features/messaging/utils/markdown/parser/Enums';
import {currentInstanceTarget, type InstanceHTTPTarget} from '@app/features/platform/transport/InstanceHTTP';
import {Button} from '@app/features/ui/button/Button';
import * as ModalCommands from '@app/features/ui/commands/ModalCommands';
import {modal} from '@app/features/ui/commands/ModalCommands';
import {Spinner} from '@app/features/ui/components/Spinner';
import {Tooltip} from '@app/features/ui/tooltip/Tooltip';
import {
	getSelectableItemProps,
	SelectionCheckbox,
	type SelectionToggleHandler,
	selectOnShiftActivation,
	selectOnShiftClick,
	useSelectableSettingsList,
} from '@app/features/user/components/modals/tabs/components/SelectableSettingsList';
import styles from '@app/features/user/components/modals/tabs/DevicesTab.module.css';
import {
	CLEAR_SELECTION_DESCRIPTOR,
	REVOKE_DEVICE_DESCRIPTOR,
	UNKNOWN_DEVICE_DESCRIPTOR,
} from '@app/features/user/utils/UserMessageDescriptors';
import type {I18n} from '@lingui/core';
import {msg} from '@lingui/core/macro';
import {Trans, useLingui} from '@lingui/react/macro';
import {DeviceMobileIcon, InfoIcon, MonitorIcon, WifiSlashIcon, XIcon} from '@phosphor-icons/react';
import {clsx} from 'clsx';
import {observer} from 'mobx-react-lite';
import type React from 'react';
import {useCallback, useEffect, useMemo, useState} from 'react';

const VIEW_DEVICE_DETAILS_DESCRIPTOR = msg({
	message: 'View details',
	comment: 'Tooltip and accessibility label for opening a linked device details modal.',
});
const NETWORK_ERROR_DESCRIPTOR = msg({
	message: 'Network error',
	comment: 'Error message in the devices tab.',
});
const WE_RE_HAVING_TROUBLE_CONNECTING_TO_THE_SPACE_DESCRIPTOR = msg({
	message: "We're having trouble connecting to the space-time continuum. Check your connection and try again.",
	comment: 'Error message in the devices tab.',
});

const SIGN_OUT_SELECTED_DEVICES_DESCRIPTOR = msg({
	message: 'Sign out {deviceCount, plural, one {# device} other {# devices}}',
	comment: 'Danger button in the devices tab. Signs out the currently selected devices.',
});

const StatusDot = observer(() => (
	<div aria-hidden={true} className={styles.statusDot} data-flx="user.devices-tab.status-dot.status-dot" />
));

function getAuthSessionSelectionId(authSession: AuthSession): string {
	return authSession.id;
}

function formatAuthSessionLastUsed(authSession: AuthSession, i18n: I18n): string {
	if (!authSession.approxLastUsedAt) return i18n._(UNKNOWN_DESCRIPTOR);
	return formatTimestamp(Math.floor(authSession.approxLastUsedAt.getTime() / 1000), TimestampStyle.RelativeTime, i18n);
}

function formatAuthSessionCreated(authSession: AuthSession, i18n: I18n): string {
	if (!authSession.createdAt) return i18n._(UNKNOWN_DESCRIPTOR);
	return formatTimestamp(Math.floor(authSession.createdAt.getTime() / 1000), TimestampStyle.ShortDateTime, i18n);
}

function formatDeviceTitle(authSession: AuthSession, i18n: I18n): {primary: string; secondary: string | null} {
	const fallbackOs = authSession.clientOs ?? i18n._(UNKNOWN_DEVICE_DESCRIPTOR);
	const primary = authSession.clientDeviceModel ?? fallbackOs;
	if (!authSession.clientBrowser) {
		return {primary: authSession.clientPlatform ?? primary, secondary: authSession.clientDeviceModel && authSession.clientOs ? authSession.clientOs : null};
	}
	const browserLabel = authSession.clientBrowserVersion
		? `${authSession.clientBrowser} ${authSession.clientBrowserVersion}`
		: authSession.clientBrowser;
	return {primary, secondary: browserLabel};
}

const DeviceMetadataLine = ({value, dataFlx}: {value: string; dataFlx: string}) => {
	const [element, setElement] = useState<HTMLSpanElement | null>(null);
	const isOverflowing = useElementOverflow(element);
	const content = (
		<span ref={setElement} className={styles.metadataLine} data-flx={dataFlx}>
			{value}
		</span>
	);
	return (
		<Tooltip text={isOverflowing ? value : ''} maxWidth="xl" data-flx={`${dataFlx}.tooltip`}>
			{content}
		</Tooltip>
	);
};

const DeviceDetailRow = ({
	label,
	children,
	dataFlx,
}: {
	label: React.ReactNode;
	children: React.ReactNode;
	dataFlx: string;
}) => (
	<div className={styles.deviceDetailRow} data-flx={dataFlx}>
		<div className={styles.deviceDetailLabel} data-flx={`${dataFlx}.label`}>
			{label}
		</div>
		<div className={styles.deviceDetailValue} data-flx={`${dataFlx}.value`}>
			{children}
		</div>
	</div>
);

const DeviceDetailsModal = observer(({authSession, isCurrent}: {authSession: AuthSession; isCurrent: boolean}) => {
	const {i18n} = useLingui();
	const titleParts = formatDeviceTitle(authSession, i18n);
	const clientOs = authSession.clientOs ?? i18n._(UNKNOWN_DEVICE_DESCRIPTOR);
	const browserLabel = authSession.clientBrowser
		? `${authSession.clientBrowser}${authSession.clientBrowserVersion ? ` ${authSession.clientBrowserVersion}` : ''}`
		: authSession.clientPlatform ?? i18n._(UNKNOWN_DESCRIPTOR);
	return (
		<Modal.Root size="small" centered data-flx="user.devices-tab.device-details-modal.modal-root">
			<Modal.Header title={<Trans>Session details</Trans>} data-flx="user.devices-tab.device-details-modal.header" />
			<Modal.Content data-flx="user.devices-tab.device-details-modal.content">
				<Modal.ContentLayout data-flx="user.devices-tab.device-details-modal.content-layout">
					<div className={styles.deviceDetailList} data-flx="user.devices-tab.device-details-modal.detail-list">
						<DeviceDetailRow label={<Trans>Device</Trans>} dataFlx="user.devices-tab.device-details-modal.device">
							{titleParts.primary}
						</DeviceDetailRow>
						<DeviceDetailRow label={<Trans>Operating system</Trans>} dataFlx="user.devices-tab.device-details-modal.os">
							{clientOs}
						</DeviceDetailRow>
						<DeviceDetailRow label={<Trans>Client / Browser</Trans>} dataFlx="user.devices-tab.device-details-modal.client">
							{browserLabel}
						</DeviceDetailRow>
						{authSession.clientLocation && (
							<DeviceDetailRow
								label={<Trans>Approx. location</Trans>}
								dataFlx="user.devices-tab.device-details-modal.location"
							>
								<span>{authSession.clientLocation}</span>
								<div className={styles.locationDisclosure}>
									<Trans>Approximate location based on IP address (not GPS).</Trans>
								</div>
							</DeviceDetailRow>
						)}
						{authSession.maskedIp && (
							<DeviceDetailRow label={<Trans>IP address</Trans>} dataFlx="user.devices-tab.device-details-modal.ip">
								<span className={styles.deviceDetailMono} data-flx="user.devices-tab.device-details-modal.ip-text">
									{authSession.maskedIp}
								</span>
							</DeviceDetailRow>
						)}
						<DeviceDetailRow label={<Trans>Signed in</Trans>} dataFlx="user.devices-tab.device-details-modal.signed-in">
							{formatAuthSessionCreated(authSession, i18n)}
						</DeviceDetailRow>
						<DeviceDetailRow label={<Trans>Last active</Trans>} dataFlx="user.devices-tab.device-details-modal.last-used">
							{isCurrent ? <Trans>Active now (this device)</Trans> : formatAuthSessionLastUsed(authSession, i18n)}
						</DeviceDetailRow>
					</div>
				</Modal.ContentLayout>
			</Modal.Content>
		</Modal.Root>
	);
});

interface AuthSessionProps {
	authSession: AuthSession;
	target: InstanceHTTPTarget;
	isCurrent?: boolean;
	isSelected?: boolean;
	onSelect?: SelectionToggleHandler;
	index?: number;
	selectionMode?: boolean;
}

const AuthSessionItem: React.FC<AuthSessionProps> = observer(
	({authSession, target, isCurrent = false, isSelected, onSelect, index, selectionMode}) => {
		const {i18n} = useLingui();
		const titleParts = formatDeviceTitle(authSession, i18n);
		const isMobile = authSession.clientDevice === 'mobile';
		const isSelectionInteractive = Boolean(selectionMode && !isCurrent && onSelect && index !== undefined);
		const openRevokeModal = () => {
			ModalCommands.push(
				modal(() => (
					<DeviceRevokeModal
						sessionIdHashes={[authSession.id]}
						target={target}
						data-flx="user.devices-tab.auth-session-item.device-revoke-modal"
					/>
				)),
			);
		};
		const openDetailsModal = () => {
			ModalCommands.push(
				modal(() => (
					<DeviceDetailsModal
						authSession={authSession}
						isCurrent={isCurrent}
						data-flx="user.devices-tab.open-details-modal.device-details-modal"
					/>
				)),
			);
		};
		const handleRevokeClick = (event: React.MouseEvent<HTMLButtonElement>) => {
			if (selectOnShiftClick(event, authSession.id, index, onSelect)) return;
			openRevokeModal();
		};
		const handleRevokeKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>) => {
			selectOnShiftActivation(event, authSession.id, index, onSelect);
		};
		const selectionItemProps = getSelectableItemProps({
			enabled: Boolean(selectionMode && !isCurrent),
			id: authSession.id,
			index,
			selected: isSelected,
			onSelect,
		});
		const metadataLine = [
			authSession.clientLocation ? `~${authSession.clientLocation}` : null,
			authSession.createdAt ? `Signed in ${formatAuthSessionCreated(authSession, i18n)}` : null,
			isCurrent ? null : `Active ${formatAuthSessionLastUsed(authSession, i18n)}`,
		]
			.filter((value): value is string => Boolean(value))
			.join(' · ');
		return (
			<div
				className={clsx(styles.authSession, isSelectionInteractive && styles.authSessionSelectable)}
				data-flx="user.devices-tab.auth-session-item.auth-session"
				{...selectionItemProps}
			>
				<div className={styles.authSessionContent} data-flx="user.devices-tab.auth-session-item.auth-session-content">
					<div className={styles.iconContainer} data-flx="user.devices-tab.auth-session-item.icon-container">
						{isMobile ? (
							<DeviceMobileIcon className={styles.icon} data-flx="user.devices-tab.auth-session-item.icon" />
						) : (
							<MonitorIcon className={styles.icon} data-flx="user.devices-tab.auth-session-item.icon--2" />
						)}
					</div>
					<div className={styles.authSessionInfo} data-flx="user.devices-tab.auth-session-item.auth-session-info">
						<span className={styles.authSessionTitle} data-flx="user.devices-tab.auth-session-item.auth-session-title">
							{!titleParts.secondary ? (
								titleParts.primary
							) : (
								<>
									{titleParts.primary}
									<StatusDot data-flx="user.devices-tab.auth-session-item.status-dot" />
									{titleParts.secondary}
								</>
							)}
							{isCurrent && (
								<span className={styles.currentBadge}>
									<Trans>This device</Trans>
								</span>
							)}
						</span>
						{metadataLine && (
							<div
								className={styles.authSessionLocation}
								data-flx="user.devices-tab.auth-session-item.auth-session-location"
							>
								<DeviceMetadataLine
									value={metadataLine}
									dataFlx="user.devices-tab.auth-session-item.metadata-line"
								/>
							</div>
						)}
					</div>
				</div>
				<div className={styles.authSessionActions} data-flx="user.devices-tab.auth-session-item.auth-session-actions">
					{!selectionMode && (
						<Tooltip
							text={i18n._(VIEW_DEVICE_DETAILS_DESCRIPTOR)}
							data-flx="user.devices-tab.auth-session-item.tooltip.details"
						>
							<Button
								type="button"
								square
								compact
								variant="secondary"
								aria-label={i18n._(VIEW_DEVICE_DETAILS_DESCRIPTOR)}
								onClick={openDetailsModal}
								className={styles.infoButton}
								icon={
									<InfoIcon
										className={styles.actionIcon}
										weight="bold"
										data-flx="user.devices-tab.auth-session-item.info-icon"
									/>
								}
								data-flx="user.devices-tab.auth-session-item.details-button.push"
							/>
						</Tooltip>
					)}
					{!isCurrent && !selectionMode && (
						<Tooltip
							text={i18n._(REVOKE_DEVICE_DESCRIPTOR)}
							data-flx="user.devices-tab.auth-session-item.tooltip.revoke"
						>
							<Button
								type="button"
								compact
								variant="danger"
								aria-label={i18n._(REVOKE_DEVICE_DESCRIPTOR)}
								aria-keyshortcuts="Shift+Enter Shift+Space"
								onClick={handleRevokeClick}
								onKeyDown={handleRevokeKeyDown}
								className={styles.logoutBtn}
								leftIcon={
									<XIcon
										className={styles.actionIcon}
										weight="bold"
										data-flx="user.devices-tab.auth-session-item.revoke-icon"
									/>
								}
								data-flx="user.devices-tab.auth-session-item.revoke-button.push"
							>
								<Trans>Log out</Trans>
							</Button>
						</Tooltip>
					)}
					{selectionMode && !isCurrent && (
						<SelectionCheckbox checked={!!isSelected} data-flx="user.devices-tab.auth-session-item.custom-checkbox" />
					)}
				</div>
			</div>
		);
	},
);

const DevicesTabContent: React.FC = observer(() => {
	const {i18n} = useLingui();
	const [authSessionTarget] = useState(currentInstanceTarget);
	const authSessionIdHash = AuthSessionState.authSessionIdHash;
	const authSessions = AuthSessionState.authSessions;
	const fetchStatus = AuthSessionState.fetchStatus;
	const otherDevices = useMemo(
		() => authSessions.filter((authSession) => authSession.id !== authSessionIdHash),
		[authSessionIdHash, authSessions],
	);
	const {
		selectedIds: selectedDevices,
		selectedIdList: selectedDeviceIds,
		itemIds: otherDeviceIds,
		selectionMode,
		selectAllShortcutLabel,
		clearSelection,
		toggleSelection: toggleDevice,
	} = useSelectableSettingsList({
		items: otherDevices,
		getId: getAuthSessionSelectionId,
	});
	useEffect(() => {
		AuthSessionCommands.fetch(authSessionTarget);
	}, [authSessionTarget]);
	const openSelectedDevicesRevokeModal = useCallback(() => {
		if (selectedDeviceIds.length === 0) return;
		ModalCommands.push(
			modal(() => (
				<DeviceRevokeModal
					sessionIdHashes={selectedDeviceIds}
					target={authSessionTarget}
					data-flx="user.devices-tab.selected-device-revoke-modal"
				/>
			)),
		);
	}, [authSessionTarget, selectedDeviceIds]);
	const openAllOtherDevicesRevokeModal = useCallback(() => {
		if (otherDeviceIds.length === 0) return;
		ModalCommands.push(
			modal(() => (
				<DeviceRevokeModal
					sessionIdHashes={otherDeviceIds}
					target={authSessionTarget}
					data-flx="user.devices-tab.all-other-devices-revoke-modal"
				/>
			)),
		);
	}, [authSessionTarget, otherDeviceIds]);
	if (fetchStatus === 'idle' || fetchStatus === 'pending') {
		const loadingState = (
			<div className={styles.loadingContainer} data-flx="user.devices-tab.loading-container">
				<Spinner data-flx="user.devices-tab.spinner" />
			</div>
		);
		return <Modal.Content data-flx="user.devices-tab.modal-content.loading">{loadingState}</Modal.Content>;
	}
	const currentSession = authSessions.find((authSession) => authSession.id === authSessionIdHash);
	if (fetchStatus === 'error' || !currentSession) {
		const errorState = (
			<StatusSlate
				Icon={WifiSlashIcon}
				title={i18n._(NETWORK_ERROR_DESCRIPTOR)}
				description={i18n._(WE_RE_HAVING_TROUBLE_CONNECTING_TO_THE_SPACE_DESCRIPTOR)}
				actions={[{text: i18n._(TRY_AGAIN_DESCRIPTOR), onClick: () => AuthSessionCommands.fetch(authSessionTarget)}]}
				fullHeight
				data-flx="user.devices-tab.slate.fetch"
			/>
		);
		return <Modal.Content data-flx="user.devices-tab.modal-content.error">{errorState}</Modal.Content>;
	}
	const devicesContent = (
		<>
			<SettingsTabSection title={<Trans>Current device</Trans>} data-flx="user.devices-tab.current-device">
				<AuthSessionItem
					authSession={currentSession}
					target={authSessionTarget}
					isCurrent={true}
					data-flx="user.devices-tab.auth-session-item"
				/>
			</SettingsTabSection>
			{otherDevices.length > 0 && (
				<SettingsTabSection
					title={<Trans>Other devices</Trans>}
					className={styles.compactDeviceSubsection}
					data-flx="user.devices-tab.other-devices"
				>
					<div className={styles.deviceListBody} data-flx="user.devices-tab.device-list-body">
						<p className={styles.selectionHint} data-flx="user.devices-tab.selection-hint">
							<Trans>
								Hold Shift and press X to mark devices for sign-out. Press {selectAllShortcutLabel} to select all.
							</Trans>
						</p>
						<div className={styles.devicesGrid} data-flx="user.devices-tab.devices-grid">
							{otherDevices.map((authSession, index) => (
								<AuthSessionItem
									key={authSession.id}
									authSession={authSession}
									target={authSessionTarget}
									isSelected={selectedDevices.has(authSession.id)}
									onSelect={toggleDevice}
									index={index}
									selectionMode={selectionMode}
									data-flx="user.devices-tab.auth-session-item.toggle-device"
								/>
							))}
						</div>
					</div>
				</SettingsTabSection>
			)}
		</>
	);
	return (
		<>
			<Modal.Content data-flx="user.devices-tab.modal-content">
				<SettingsTabContainer data-flx="user.devices-tab.modal-settings-tab-container">
					<SettingsTabContent data-flx="user.devices-tab.modal-settings-tab-content">
						<p className={styles.privacyNote}>
							<Trans>
								Device labels are derived from your browser or app User-Agent and may be generic. Any location shown is approximate and IP-based (not GPS).
							</Trans>
						</p>
						{devicesContent}
					</SettingsTabContent>
				</SettingsTabContainer>
			</Modal.Content>
			{(selectionMode || otherDeviceIds.length >= 1) && (
				<Modal.Footer data-flx="user.devices-tab.modal-footer">
					{selectionMode && (
						<Button variant="secondary" onClick={clearSelection} data-flx="user.devices-tab.button.clear-selection">
							{i18n._(CLEAR_SELECTION_DESCRIPTOR)}
						</Button>
					)}
					{selectionMode ? (
						<Button
							variant="danger"
							onClick={openSelectedDevicesRevokeModal}
							data-flx="user.devices-tab.button.sign-out-selected"
						>
							{i18n._(SIGN_OUT_SELECTED_DEVICES_DESCRIPTOR, {deviceCount: selectedDeviceIds.length})}
						</Button>
					) : null}
					{!selectionMode && otherDeviceIds.length >= 1 ? (
						<Button
							variant="danger"
							onClick={openAllOtherDevicesRevokeModal}
							data-flx="user.devices-tab.button.sign-out-all-other"
						>
							<Trans>Log out all other devices</Trans>
						</Button>
					) : null}
				</Modal.Footer>
			)}
		</>
	);
});

export const LinkedDevicesManagementModal = observer(() => (
	<Modal.Root size="medium" centered data-flx="user.devices-tab.linked-devices-management-modal.modal-root">
		<Modal.Header
			title={<Trans>Devices &amp; Active Sessions</Trans>}
			data-flx="user.devices-tab.linked-devices-management-modal.modal-header"
		/>
		<DevicesTabContent data-flx="user.devices-tab.linked-devices-management-modal.devices-tab-content" />
	</Modal.Root>
));

/**
 * Inline Devices & Active Sessions panel embedded directly in Account Settings
 * so users can immediately see logged-in devices and sign out without hunting for a modal button.
 */
export const InlineDevicesSection: React.FC = observer(() => {
	const {i18n} = useLingui();
	const [authSessionTarget] = useState(currentInstanceTarget);
	const authSessionIdHash = AuthSessionState.authSessionIdHash;
	const authSessions = AuthSessionState.authSessions;
	const fetchStatus = AuthSessionState.fetchStatus;
	const otherDevices = useMemo(
		() => authSessions.filter((authSession) => authSession.id !== authSessionIdHash),
		[authSessionIdHash, authSessions],
	);
	const otherDeviceIds = useMemo(() => otherDevices.map((s) => s.id), [otherDevices]);
	const currentSession = authSessions.find((authSession) => authSession.id === authSessionIdHash);

	useEffect(() => {
		AuthSessionCommands.fetch(authSessionTarget);
	}, [authSessionTarget]);

	const openAllOtherDevicesRevokeModal = useCallback(() => {
		if (otherDeviceIds.length === 0) return;
		ModalCommands.push(
			modal(() => (
				<DeviceRevokeModal
					sessionIdHashes={otherDeviceIds}
					target={authSessionTarget}
					data-flx="user.inline-devices-section.all-other-revoke-modal"
				/>
			)),
		);
	}, [authSessionTarget, otherDeviceIds]);

	return (
		<div className={styles.inlineCard} data-flx="user.inline-devices-section">
			<div className={styles.inlineHeader}>
				<div>
					<h3 className={styles.inlineTitle}>
						<Trans>Devices &amp; Active Sessions</Trans>
					</h3>
					<p className={styles.inlineSubtitle}>
						<Trans>
							See where your SYNC account is signed in and log out of any device you don&apos;t recognise. Locations are approximate and IP-based (not GPS).
						</Trans>
					</p>
				</div>
				<div className={styles.inlineHeaderActions}>
					<Button
						type="button"
						small
						variant="secondary"
						onClick={() => AuthSessionCommands.fetch(authSessionTarget)}
						data-flx="user.inline-devices-section.refresh"
					>
						<Trans>Refresh</Trans>
					</Button>
					{otherDeviceIds.length >= 1 && (
						<Button
							type="button"
							small
							variant="danger"
							onClick={openAllOtherDevicesRevokeModal}
							data-flx="user.inline-devices-section.logout-all-other"
						>
							<Trans>Log out all other devices</Trans>
						</Button>
					)}
				</div>
			</div>

			{fetchStatus === 'idle' || fetchStatus === 'pending' ? (
				<div className={styles.inlineLoading}>
					<Spinner data-flx="user.inline-devices-section.spinner" />
				</div>
			) : fetchStatus === 'error' || !currentSession ? (
				<div className={styles.inlineError}>
					<span>{i18n._(WE_RE_HAVING_TROUBLE_CONNECTING_TO_THE_SPACE_DESCRIPTOR)}</span>
					<Button type="button" small variant="secondary" onClick={() => AuthSessionCommands.fetch(authSessionTarget)}>
						{i18n._(TRY_AGAIN_DESCRIPTOR)}
					</Button>
				</div>
			) : (
				<div className={styles.devicesGrid}>
					<AuthSessionItem
						authSession={currentSession}
						target={authSessionTarget}
						isCurrent={true}
						data-flx="user.inline-devices-section.current"
					/>
					{otherDevices.length === 0 ? (
						<p className={styles.selectionHint}>
							<Trans>No other active devices signed into this account.</Trans>
						</p>
					) : (
						otherDevices.map((authSession) => (
							<AuthSessionItem
								key={authSession.id}
								authSession={authSession}
								target={authSessionTarget}
								data-flx="user.inline-devices-section.other"
							/>
						))
					)}
				</div>
			)}
		</div>
	);
});
