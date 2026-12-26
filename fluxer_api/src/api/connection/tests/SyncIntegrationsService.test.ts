// SPDX-License-Identifier: AGPL-3.0-or-later

import {beforeEach, describe, expect, it} from 'vitest';
import {
	isPrivateOrReservedIp,
	normalizeDomainName,
	verifySyncDomainOwnership,
} from '@app/api/connection/SyncDomainVerification';
import {
	createDomainVerificationChallenge,
	decryptIntegrationTokens,
	deleteUserIntegration,
	encryptIntegrationTokens,
	getPublicIntegrationCatalog,
	handleIntegrationCallback,
	listPublicUserIntegrations,
	listUserIntegrations,
	resetIntegrationsTestState,
	startIntegrationAuthorization,
	SYNC_INTEGRATION_PROVIDERS,
	updateUserIntegrationVisibility,
	verifyDomainChallenge,
} from '@app/api/connection/SyncIntegrationsService';

describe('SyncDomainVerification', () => {
	it('normalizes valid domains and rejects IP/local/internal domains', () => {
		expect(normalizeDomainName('https://Example.COM/foo?bar=1')).toBe('example.com');
		expect(normalizeDomainName('sub.synchat.cv.')).toBe('sub.synchat.cv');
		expect(normalizeDomainName('localhost')).toBeNull();
		expect(normalizeDomainName('127.0.0.1')).toBeNull();
		expect(normalizeDomainName('169.254.169.254')).toBeNull();
		expect(normalizeDomainName('myhost.local')).toBeNull();
		expect(normalizeDomainName('service.internal')).toBeNull();
		expect(normalizeDomainName('http://user:pass@example.com')).toBeNull();
	});

	it('blocks private, loopback, metadata, CGNAT, and mapped IPv6 addresses', () => {
		expect(isPrivateOrReservedIp('127.0.0.1')).toBe(true);
		expect(isPrivateOrReservedIp('10.0.0.5')).toBe(true);
		expect(isPrivateOrReservedIp('172.16.0.1')).toBe(true);
		expect(isPrivateOrReservedIp('192.168.1.10')).toBe(true);
		expect(isPrivateOrReservedIp('169.254.169.254')).toBe(true);
		expect(isPrivateOrReservedIp('100.64.0.1')).toBe(true);
		expect(isPrivateOrReservedIp('::1')).toBe(true);
		expect(isPrivateOrReservedIp('::ffff:127.0.0.1')).toBe(true);
		expect(isPrivateOrReservedIp('fe80::1')).toBe(true);
		expect(isPrivateOrReservedIp('fc00::1')).toBe(true);
		expect(isPrivateOrReservedIp('93.184.216.34')).toBe(false);
		expect(isPrivateOrReservedIp('2606:2800:220:1:248:1893:25c8:1946')).toBe(false);
	});

	it('verifies DNS TXT record with sync-verification= prefix', async () => {
		const token = 'abcdef1234567890abcdef1234567890';
		const res = await verifySyncDomainOwnership({
			domain: 'synchat.cv',
			token,
			deps: {
				resolveTxt: async (host) => {
					expect(host).toBe('_sync.synchat.cv');
					return [[`sync-verification=${token}`]];
				},
				lookupAll: async () => [],
			},
		});
		expect(res.verified).toBe(true);
		expect(res.method).toBe('dns_txt');
	});

	it('falls back to SSRF-safe .well-known HTTPS file and rejects private IPs', async () => {
		const token = '0123456789abcdef0123456789abcdef';
		const ok = await verifySyncDomainOwnership({
			domain: 'example.com',
			token,
			deps: {
				resolveTxt: async () => [],
				lookupAll: async () => [{address: '93.184.216.34', family: 4}],
				fetchFn: (async (url: string) => {
					expect(url).toBe('https://example.com/.well-known/sync-verification');
					return new Response(token, {status: 200});
				}) as typeof fetch,
			},
		});
		expect(ok.verified).toBe(true);
		expect(ok.method).toBe('well_known');

		let fetchCalled = false;
		const blocked = await verifySyncDomainOwnership({
			domain: 'evil.example.com',
			token,
			deps: {
				resolveTxt: async () => [],
				lookupAll: async () => [{address: '169.254.169.254', family: 4}],
				fetchFn: (async () => {
					fetchCalled = true;
					return new Response(token, {status: 200});
				}) as typeof fetch,
			},
		});
		expect(blocked.verified).toBe(false);
		expect(blocked.reason).toBe('ssrf_blocked');
		expect(fetchCalled).toBe(false);
	});
});

