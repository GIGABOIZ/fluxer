// SPDX-License-Identifier: AGPL-3.0-or-later

import crypto from 'node:crypto';
import type {UserID} from '@app/api/BrandedTypes';
import {Config} from '@app/api/Config';
import type {CallCaller} from '@app/api/infrastructure/IGatewayService';
import {waitUntilVercel} from '@app/api/infrastructure/VercelBlobClient';
import {Logger} from '@app/api/Logger';
import {PushSubscriptionRepository} from '@app/api/user/repositories/PushSubscriptionRepository';

const pushSubscriptionRepository = new PushSubscriptionRepository();
const MAX_RECORD_SIZE = 4096;

let cachedVapidKeyObject: {keyId: string; privateKey: crypto.KeyObject} | null = null;

function decodeBase64Url(input: string): Buffer {
	const normalized = input.replace(/-/g, '+').replace(/_/g, '/');
	const padLength = (4 - (normalized.length % 4)) % 4;
	return Buffer.from(normalized + '='.repeat(padLength), 'base64');
}

function encodeBase64Url(input: Buffer | Uint8Array | string): string {
	return Buffer.from(input).toString('base64url');
}

function getVapidPrivateKeyObject(publicKeyB64u: string, privateKeyB64u: string): crypto.KeyObject {
	const cacheId = `${publicKeyB64u}:${privateKeyB64u}`;
	if (cachedVapidKeyObject?.keyId === cacheId) {
		return cachedVapidKeyObject.privateKey;
	}
	const pubRaw = decodeBase64Url(publicKeyB64u);
	if (pubRaw.length !== 65 || pubRaw[0] !== 0x04) {
		throw new Error('Invalid VAPID public key format (expected 65-byte uncompressed P-256 point)');
	}
	const jwk = {
		kty: 'EC',
		crv: 'P-256',
		x: encodeBase64Url(pubRaw.subarray(1, 33)),
		y: encodeBase64Url(pubRaw.subarray(33, 65)),
		d: encodeBase64Url(decodeBase64Url(privateKeyB64u)),
	};
	const privateKey = crypto.createPrivateKey({key: jwk, format: 'jwk'});
	cachedVapidKeyObject = {keyId: cacheId, privateKey};
	return privateKey;
}

export function createVapidAuthorizationHeader(params: {
	endpoint: string;
	publicKey: string;
	privateKey: string;
	subject: string;
	nowSeconds?: number;
}): string {
	const url = new URL(params.endpoint);
	const now = params.nowSeconds ?? Math.floor(Date.now() / 1000);
	const subject =
		params.subject.startsWith('mailto:') || params.subject.startsWith('https://')
			? params.subject
			: `mailto:${params.subject}`;
	const headerB64 = encodeBase64Url(JSON.stringify({typ: 'JWT', alg: 'ES256'}));
	const payloadB64 = encodeBase64Url(
		JSON.stringify({
			aud: url.origin,
			exp: now + 12 * 60 * 60,
			sub: subject,
		}),
	);
	const signingInput = `${headerB64}.${payloadB64}`;
	const keyObj = getVapidPrivateKeyObject(params.publicKey, params.privateKey);
	const sig = crypto.sign('sha256', Buffer.from(signingInput, 'utf8'), {
		key: keyObj,
		dsaEncoding: 'ieee-p1363',
	});
	const jwt = `${signingInput}.${encodeBase64Url(sig)}`;
	return `vapid t=${jwt}, k=${params.publicKey}`;
}

export function encryptWebPushPayload(params: {
	payloadText: string;
	p256dh: string;
	auth: string;
}): Buffer {
	const uaPublic = decodeBase64Url(params.p256dh);
	const authSecret = decodeBase64Url(params.auth);
	if (uaPublic.length !== 65 || uaPublic[0] !== 0x04) {
		throw new Error('Invalid subscriber p256dh key');
	}
	if (authSecret.length !== 16) {
		throw new Error('Invalid subscriber auth secret');
	}

	const asEcdh = crypto.createECDH('prime256v1');
	asEcdh.generateKeys();
	const asPublic = asEcdh.getPublicKey();
	const sharedSecret = asEcdh.computeSecret(uaPublic);
	const salt = crypto.randomBytes(16);

	const keyInfo = Buffer.concat([Buffer.from('WebPush: info\0', 'utf8'), uaPublic, asPublic]);
	const ikm = Buffer.from(crypto.hkdfSync('sha256', sharedSecret, authSecret, keyInfo, 32));
	const cek = Buffer.from(
		crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0', 'utf8'), 16),
	);
	const nonce = Buffer.from(
		crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0', 'utf8'), 12),
	);

	const plaintext = Buffer.concat([Buffer.from(params.payloadText, 'utf8'), Buffer.from([0x02])]);
	const cipher = crypto.createCipheriv('aes-128-gcm', cek, nonce);
	const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final(), cipher.getAuthTag()]);

	const header = Buffer.allocUnsafe(21 + asPublic.length);
	salt.copy(header, 0);
	header.writeUInt32BE(MAX_RECORD_SIZE, 16);
	header.writeUInt8(asPublic.length, 20);
	asPublic.copy(header, 21);

	return Buffer.concat([header, ciphertext]);
}

