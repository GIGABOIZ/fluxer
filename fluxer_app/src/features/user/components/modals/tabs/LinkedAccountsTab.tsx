// SPDX-License-Identifier: AGPL-3.0-or-later

import {ConfirmModal} from '@app/features/app/components/dialogs/ConfirmModal';
import {SettingsSection} from '@app/features/app/components/dialogs/shared/SettingsSection';
import {SettingsTabContainer, SettingsTabContent} from '@app/features/app/components/dialogs/shared/SettingsTabLayout';
import Authentication from '@app/features/auth/state/Authentication';
import * as ConnectionCommands from '@app/features/connection/commands/ConnectionCommands';
import {
	INTEGRATION_BRAND_COLORS,
	IntegrationBrandIcon,
} from '@app/features/connection/components/IntegrationBrandIcons';
import {EditConnectionModal} from '@app/features/connection/components/modals/EditConnectionModal';
import type {Connection} from '@app/features/connection/models/Connection';
import UserConnection from '@app/features/connection/state/UserConnection';
import {
	createDomainChallenge,
	disconnectIntegration,
	type DomainChallengeResponse,
	fetchIntegrationsCatalog,
	type IntegrationCatalogEntry,
	type IntegrationCategory,
	type IntegrationConnectionItem,
	type IntegrationProviderId,
	type IntegrationVisibility,
	invalidatePublicIntegrationsCache,
	startIntegrationConnect,
	updateIntegrationVisibility,
	verifyDomainChallengeRequest,
} from '@app/features/connection/utils/SyncIntegrationsClient';
import {CONNECTIONS_DESCRIPTOR} from '@app/features/i18n/utils/CommonMessageDescriptors';
import {downloadTextFile} from '@app/features/platform/utils/DownloadFile';
import {StreamerModeGate} from '@app/features/streamer_mode/components/StreamerModeGate';
import StreamerMode from '@app/features/streamer_mode/state/StreamerMode';
import * as ModalCommands from '@app/features/ui/commands/ModalCommands';
import {modal} from '@app/features/ui/commands/ModalCommands';
import {VerifiedConnectionIcon} from '@app/features/ui/components/icons/VerifiedConnectionIcon';
import {Spinner} from '@app/features/ui/components/Spinner';
import styles from '@app/features/user/components/modals/tabs/LinkedAccountsTab.module.css';
import {REMOVE_DESCRIPTOR} from '@app/features/user/components/settings_utils/section_registry/SharedDescriptors';
import {useLingui} from '@lingui/react/macro';
import {
	ArrowSquareOutIcon,
	CheckIcon,
	CopyIcon,
	DownloadSimpleIcon,
	InfoIcon,
	MagnifyingGlassIcon,
	PencilSimpleIcon,
	TrashIcon,
	XIcon,
} from '@phosphor-icons/react';
import {clsx} from 'clsx';
import {observer} from 'mobx-react-lite';
import type React from 'react';
import {useCallback, useEffect, useMemo, useState} from 'react';

type CategoryFilter = 'all' | IntegrationCategory;

const CATEGORY_OPTIONS: ReadonlyArray<{id: CategoryFilter; label: string}> = [
	{id: 'all', label: 'All'},
	{id: 'gaming', label: 'Gaming'},
	{id: 'music', label: 'Music'},
	{id: 'social', label: 'Social'},
	{id: 'development', label: 'Development'},
	{id: 'other', label: 'Other'},
];

const CALLBACK_ERROR_LABELS: Record<string, string> = {
	AUTHORIZATION_DENIED: 'Authorization was cancelled or denied.',
	INVALID_STATE: 'Connection session expired or was already used. Please try again.',
	MISSING_STATE: 'Missing verification state. Please try again.',
	ACCOUNT_ALREADY_LINKED: 'That external account is already linked to another SYNC account.',
	NO_YOUTUBE_CHANNEL: 'No YouTube channel was found on that Google account.',
	CONNECTION_LIMIT_REACHED: 'You have reached the maximum number of connections.',
};