describe('SyncIntegrationsService', () => {
	beforeEach(() => {
		resetIntegrationsTestState();
	});

	it('exposes all 12 requested platforms plus Domain with honest availability', () => {
		const catalog = getPublicIntegrationCatalog('https://app.synchat.cv', {});
		const ids = catalog.map((p) => p.id);
		expect(ids).toEqual(
			expect.arrayContaining([
				'spotify',
				'riotgames',
				'battlenet',
				'epicgames',
				'steam',
				'twitch',
				'youtube',
				'github',
				'xbox',
				'psn',
				'reddit',
				'roblox',
				'domain',
			]),
		);
		expect(SYNC_INTEGRATION_PROVIDERS.length).toBe(13);

		const steam = catalog.find((p) => p.id === 'steam')!;
		expect(steam.availability).toBe('available');
		expect(steam.configured).toBe(true);

		const domain = catalog.find((p) => p.id === 'domain')!;
		expect(domain.availability).toBe('available');
		expect(domain.docs_note).toContain('_sync.');
		expect(domain.docs_note).toContain('sync-verification');
		expect(domain.docs_note.toLowerCase()).not.toContain('fluxer');

		const psn = catalog.find((p) => p.id === 'psn')!;
		expect(psn.availability).toBe('unsupported_no_public_api');
		expect(psn.unsupported_reason).toBeTruthy();

		const spotify = catalog.find((p) => p.id === 'spotify')!;
		expect(spotify.availability).toBe('awaiting_credentials');
		expect(spotify.missing_env).toEqual(['SPOTIFY_CLIENT_ID', 'SPOTIFY_CLIENT_SECRET']);
	});

	it('encrypts and decrypts OAuth tokens via AES-256-GCM without tampering', () => {
		const env = {SYNC_SECRET_SEED: 'unit-test-secret-seed-xyz'};
		const envelope = encryptIntegrationTokens(
			{accessToken: 'tok_secret_123', refreshToken: 'ref_secret_456', scope: 'read:user'},
			env,
		);
		expect(JSON.stringify(envelope)).not.toContain('tok_secret_123');
		const decrypted = decryptIntegrationTokens(envelope, env);
		expect(decrypted?.accessToken).toBe('tok_secret_123');
		expect(decrypted?.refreshToken).toBe('ref_secret_456');
		// Wrong key fails closed
		expect(decryptIntegrationTokens(envelope, {SYNC_SECRET_SEED: 'other-key'})).toBeNull();
	});

	it('completes Steam OpenID 2.0 flow, rejects replay, and prevents cross-user linking', async () => {
		const start = await startIntegrationAuthorization({
			userId: '100001',
			providerId: 'steam',
			origin: 'https://app.synchat.cv',
			bypassRateLimit: true,
		});
		expect(start.ok).toBe(true);
		if (!start.ok) return;
		const authUrl = new URL(start.auth_url);
		const returnTo = authUrl.searchParams.get('openid.return_to')!;
		const state = new URL(returnTo).searchParams.get('sync_state')!;
		expect(state).toBeTruthy();

		const steamId = '76561198000000001';
		const cbParams = new URLSearchParams({
			sync_state: state,
			'openid.mode': 'id_res',
			'openid.return_to': returnTo,
			'openid.claimed_id': `https://steamcommunity.com/openid/id/${steamId}`,
			'openid.sig': 'valid_sig',
		});

		const mockFetch = (async (url: string) => {
			if (url === 'https://steamcommunity.com/openid/login') {
				return new Response('ns:http://specs.openid.net/auth/2.0\nis_valid:true\n', {status: 200});
			}
			return new Response(
				'<profile><steamID><![CDATA[SyncGamer]]></steamID><avatarMedium><![CDATA[https://avatars.steamstatic.com/test.jpg]]></avatarMedium></profile>',
				{status: 200},
			);
		}) as typeof fetch;

		const done = await handleIntegrationCallback({
			providerId: 'steam',
			searchParams: cbParams,
			fetchFn: mockFetch,
		});
		expect(done.ok).toBe(true);
		if (done.ok) {
			expect(done.connection.display_name).toBe('SyncGamer');
			expect(done.connection.external_id).toBe(steamId);
			expect(done.connection.verified).toBe(true);
		}

		// Replaying consumed state fails immediately
		const replay = await handleIntegrationCallback({
			providerId: 'steam',
			searchParams: cbParams,
			fetchFn: mockFetch,
		});
		expect(replay.ok).toBe(false);
		if (!replay.ok) expect(replay.code).toBe('INVALID_STATE');

		// Another user cannot steal the same Steam ID
		const start2 = await startIntegrationAuthorization({
			userId: '100002',
			providerId: 'steam',
			origin: 'https://app.synchat.cv',
			bypassRateLimit: true,
		});
		expect(start2.ok).toBe(true);
		if (!start2.ok) return;
		const returnTo2 = new URL(start2.auth_url).searchParams.get('openid.return_to')!;
		const state2 = new URL(returnTo2).searchParams.get('sync_state')!;
		const cb2 = new URLSearchParams({
			sync_state: state2,
			'openid.mode': 'id_res',
			'openid.return_to': returnTo2,
			'openid.claimed_id': `https://steamcommunity.com/openid/id/${steamId}`,
			'openid.sig': 'valid_sig',
		});
		const steal = await handleIntegrationCallback({
			providerId: 'steam',
			searchParams: cb2,
			fetchFn: mockFetch,
		});
		expect(steal.ok).toBe(false);
		if (!steal.ok) expect(steal.code).toBe('ACCOUNT_ALREADY_LINKED');
	});

	it('handles OAuth 2.0 + PKCE without leaking tokens and respects visibility privacy', async () => {
		const env = {
			SPOTIFY_CLIENT_ID: 'spot_id',
			SPOTIFY_CLIENT_SECRET: 'spot_secret',
			SYNC_SECRET_SEED: 'seed-123',
		};
		const start = await startIntegrationAuthorization({
			userId: '200001',
			providerId: 'spotify',
			origin: 'https://app.synchat.cv',
			env,
			bypassRateLimit: true,
		});
		expect(start.ok).toBe(true);
		if (!start.ok) return;
		const authUrl = new URL(start.auth_url);
		expect(authUrl.searchParams.get('code_challenge_method')).toBe('S256');
		const state = authUrl.searchParams.get('state')!;

		const mockFetch = (async (url: string) => {
			if (url === 'https://accounts.spotify.com/api/token') {
				return new Response(
					JSON.stringify({
						access_token: 'super_secret_spotify_access_token',
						refresh_token: 'super_secret_spotify_refresh_token',
						expires_in: 3600,
					}),
					{status: 200},
				);
			}
			return new Response(
				JSON.stringify({
					id: 'spot_user_1',
					display_name: 'DJ Sync',
					external_urls: {spotify: 'https://open.spotify.com/user/spot_user_1'},
				}),
				{status: 200},
			);
		}) as typeof fetch;

		const cb = await handleIntegrationCallback({
			providerId: 'spotify',
			searchParams: new URLSearchParams({state, code: 'auth_code_abc'}),
			env,
			fetchFn: mockFetch,
		});
		expect(cb.ok).toBe(true);
		if (!cb.ok) return;

		const serialized = JSON.stringify(cb.connection);
		expect(serialized).not.toContain('super_secret_spotify');
		expect(serialized).not.toContain('encryptedTokens');

		const mine = await listUserIntegrations('200001');
		expect(mine.length).toBe(1);
		expect(JSON.stringify(mine)).not.toContain('super_secret_spotify');

		// Restrict to friends only
		const upd = await updateUserIntegrationVisibility({
			userId: '200001',
			connectionId: cb.connection.connection_id,
			visibility: 'friends',
		});
		expect(upd.ok).toBe(true);

		const strangerView = await listPublicUserIntegrations('200001', {
			viewerUserId: '999999',
			isFriend: false,
			sharesMutualGuild: true,
		});
		expect(strangerView.length).toBe(0);

		const friendView = await listPublicUserIntegrations('200001', {
			viewerUserId: '888888',
			isFriend: true,
			sharesMutualGuild: false,
		});
		expect(friendView.length).toBe(1);
	});

	it('rejects unconfigured OAuth start honestly and blocks PSN', async () => {
		const twitch = await startIntegrationAuthorization({
			userId: '300001',
			providerId: 'twitch',
			origin: 'https://app.synchat.cv',
			env: {},
			bypassRateLimit: true,
		});
		expect(twitch.ok).toBe(false);
		if (!twitch.ok) {
			expect(twitch.status).toBe(503);
			expect(twitch.code).toBe('PROVIDER_NOT_CONFIGURED');
			expect(twitch.missing_env).toEqual(['TWITCH_CLIENT_ID', 'TWITCH_CLIENT_SECRET']);
		}

		const psn = await startIntegrationAuthorization({
			userId: '300001',
			providerId: 'psn',
			origin: 'https://app.synchat.cv',
			env: {},
			bypassRateLimit: true,
		});
		expect(psn.ok).toBe(false);
		if (!psn.ok) {
			expect(psn.status).toBe(422);
			expect(psn.code).toBe('PROVIDER_UNSUPPORTED');
		}
	});

	it('prevents cross-user domain spoofing and releases domain upon disconnect', async () => {
		const chA = await createDomainVerificationChallenge({
			userId: '400001',
			domain: 'synctest.dev',
			bypassRateLimit: true,
		});
		expect(chA.ok).toBe(true);
		if (!chA.ok) return;
		expect(chA.dns_host).toBe('_sync.synctest.dev');
		expect(chA.dns_value).toBe(`sync-verification=${chA.token}`);

		const verifyA = await verifyDomainChallenge({
			userId: '400001',
			challengeId: chA.challenge_id,
			bypassRateLimit: true,
			deps: {
				resolveTxt: async () => [[`sync-verification=${chA.token}`]],
				lookupAll: async () => [],
			},
		});
		expect(verifyA.ok).toBe(true);
		if (!verifyA.ok) return;

		// Another user cannot even generate a challenge for an already-claimed domain
		const chB = await createDomainVerificationChallenge({
			userId: '400002',
			domain: 'synctest.dev',
			bypassRateLimit: true,
		});
		expect(chB.ok).toBe(false);
		if (!chB.ok) expect(chB.code).toBe('DOMAIN_ALREADY_CLAIMED');

		// Disconnect releases ownership
		const del = await deleteUserIntegration({
			userId: '400001',
			connectionId: verifyA.connection.connection_id,
		});
		expect(del.ok).toBe(true);

		const chB2 = await createDomainVerificationChallenge({
			userId: '400002',
			domain: 'synctest.dev',
			bypassRateLimit: true,
		});
		expect(chB2.ok).toBe(true);
	});
});