async function sendWebPushToUsers(userIds: Array<string>, payload: Record<string, unknown>, ttlSeconds = 45): Promise<void> {
	if (userIds.length === 0) return;
	const publicKey = Config.push?.publicVapidKey?.trim() || process.env.FLUXER_VAPID_PUBLIC_KEY?.trim();
	const privateKey = process.env.FLUXER_VAPID_PRIVATE_KEY?.trim();
	const email = process.env.FLUXER_VAPID_EMAIL?.trim() || 'admin@sync.internal';
	if (!publicKey || !privateKey) return;

	let subscriptionsByUser: Awaited<ReturnType<PushSubscriptionRepository['getBulkPushSubscriptions']>>;
	try {
		subscriptionsByUser = await pushSubscriptionRepository.getBulkPushSubscriptions(userIds as unknown as Array<UserID>);
	} catch (error) {
		Logger.debug({error}, '[SYNC WebPush] Failed to fetch push subscriptions');
		return;
	}

	const payloadText = JSON.stringify(payload);
	const deliveries: Array<Promise<void>> = [];

	for (const [, subs] of subscriptionsByUser.entries()) {
		for (const sub of subs) {
			if (sub.platform !== 'web_push' || !sub.endpoint || !sub.p256dhKey || !sub.authKey) continue;
			deliveries.push(
				(async () => {
					try {
						const body = encryptWebPushPayload({
							payloadText,
							p256dh: sub.p256dhKey!,
							auth: sub.authKey!,
						});
						const authHeader = createVapidAuthorizationHeader({
							endpoint: sub.endpoint,
							publicKey,
							privateKey,
							subject: email,
						});
						const controller = new AbortController();
						const timer = setTimeout(() => controller.abort(), 5000);
						try {
							const res = await fetch(sub.endpoint, {
								method: 'POST',
								headers: {
									Authorization: authHeader,
									'Content-Encoding': 'aes128gcm',
									'Content-Type': 'application/octet-stream',
									TTL: String(ttlSeconds),
									Urgency: 'high',
								},
								body: new Uint8Array(body),
								signal: controller.signal,
							});
							if (res.status === 404 || res.status === 410) {
								await pushSubscriptionRepository
									.deletePushSubscription(sub.userId, sub.subscriptionId)
									.catch(() => {});
							}
						} finally {
							clearTimeout(timer);
						}
					} catch (error) {
						Logger.debug({error, userId: sub.userId}, '[SYNC WebPush] Push delivery failed');
					}
				})(),
			);
		}
	}

	await Promise.allSettled(deliveries);
}

export function scheduleIncomingCallPush(params: {
	recipientIds: Array<string>;
	channelId: string;
	messageId: string;
	caller?: CallCaller;
}): void {
	if (params.recipientIds.length === 0) return;
	const callerName = params.caller?.name || 'Someone';
	const tag = `call:${params.channelId}:${params.messageId}`;
	const payload = {
		type: 'call',
		title: `Incoming call from ${callerName}`,
		body: 'Tap to open SYNC and answer the voice call',
		tag,
		data: {
			type: 'call',
			channel_id: params.channelId,
			message_id: params.messageId,
			caller_id: params.caller?.id ?? null,
			caller_name: callerName,
			tag,
			url: `/channels/@me/${params.channelId}`,
		},
	};
	waitUntilVercel(sendWebPushToUsers(params.recipientIds, payload, 45).catch(() => {}));
}

export function scheduleClearCallPush(params: {
	recipientIds: Array<string>;
	channelId: string;
	messageId?: string;
}): void {
	if (params.recipientIds.length === 0) return;
	const tag = params.messageId ? `call:${params.channelId}:${params.messageId}` : undefined;
	const payload = {
		type: 'notification_clear',
		action: 'clear',
		...(tag ? {tag} : {}),
		data: {
			channel_id: params.channelId,
			...(params.messageId ? {message_id: params.messageId} : {}),
			...(tag ? {tag} : {}),
		},
	};
	waitUntilVercel(sendWebPushToUsers(params.recipientIds, payload, 30).catch(() => {}));
}