async function copyToClipboard(text: string): Promise<boolean> {
	try {
		if (navigator.clipboard?.writeText) {
			await navigator.clipboard.writeText(text);
			return true;
		}
	} catch {
		// Fall through
	}
	return false;
}

const LinkedAccountsTab: React.FC = observer(() => {
	const {i18n} = useLingui();
	const shouldGatePersonalDetails = StreamerMode.shouldHidePersonalInformation;

	const [loading, setLoading] = useState(true);
	const [loadError, setLoadError] = useState<string | null>(null);
	const [providers, setProviders] = useState<Array<IntegrationCatalogEntry>>([]);
	const [syncConnections, setSyncConnections] = useState<Array<IntegrationConnectionItem>>([]);
	const [notice, setNotice] = useState<{kind: 'success' | 'error' | 'info'; text: string} | null>(null);

	const [searchQuery, setSearchQuery] = useState('');
	const [category, setCategory] = useState<CategoryFilter>('all');
	const [connectingProvider, setConnectingProvider] = useState<IntegrationProviderId | null>(null);
	const [expandedSetupId, setExpandedSetupId] = useState<IntegrationProviderId | null>(null);
	const [copiedKey, setCopiedKey] = useState<string | null>(null);

	// Domain verification flow state (inline SYNC DNS / .well-known panel)
	const [domainPanelOpen, setDomainPanelOpen] = useState(false);
	const [domainInput, setDomainInput] = useState('');
	const [domainChallenge, setDomainChallenge] = useState<DomainChallengeResponse | null>(null);
	const [domainBusy, setDomainBusy] = useState(false);
	const [domainError, setDomainError] = useState<string | null>(null);

	const loadAll = useCallback(async () => {
		setLoading(true);
		setLoadError(null);
		const [catalogRes] = await Promise.all([
			fetchIntegrationsCatalog(),
			ConnectionCommands.fetchConnections().catch(() => undefined),
		]);
		if (catalogRes.ok) {
			setProviders(catalogRes.data.providers);
			setSyncConnections(catalogRes.data.connections);
		} else {
			setLoadError(catalogRes.message);
		}
		setLoading(false);
	}, []);

	useEffect(() => {
		if (shouldGatePersonalDetails) return;
		void loadAll();
	}, [loadAll, shouldGatePersonalDetails]);

	// Consume OAuth / Steam OpenID callback query status once and strip params from URL
	useEffect(() => {
		if (typeof window === 'undefined') return;
		const url = new URL(window.location.href);
		const connected = url.searchParams.get('connected');
		const errorCode = url.searchParams.get('connection_error');
		const errProvider = url.searchParams.get('provider');
		if (!connected && !errorCode) return;

		if (connected) {
			setNotice({
				kind: 'success',
				text: `${connected.toUpperCase()} account verified and linked to your SYNC profile.`,
			});
			invalidatePublicIntegrationsCache(Authentication.currentUserId ?? undefined);
		} else if (errorCode) {
			const detail = CALLBACK_ERROR_LABELS[errorCode] ?? 'Verification failed. Please try connecting again.';
			setNotice({
				kind: 'error',
				text: errProvider ? `${errProvider}: ${detail}` : detail,
			});
		}
		url.searchParams.delete('connected');
		url.searchParams.delete('connection_error');
		url.searchParams.delete('provider');
		url.searchParams.delete('sync_settings');
		window.history.replaceState({}, '', `${url.pathname}${url.search}${url.hash}`);
	}, []);

	const legacyConnections = UserConnection.getConnections();

	const connectedByProvider = useMemo(() => {
		const map = new Map<IntegrationProviderId, IntegrationConnectionItem>();
		for (const conn of syncConnections) {
			if (!map.has(conn.provider)) map.set(conn.provider, conn);
		}
		return map;
	}, [syncConnections]);

	const filteredProviders = useMemo(() => {
		const q = searchQuery.trim().toLowerCase();
		return providers.filter((p) => {
			if (category !== 'all' && p.category !== category) return false;
			if (!q) return true;
			return (
				p.name.toLowerCase().includes(q) ||
				p.description.toLowerCase().includes(q) ||
				p.category.toLowerCase().includes(q)
			);
		});
	}, [providers, searchQuery, category]);

	const handleCopy = useCallback(async (key: string, text: string) => {
		if (await copyToClipboard(text)) {
			setCopiedKey(key);
			window.setTimeout(() => setCopiedKey((cur) => (cur === key ? null : cur)), 1600);
		}
	}, []);

	const handleStartConnect = useCallback(async (entry: IntegrationCatalogEntry) => {
		if (entry.id === 'domain') {
			setDomainPanelOpen(true);
			setDomainChallenge(null);
			setDomainError(null);
			return;
		}
		if (entry.availability === 'unsupported_no_public_api') return;
		if (entry.availability === 'awaiting_credentials') {
			setExpandedSetupId((cur) => (cur === entry.id ? null : entry.id));
			return;
		}
		setConnectingProvider(entry.id);
		setNotice(null);
		const res = await startIntegrationConnect(entry.id);
		if (!res.ok) {
			setConnectingProvider(null);
			setNotice({kind: 'error', text: res.message});
			if (res.missing_env?.length) {
				setExpandedSetupId(entry.id);
			}
			return;
		}
		window.location.assign(res.data.auth_url);
	}, []);

	const handleVisibilityChange = useCallback(
		async (connectionId: string, visibility: IntegrationVisibility) => {
			const res = await updateIntegrationVisibility(connectionId, visibility);
			if (!res.ok) {
				setNotice({kind: 'error', text: res.message});
				return;
			}
			setSyncConnections((prev) => prev.map((c) => (c.connection_id === connectionId ? res.data.connection : c)));
			invalidatePublicIntegrationsCache(Authentication.currentUserId ?? undefined);
			setNotice({kind: 'success', text: 'Connection privacy updated.'});
		},
		[],
	);

	const handleDisconnect = useCallback(
		(conn: IntegrationConnectionItem) => {
			ModalCommands.push(
				modal(() => (
					<ConfirmModal
						title={`Disconnect ${conn.provider_name}?`}
						description={`Remove ${conn.display_name} from your SYNC profile? You can reconnect it anytime.`}
						primaryText="Disconnect"
						primaryVariant="danger"
						onPrimary={async () => {
							const res = await disconnectIntegration(conn.connection_id);
							if (!res.ok) {
								setNotice({kind: 'error', text: res.message});
								return;
							}
							setSyncConnections((prev) => prev.filter((c) => c.connection_id !== conn.connection_id));
							invalidatePublicIntegrationsCache(Authentication.currentUserId ?? undefined);
							setNotice({kind: 'success', text: `${conn.provider_name} disconnected.`});
						}}
					/>
				)),
			);
		},
		[],
	);

	const handleLegacyDelete = useCallback(
		(connection: Connection) => {
			ModalCommands.push(
				modal(() => (
					<ConfirmModal
						title="Remove domain connection"
						description="Remove this domain connection? This cannot be undone."
						primaryText={i18n._(REMOVE_DESCRIPTOR)}
						primaryVariant="danger"
						onPrimary={async () => {
							await ConnectionCommands.deleteConnection(i18n, connection.type, connection.id);
						}}
					/>
				)),
			);
		},
		[i18n],
	);

	const handleLegacyEdit = useCallback((connection: Connection) => {
		ModalCommands.push(modal(() => <EditConnectionModal connection={connection} />));
	}, []);

	const handleCreateDomainChallenge = useCallback(async (e: React.FormEvent) => {
		e.preventDefault();
		const trimmed = domainInput.trim();
		if (!trimmed) {
			setDomainError('Enter your domain name (for example, example.com).');
			return;
		}
		setDomainBusy(true);
		setDomainError(null);
		const res = await createDomainChallenge(trimmed);
		setDomainBusy(false);
		if (!res.ok) {
			setDomainError(res.message);
			return;
		}
		setDomainChallenge(res.data);
	}, [domainInput]);

	const handleVerifyDomain = useCallback(async () => {
		if (!domainChallenge) return;
		setDomainBusy(true);
		setDomainError(null);
		const res = await verifyDomainChallengeRequest(domainChallenge.challenge_id, 'everyone');
		setDomainBusy(false);
		if (!res.ok) {
			setDomainError(res.message);
			return;
		}
		setSyncConnections((prev) => {
			const filtered = prev.filter((c) => c.connection_id !== res.data.connection.connection_id);
			return [res.data.connection, ...filtered];
		});
		invalidatePublicIntegrationsCache(Authentication.currentUserId ?? undefined);
		setDomainChallenge(null);
		setDomainInput('');
		setDomainPanelOpen(false);
		setNotice({kind: 'success', text: `Verified ${res.data.connection.display_name} (${res.data.detail})`});
	}, [domainChallenge]);

	if (shouldGatePersonalDetails) {
		return (
			<SettingsTabContainer>
				<SettingsTabContent>
					<StreamerModeGate />
				</SettingsTabContent>
			</SettingsTabContainer>
		);
	}

	if (loading) {
		return (
			<div className={styles.spinnerWrapper}>
				<Spinner />
			</div>
		);
	}

	const totalConnected = syncConnections.length + legacyConnections.length;

	return (
		<SettingsTabContainer>
			<SettingsTabContent>
				<SettingsSection
					id="connections"
					title={i18n._(CONNECTIONS_DESCRIPTOR)}
					description="Verify and showcase your gaming, music, social, developer, and domain identities on your SYNC profile. Accounts are only marked connected after server-side verification."
				>
					{notice && (
						<div
							className={clsx(
								styles.noticeBanner,
								notice.kind === 'error' && styles.noticeError,
								notice.kind === 'success' && styles.noticeSuccess,
							)}
							role={notice.kind === 'error' ? 'alert' : 'status'}
						>
							<span>{notice.text}</span>
							<button
								type="button"
								className={styles.noticeClose}
								aria-label="Dismiss notice"
								onClick={() => setNotice(null)}
							>
								<XIcon size={15} weight="bold" />
							</button>
						</div>
					)}

					{loadError && (
						<div className={styles.errorBox} role="alert">
							<span>{loadError}</span>
							<button type="button" className={styles.secondaryBtn} onClick={() => void loadAll()}>
								Retry
							</button>
						</div>
					)}

					{/* Inline SYNC Domain Verification Panel */}
					{domainPanelOpen && (
						<div className={styles.domainPanel}>
							<div className={styles.domainHeader}>
								<h3 className={styles.domainTitle}>Verify domain with SYNC</h3>
								<button
									type="button"
									className={styles.noticeClose}
									aria-label="Close domain verification"
									onClick={() => {
										setDomainPanelOpen(false);
										setDomainChallenge(null);
										setDomainError(null);
									}}
								>
									<XIcon size={16} weight="bold" />
								</button>
							</div>

							{!domainChallenge ? (
								<form onSubmit={handleCreateDomainChallenge} className={styles.domainInputRow}>
									<input
										type="text"
										name="sync-domain-verify"
										autoComplete="off"
										className={styles.domainInput}
										placeholder="example.com"
										value={domainInput}
										onChange={(e) => setDomainInput(e.target.value)}
									/>
									<button type="submit" className={styles.connectBtn} style={{flex: '0 0 auto'}} disabled={domainBusy}>
										{domainBusy ? 'Generating…' : 'Generate verification'}
									</button>
								</form>
							) : (
								<>
									<p className={styles.providerDesc}>
										Complete either option below to prove ownership of <strong>{domainChallenge.domain}</strong>, then
										click Verify.
									</p>
									<div className={styles.recordBox}>
										<div className={styles.recordLabelRow}>
											<span>Option 1: DNS TXT Host</span>
											<button
												type="button"
												className={styles.secondaryBtn}
												style={{height: '1.6rem', fontSize: '0.68rem'}}
												onClick={() => void handleCopy('dns-host', domainChallenge.dns_host)}
											>
												{copiedKey === 'dns-host' ? <CheckIcon size={12} /> : <CopyIcon size={12} />}
												{copiedKey === 'dns-host' ? 'Copied' : 'Copy'}
											</button>
										</div>
										<div className={styles.monoBox}>{domainChallenge.dns_host}</div>
										<div className={styles.recordLabelRow} style={{marginTop: '0.35rem'}}>
											<span>TXT Value</span>
											<button
												type="button"
												className={styles.secondaryBtn}
												style={{height: '1.6rem', fontSize: '0.68rem'}}
												onClick={() => void handleCopy('dns-val', domainChallenge.dns_value)}
											>
												{copiedKey === 'dns-val' ? <CheckIcon size={12} /> : <CopyIcon size={12} />}
												{copiedKey === 'dns-val' ? 'Copied' : 'Copy'}
											</button>
										</div>
										<div className={styles.monoBox}>{domainChallenge.dns_value}</div>
									</div>

									<div className={styles.recordBox}>
										<div className={styles.recordLabelRow}>
											<span>Option 2: HTTPS .well-known file</span>
											<button
												type="button"
												className={styles.secondaryBtn}
												style={{height: '1.6rem', fontSize: '0.68rem'}}
												onClick={() => downloadTextFile(domainChallenge.token, 'sync-verification')}
											>
												<DownloadSimpleIcon size={12} />
												Download sync-verification
											</button>
										</div>
										<div className={styles.monoBox}>{domainChallenge.well_known_url}</div>
									</div>

									<div className={styles.providerFooter}>
										<button
											type="button"
											className={styles.secondaryBtn}
											onClick={() => {
												setDomainChallenge(null);
												setDomainError(null);
											}}
											disabled={domainBusy}
										>
											Change domain
										</button>
										<button type="button" className={styles.connectBtn} onClick={handleVerifyDomain} disabled={domainBusy}>
											{domainBusy ? 'Checking DNS…' : 'Verify domain'}
										</button>
									</div>
								</>
							)}

							{domainError && (
								<div className={styles.errorBox} role="alert">
									<span>{domainError}</span>
								</div>
							)}
						</div>
					)}

					{/* Connected Accounts */}
					<div className={styles.sectionBlock}>
						<div className={styles.sectionHeader}>
							<h3 className={styles.sectionHeading}>Your Connected Accounts</h3>
							{totalConnected > 0 && <span className={styles.countPill}>{totalConnected} linked</span>}
						</div>

						{totalConnected === 0 ? (
							<div className={styles.emptyState}>
								No verified accounts connected yet. Link Steam or verify your domain below to get started.
							</div>
						) : (
							<div className={styles.connectedList}>
								{syncConnections.map((conn) => {
									const colors = INTEGRATION_BRAND_COLORS[conn.provider];
									return (
										<div key={conn.connection_id} className={styles.connectedCard}>
											<div
												className={styles.brandSquircle}
												style={{backgroundColor: colors.bg, color: colors.fg}}
											>
												<IntegrationBrandIcon provider={conn.provider} size={19} />
											</div>
											<div className={styles.connectedMeta}>
												<div className={styles.connectedNameRow}>
													<span className={styles.connectedName}>{conn.display_name}</span>
													{conn.verified && <VerifiedConnectionIcon size={15} />}
													{conn.status === 'expired' && (
														<span className={clsx(styles.statusBadge, styles.statusExpired)}>Needs reconnect</span>
													)}
												</div>
												<div className={styles.connectedSub}>
													<span>{conn.provider_name}</span>
													{conn.username && conn.username !== conn.display_name && <span>• {conn.username}</span>}
												</div>
											</div>
											<div className={styles.connectedControls}>
												<select
													aria-label={`Visibility for ${conn.provider_name}`}
													className={styles.visibilitySelect}
													value={conn.visibility}
													onChange={(e) =>
														void handleVisibilityChange(
															conn.connection_id,
															e.target.value as IntegrationVisibility,
														)
													}
												>
													<option value="everyone">Everyone</option>
													<option value="friends">Friends only</option>
													<option value="mutual_guilds">Mutual servers</option>
												</select>
												{conn.profile_url && (
													<a
														href={conn.profile_url}
														target="_blank"
														rel="noopener noreferrer"
														className={styles.iconActionBtn}
														aria-label={`Open ${conn.provider_name} profile`}
													>
														<ArrowSquareOutIcon size={15} weight="bold" />
													</a>
												)}
												<button
													type="button"
													className={clsx(styles.iconActionBtn, styles.iconActionDanger)}
													aria-label={`Disconnect ${conn.provider_name}`}
													onClick={() => handleDisconnect(conn)}
												>
													<TrashIcon size={15} weight="bold" />
												</button>
											</div>
										</div>
									);
								})}

								{legacyConnections.map((connection) => (
									<div key={connection.id} className={styles.connectedCard}>
										<div
											className={styles.brandSquircle}
											style={{
												backgroundColor: INTEGRATION_BRAND_COLORS.domain.bg,
												color: INTEGRATION_BRAND_COLORS.domain.fg,
											}}
										>
											<IntegrationBrandIcon provider="domain" size={19} />
										</div>
										<div className={styles.connectedMeta}>
											<div className={styles.connectedNameRow}>
												<span className={styles.connectedName}>{connection.name}</span>
												{connection.verified && <VerifiedConnectionIcon size={15} />}
											</div>
											<div className={styles.connectedSub}>
												<span>Domain</span>
											</div>
										</div>
										<div className={styles.connectedControls}>
											<button
												type="button"
												className={styles.iconActionBtn}
												aria-label="Edit connection privacy"
												onClick={() => handleLegacyEdit(connection)}
											>
												<PencilSimpleIcon size={15} weight="bold" />
											</button>
											<button
												type="button"
												className={clsx(styles.iconActionBtn, styles.iconActionDanger)}
												aria-label="Remove domain connection"
												onClick={() => handleLegacyDelete(connection)}
											>
												<TrashIcon size={15} weight="bold" />
											</button>
										</div>
									</div>
								))}
							</div>
						)}
					</div>

					{/* Integrations Marketplace Directory */}
					<div className={styles.sectionBlock}>
						<div className={styles.sectionHeader}>
							<h3 className={styles.sectionHeading}>Integrations Directory</h3>
							<span className={styles.connectedSub}>{providers.length} platforms</span>
						</div>

						<div className={styles.toolbar}>
							<div className={styles.searchWrap}>
								<MagnifyingGlassIcon size={15} weight="bold" className={styles.searchIcon} />
								<input
									type="search"
									name="sync-integrations-search"
									autoComplete="off"
									className={styles.searchInput}
									placeholder="Search integrations (Steam, Spotify, GitHub, YouTube…)"
									value={searchQuery}
									onChange={(e) => setSearchQuery(e.target.value)}
								/>
							</div>
							<div className={styles.categoryRow} role="tablist" aria-label="Integration categories">
								{CATEGORY_OPTIONS.map((opt) => (
									<button
										key={opt.id}
										type="button"
										role="tab"
										aria-selected={category === opt.id}
										className={clsx(styles.categoryPill, category === opt.id && styles.categoryPillActive)}
										onClick={() => setCategory(opt.id)}
									>
										{opt.label}
									</button>
								))}
							</div>
						</div>

						{filteredProviders.length === 0 ? (
							<div className={styles.emptyState}>No integrations match your search.</div>
						) : (
							<div className={styles.directoryGrid}>
								{filteredProviders.map((entry) => {
									const colors = INTEGRATION_BRAND_COLORS[entry.id];
									const existing = connectedByProvider.get(entry.id);
									const isUnsupported = entry.availability === 'unsupported_no_public_api';
									const isAwaitingCreds = entry.availability === 'awaiting_credentials';
									const isExpanded = expandedSetupId === entry.id;

									return (
										<article
											key={entry.id}
											className={clsx(styles.providerCard, existing && styles.providerCardConnected)}
										>
											<div className={styles.providerTop}>
												<div className={styles.providerIdentity}>
													<div
														className={styles.brandSquircle}
														style={{backgroundColor: colors.bg, color: colors.fg}}
													>
														<IntegrationBrandIcon provider={entry.id} size={20} />
													</div>
													<div className={styles.providerTitles}>
														<span className={styles.providerName}>{entry.name}</span>
														<span className={styles.providerCategory}>{entry.category}</span>
													</div>
												</div>
												{existing ? (
													<span
														className={clsx(
															styles.statusBadge,
															existing.status === 'expired' ? styles.statusExpired : styles.statusConnected,
														)}
													>
														{existing.status === 'expired' ? 'Expired' : 'Connected'}
													</span>
												) : isUnsupported ? (
													<span className={clsx(styles.statusBadge, styles.statusUnsupported)}>No public API</span>
												) : isAwaitingCreds ? (
													<span className={clsx(styles.statusBadge, styles.statusSetup)}>
														{entry.requires_approval ? 'Approval req.' : 'Setup needed'}
													</span>
												) : (
													<span className={clsx(styles.statusBadge, styles.statusReady)}>Ready</span>
												)}
											</div>

											<p className={styles.providerDesc}>
												{isUnsupported ? entry.unsupported_reason : entry.description}
											</p>

											{isExpanded && isAwaitingCreds && (
												<div className={styles.setupDetails}>
													<span>{entry.docs_note}</span>
													{entry.missing_env.length > 0 && (
														<>
															<strong>Missing server credentials:</strong>
															<div className={styles.monoBox}>{entry.missing_env.join(', ')}</div>
														</>
													)}
													{entry.callback_url && (
														<>
															<div className={styles.recordLabelRow}>
																<span>Callback URL</span>
																<button
																	type="button"
																	className={styles.noticeClose}
																	onClick={() => void handleCopy(`cb-${entry.id}`, entry.callback_url!)}
																	aria-label={`Copy ${entry.name} callback URL`}
																>
																	{copiedKey === `cb-${entry.id}` ? <CheckIcon size={12} /> : <CopyIcon size={12} />}
																</button>
															</div>
															<div className={styles.monoBox}>{entry.callback_url}</div>
														</>
													)}
												</div>
											)}

											<div className={styles.providerFooter}>
												{isUnsupported ? (
													<button type="button" className={styles.connectBtn} disabled>
														Unavailable
													</button>
												) : isAwaitingCreds ? (
													<button
														type="button"
														className={styles.secondaryBtn}
														style={{flex: 1}}
														onClick={() => setExpandedSetupId((cur) => (cur === entry.id ? null : entry.id))}
													>
														<InfoIcon size={14} weight="bold" />
														{isExpanded ? 'Hide setup info' : 'OAuth setup info'}
													</button>
												) : (
													<button
														type="button"
														className={styles.connectBtn}
														disabled={connectingProvider === entry.id}
														onClick={() => void handleStartConnect(entry)}
													>
														{connectingProvider === entry.id
															? 'Redirecting…'
															: existing
																? entry.id === 'domain'
																	? 'Add another'
																	: 'Reconnect'
																: `Connect ${entry.name}`}
													</button>
												)}
											</div>
										</article>
									);
								})}
							</div>
						)}
					</div>
				</SettingsSection>
			</SettingsTabContent>
		</SettingsTabContainer>
	);
});

export default LinkedAccountsTab;
