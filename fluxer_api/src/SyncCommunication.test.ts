// SPDX-License-Identifier: AGPL-3.0-or-later

import crypto from 'node:crypto';
import {afterEach, describe, expect, it, vi} from 'vitest';
import {
	getSyncVoiceCapabilities,
	resetSyncIceServerCachesForTest,
	resolveSyncIceServers,
	resolveSyncIceServersAsync,
} from '@app/SyncRealtimeBus';
import {createVapidAuthorizationHeader, encryptWebPushPayload} from '@app/SyncWebPush';

function encodeBase64Url(buf: Buffer): string {
	return buf.toString('base64url');
}

describe('SYNC real-time communication backend helpers', () => {
	const originalEnv = {
		FLUXER_VOICE_P2P_STUN_URLS: process.env.FLUXER_VOICE_P2P_STUN_URLS,
		SYNC_TURN_URL: process.env.SYNC_TURN_URL,
		SYNC_TURN_SECRET: process.env.SYNC_TURN_SECRET,
		SYNC_TURN_USERNAME: process.env.SYNC_TURN_USERNAME,
		SYNC_TURN_CREDENTIAL: process.env.SYNC_TURN_CREDENTIAL,
		FLUXER_LIVEKIT_TURN_SERVERS: process.env.FLUXER_LIVEKIT_TURN_SERVERS,
		CLOUDFLARE_TURN_KEY_ID: process.env.CLOUDFLARE_TURN_KEY_ID,
		CLOUDFLARE_TURN_API_TOKEN: process.env.CLOUDFLARE_TURN_API_TOKEN,
		METERED_TURN_DOMAIN: process.env.METERED_TURN_DOMAIN,
		METERED_TURN_API_KEY: process.env.METERED_TURN_API_KEY,
		FLUXER_LIVEKIT_URL: process.env.FLUXER_LIVEKIT_URL,
		FLUXER_LIVEKIT_API_KEY: process.env.FLUXER_LIVEKIT_API_KEY,
		FLUXER_LIVEKIT_API_SECRET: process.env.FLUXER_LIVEKIT_API_SECRET,
		SYNC_VOICE_P2P_MAX_PARTICIPANTS: process.env.SYNC_VOICE_P2P_MAX_PARTICIPANTS,
	};

	afterEach(() => {
		vi.restoreAllMocks();
		resetSyncIceServerCachesForTest();
		for (const [key, value] of Object.entries(originalEnv)) {
			if (value === undefined) delete process.env[key];
			else process.env[key] = value;
		}
	});

	it('produces valid VAPID JWT signatures and RFC 8291 aes128gcm encrypted push payloads', () => {
		const {publicKey: vapidPubObj, privateKey: vapidPrivObj} = crypto.generateKeyPairSync('ec', {
			namedCurve: 'P-256',
		});
		const jwk = vapidPrivObj.export({format: 'jwk'});
		const rawPub = Buffer.concat([
			Buffer.from([0x04]),
			Buffer.from(jwk.x!, 'base64url'),
			Buffer.from(jwk.y!, 'base64url'),
		]);
		const publicKey = encodeBase64Url(rawPub);
		const privateKey = jwk.d!;

		const authHeader = createVapidAuthorizationHeader({
			endpoint: 'https://fcm.googleapis.com/fcm/send/example-token',
			publicKey,
			privateKey,
			subject: 'admin@sync.internal',
			nowSeconds: 1_700_000_000,
		});
		expect(authHeader.startsWith('vapid t=')).toBe(true);
		const tokenPart = authHeader.slice('vapid t='.length, authHeader.indexOf(', k='));
		const [hdr, pay, sig] = tokenPart.split('.');
		const verified = crypto.verify(
			'sha256',
			Buffer.from(`${hdr}.${pay}`, 'utf8'),
			{key: vapidPubObj, dsaEncoding: 'ieee-p1363'},
			Buffer.from(sig!, 'base64url'),
		);
		expect(verified).toBe(true);

		const ua = crypto.createECDH('prime256v1');
		ua.generateKeys();
		const authSecret = crypto.randomBytes(16);
		const encrypted = encryptWebPushPayload({
			payloadText: JSON.stringify({type: 'call', title: 'Incoming call from Alice'}),
			p256dh: encodeBase64Url(ua.getPublicKey()),
			auth: encodeBase64Url(authSecret),
		});

		expect(encrypted.byteLength).toBeGreaterThan(86 + 16);
		const salt = encrypted.subarray(0, 16);
		const rs = encrypted.readUInt32BE(16);
		const idLen = encrypted.readUInt8(20);
		expect(rs).toBe(4096);
		expect(idLen).toBe(65);
		const asPublic = encrypted.subarray(21, 21 + idLen);
		const ciphertextWithTag = encrypted.subarray(21 + idLen);
		const tag = ciphertextWithTag.subarray(ciphertextWithTag.byteLength - 16);
		const ciphertext = ciphertextWithTag.subarray(0, ciphertextWithTag.byteLength - 16);

		const shared = ua.computeSecret(asPublic);
		const keyInfo = Buffer.concat([Buffer.from('WebPush: info\0', 'utf8'), ua.getPublicKey(), asPublic]);
		const ikm = Buffer.from(crypto.hkdfSync('sha256', shared, authSecret, keyInfo, 32));
		const cek = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0', 'utf8'), 16));
		const nonce = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0', 'utf8'), 12));
		const decipher = crypto.createDecipheriv('aes-128-gcm', cek, nonce);
		decipher.setAuthTag(tag);
		const plainPadded = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
		expect(plainPadded[plainPadded.length - 1]).toBe(0x02);
		const parsed = JSON.parse(plainPadded.subarray(0, plainPadded.length - 1).toString('utf8'));
		expect(parsed).toEqual({type: 'call', title: 'Incoming call from Alice'});
	});

	it('resolves STUN and optional TURN ICE servers safely', () => {
		delete process.env.SYNC_TURN_URL;
		delete process.env.FLUXER_LIVEKIT_TURN_SERVERS;
		const stunOnly = resolveSyncIceServers('12345');
		expect(stunOnly.length).toBeGreaterThanOrEqual(1);
		expect(Array.isArray(stunOnly[0]?.urls)).toBe(true);
		for (const u of stunOnly[0]!.urls as Array<string>) {
			if (u.startsWith('stun:')) expect(u.includes('?')).toBe(false);
		}

		process.env.SYNC_TURN_URL = 'turn:turn.example.com:3478?transport=udp';
		process.env.SYNC_TURN_SECRET = 'super-secret-turn';
		const withTurn = resolveSyncIceServers('12345');
		const turnServer = withTurn.find((entry) => String(entry.urls).includes('turn.example.com'));
		expect(turnServer).toBeDefined();
		expect(turnServer?.username).toContain(':12345');
		expect(typeof turnServer?.credential).toBe('string');
	});

	it('fetches, caches, and reports Cloudflare Realtime and Metered TURN credentials with safe fallback', async () => {
		delete process.env.SYNC_TURN_URL;
		delete process.env.FLUXER_LIVEKIT_TURN_SERVERS;
		delete process.env.FLUXER_LIVEKIT_URL;
		delete process.env.FLUXER_LIVEKIT_API_KEY;
		delete process.env.FLUXER_LIVEKIT_API_SECRET;
		delete process.env.METERED_TURN_DOMAIN;
		delete process.env.METERED_TURN_API_KEY;
		process.env.CLOUDFLARE_TURN_KEY_ID = 'cf-key-id';
		process.env.CLOUDFLARE_TURN_API_TOKEN = 'cf-secret-token';

		const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
			new Response(
				JSON.stringify({
					iceServers: {
						urls: [
							'stun:stun.cloudflare.com:3478',
							'turn:turn.cloudflare.com:3478?transport=udp',
							'turns:turn.cloudflare.com:5349?transport=tcp',
						],
						username: 'cf-user',
						credential: 'cf-cred',
					},
				}),
				{status: 200, headers: {'content-type': 'application/json'}},
			),
		);

		expect(getSyncVoiceCapabilities()).toMatchObject({
			p2p: true,
			turn_configured: true,
			turn_provider: 'cloudflare',
			sfu_configured: false,
			max_p2p_participants: 4,
		});

		const first = await resolveSyncIceServersAsync('12345');
		const second = await resolveSyncIceServersAsync('67890');
		expect(fetchSpy).toHaveBeenCalledTimes(1);
		expect(first.some((s) => JSON.stringify(s.urls).includes('turn.cloudflare.com'))).toBe(true);
		expect(second.some((s) => s.username === 'cf-user' && s.credential === 'cf-cred')).toBe(true);

		resetSyncIceServerCachesForTest();
		delete process.env.CLOUDFLARE_TURN_KEY_ID;
		delete process.env.CLOUDFLARE_TURN_API_TOKEN;
		process.env.METERED_TURN_DOMAIN = 'https://sync.metered.live/';
		process.env.METERED_TURN_API_KEY = 'metered-key';
		fetchSpy.mockResolvedValueOnce(
			new Response(
				JSON.stringify([
					{urls: 'turn:a.relay.metered.ca:80', username: 'm-user', credential: 'm-cred'},
				]),
				{status: 200, headers: {'content-type': 'application/json'}},
			),
		);
		expect(getSyncVoiceCapabilities().turn_provider).toBe('metered');
		const metered = await resolveSyncIceServersAsync('12345');
		expect(metered.some((s) => s.urls === 'turn:a.relay.metered.ca:80' && s.username === 'm-user')).toBe(true);

		resetSyncIceServerCachesForTest();
		fetchSpy.mockRejectedValueOnce(new Error('network down'));
		const fallback = await resolveSyncIceServersAsync('12345');
		expect(fallback.length).toBeGreaterThanOrEqual(1);
		expect(Array.isArray(fallback[0]?.urls)).toBe(true);
	});
});
