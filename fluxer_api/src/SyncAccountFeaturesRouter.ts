// SPDX-License-Identifier: AGPL-3.0-or-later

import crypto from 'node:crypto';
import {revokeAllAuthSessions} from '@app/api/auth/AuthSessionRevocation';
import {RecoveryKitRepository} from '@app/api/auth/services/RecoveryKitRepository';
import {
	addPermanentAccountLike,
	getAccountLikesSummary,
	isValidSnowflakeId,
} from '@app/api/auth/SyncAccountLikesService';
import {
	consumeVerifiedRecoveryTransaction,
	dismissBindingReminder,
	getRecoveryBindingStatus,
	getRecoveryProviderLabel,
	getReminderState,
	linkRecoveryProvider,
	recordRecoveryOutcome,
	resolveFirebaseRecoveryConfig,
	startForgotProviderRecovery,
	unlinkRecoveryProvider,
	verifyForgotProviderRecovery,
} from '@app/api/auth/SyncRecoveryBindingService';
import {createUserID} from '@app/api/BrandedTypes';
import {Logger} from '@app/api/Logger';
import {getGatewayService} from '@app/api/middleware/ServiceRegistry';
import {getUserRepository} from '@app/api/middleware/ServiceSingletons';
import type {User} from '@app/api/models/User';
import {findPersonByLoginHandle, parseLoginHandle} from '@app/api/user/UniqueUsernames';
import {hashPassword, verifyPassword} from '@app/api/utils/PasswordUtils';
import {sha256Hex} from '@app/api/utils/SecretHash';
import type {HonoApp, HonoEnv} from '@app/api/types/HonoEnv';
import {
	generateRecoveryKey,
	RECOVERY_KEY_BYTE_LENGTH,
} from '@fluxer/constants/src/RecoveryKeyUtils';

const recoveryKits = new RecoveryKitRepository();

function jsonResponse(body: unknown, status = 200, extraHeaders?: Record<string, string>): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: {
			'Content-Type': 'application/json',
			'Cache-Control': 'no-store',
			...(extraHeaders ?? {}),
		},
	});
}

function getClientIp(request: Request): string {
	const xff = request.headers.get('x-forwarded-for');
	if (xff) {
		const first = xff.split(',')[0]?.trim();
		if (first) return first;
	}
	return request.headers.get('x-real-ip')?.trim() || 'unknown';
}

function buildInternalAuthHeaders(request: Request, authHeader: string): Record<string, string> {
	const headers: Record<string, string> = {Authorization: authHeader};
	// Forward client IP headers so Fluxer's IP middleware does not reject the internal /users/@me check with 403.
	for (const key of ['x-forwarded-for', 'x-real-ip', 'x-vercel-forwarded-for', 'cf-connecting-ip', 'user-agent']) {
		const val = request.headers.get(key);
		if (val) headers[key] = val;
	}
	if (!headers['x-forwarded-for'] && !headers['x-real-ip']) {
		headers['x-real-ip'] = '127.0.0.1';
	}
	return headers;
}

async function resolveSessionUser(app: HonoApp<HonoEnv>, request: Request): Promise<User | null> {
	const rawHeader = request.headers.get('authorization')?.trim();
	if (!rawHeader) return null;
	// Fluxer UserMiddleware expects raw session tokens without "Bearer "; also retry stripped for older cached clients.
	const candidates = rawHeader.startsWith('Bearer ')
		? [rawHeader.slice('Bearer '.length).trim(), rawHeader]
		: [rawHeader];
	for (const headerValue of candidates) {
		if (!headerValue) continue;
		try {
			const meRes = await app.fetch(
				new Request('http://internal/api/v1/users/@me', {
					method: 'GET',
					headers: buildInternalAuthHeaders(request, headerValue),
				}),
			);
			if (meRes.status !== 200) continue;
			const meJson = (await meRes.json()) as {id?: string};
			if (!meJson?.id || !isValidSnowflakeId(meJson.id)) continue;
			const userRepo = getUserRepository();
			const user = await userRepo.findUnique(createUserID(BigInt(meJson.id)));
			if (!user || user.isBot || user.isSystem || user.pendingDeletionAt !== null) continue;
			return user;
		} catch {
			// Try next candidate
		}
	}
	return null;
}

async function readJsonBody(request: Request): Promise<Record<string, unknown>> {
	try {
		const parsed = await request.json();
		if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
			return parsed as Record<string, unknown>;
		}
		return {};
	} catch {
		return {};
	}
}

function isUsableTargetUser(user: User | null): user is User {
	return Boolean(user && !user.isSystem && user.pendingDeletionAt === null);
}

async function resolveLoginToUserId(login: string): Promise<string | null> {
	const userRepo = getUserRepository();
	const trimmed = login.trim();
	if (!trimmed) return null;
	let user: User | null = null;
	if (trimmed.includes('@')) {
		user = await userRepo.findByEmail(trimmed.toLowerCase());
	} else {
		const handle = parseLoginHandle(trimmed);
		if (handle) {
			user = await findPersonByLoginHandle(userRepo, handle);
		}
	}
	if (!user || user.isBot || user.isSystem || user.pendingDeletionAt !== null) {
		return null;
	}
	return user.id.toString();
}

function issueNewRecoveryKey(): {formatted: string; secretHash: string; createdAt: Date} {
	const {key, formatted} = generateRecoveryKey(new Uint8Array(crypto.randomBytes(RECOVERY_KEY_BYTE_LENGTH)));
	return {formatted, secretHash: sha256Hex(key), createdAt: new Date()};
}

function reportSecurityNoticeAttempt(user: User, eventLabel: string, detail: string): boolean {
	// Never log secrets, recovery keys, or provider tokens.
	// Honest behavior: return false when outbound SMTP/transactional email is not wired.
	Logger.info(
		{
			userId: user.id.toString(),
			hasEmail: Boolean(user.email),
			emailVerified: user.emailVerified,
			eventLabel,
			detail,
		},
		'[SYNC Recovery] Security notice queued (configure outbound email provider for email delivery)',
	);
	return false;
}

export async function handleSyncAccountFeaturesRequest(
	request: Request,
	reqUrl: URL,
	app: HonoApp<HonoEnv>,
): Promise<Response | null> {
	const method = request.method.toUpperCase();
	const pathname = reqUrl.pathname;

	// ===== PERMANENT ACCOUNT-TO-ACCOUNT LIKES =====
	const likesMatch = /^\/api\/v1\/sync\/users\/([^/]+)\/likes$/.exec(pathname);
	if (likesMatch) {
		const targetUserId = decodeURIComponent(likesMatch[1] ?? '');
		if (!isValidSnowflakeId(targetUserId)) {
			return jsonResponse({code: 'INVALID_USER_ID', message: 'Invalid user ID.'}, 400);
		}

		if (method === 'GET') {
			const caller = await resolveSessionUser(app, request);
			const summary = await getAccountLikesSummary(targetUserId, caller ? caller.id.toString() : null);
			return jsonResponse(summary, 200);
		}

		if (method === 'POST') {
			const caller = await resolveSessionUser(app, request);
			if (!caller) {
				return jsonResponse({code: 'UNAUTHORIZED', message: 'Sign in to like this account.'}, 401);
			}
			// Derive liker strictly from authenticated session; ignore any client-supplied liker_id.
			const userRepo = getUserRepository();
			const result = await addPermanentAccountLike({
				likerUserId: caller.id.toString(),
				targetUserId,
				verifyTargetExists: async (id) => {
					const target = await userRepo.findUnique(createUserID(BigInt(id)));
					return isUsableTargetUser(target);
				},
			});
			if (!result.ok) {
				return jsonResponse(
					{
						code: result.code,
						message: result.message,
						...(result.data ?? {}),
					},
					result.status,
					result.retryAfterSec ? {'Retry-After': String(result.retryAfterSec)} : undefined,
				);
			}
			return jsonResponse(result.data, result.status);
		}

		// Explicit contract: permanent likes cannot be deleted / unliked.
		return jsonResponse(
			{code: 'METHOD_NOT_ALLOWED', message: 'Account likes are permanent and cannot be removed.'},
			405,
			{Allow: 'GET, POST'},
		);
	}

	// ===== FIREBASE LINKED-PROVIDER ACCOUNT RECOVERY & SECURITY REMINDER =====
	if (pathname === '/api/v1/sync/recovery/config' && method === 'GET') {
		const cfg = resolveFirebaseRecoveryConfig();
		return jsonResponse(
			{
				configured: cfg.configured,
				providers: cfg.providers,
				missing_config: cfg.missingConfig,
				// Only public client config is exposed when configured; never service-account secrets.
				firebase: cfg.configured
					? {
							projectId: cfg.projectId,
							authDomain: cfg.authDomain,
							apiKey: cfg.apiKey,
						}
					: null,
			},
			200,
		);
	}

	if (pathname === '/api/v1/sync/recovery/status' && method === 'GET') {
		const caller = await resolveSessionUser(app, request);
		if (!caller) return jsonResponse({code: 'UNAUTHORIZED', message: 'Unauthorized'}, 401);
		const kit = await recoveryKits.find(caller.id);
		const status = await getRecoveryBindingStatus(caller.id.toString(), kit !== null);
		return jsonResponse(status, 200);
	}

	if (pathname === '/api/v1/sync/recovery/reminder' && method === 'GET') {
		const caller = await resolveSessionUser(app, request);
		if (!caller) return jsonResponse({code: 'UNAUTHORIZED', message: 'Unauthorized'}, 401);
		const state = await getReminderState(caller.id.toString());
		return jsonResponse(
			{
				eligible: state.eligible,
				dismissed: state.dismissed,
				has_linked_provider: state.hasLinkedProvider,
				rollout_cutoff_iso: state.rolloutCutoffIso,
			},
			200,
		);
	}

	if (pathname === '/api/v1/sync/recovery/reminder/dismiss' && method === 'POST') {
		const caller = await resolveSessionUser(app, request);
		if (!caller) return jsonResponse({code: 'UNAUTHORIZED', message: 'Unauthorized'}, 401);
		const res = await dismissBindingReminder(caller.id.toString());
		return jsonResponse(res, 200);
	}

	if (pathname === '/api/v1/sync/recovery/link' && method === 'POST') {
		const caller = await resolveSessionUser(app, request);
		if (!caller) return jsonResponse({code: 'UNAUTHORIZED', message: 'Unauthorized'}, 401);
		const body = await readJsonBody(request);
		const idToken = typeof body.id_token === 'string' ? body.id_token : '';
		const currentPassword = typeof body.current_password === 'string' ? body.current_password : '';
		const confirmReplace = body.confirm_replace === true;

		if (!currentPassword || !caller.passwordHash) {
			return jsonResponse(
				{code: 'PASSWORD_REQUIRED', message: 'Enter your current SYNC password to link a recovery provider.'},
				400,
			);
		}
		const passwordValid = await verifyPassword({password: currentPassword, passwordHash: caller.passwordHash});
		if (!passwordValid) {
			return jsonResponse({code: 'INVALID_PASSWORD', message: 'Current SYNC password is incorrect.'}, 401);
		}

		const linked = await linkRecoveryProvider({
			userId: caller.id.toString(),
			idToken,
			confirmReplace,
		});
		if (!linked.ok) {
			return jsonResponse({code: linked.code, message: linked.message}, linked.status);
		}
		const providerLabel = getRecoveryProviderLabel(linked.binding.provider);
		const emailNoticeSent = reportSecurityNoticeAttempt(
			caller,
			linked.replaced ? 'recovery_provider_replaced' : 'recovery_provider_linked',
			`Linked ${providerLabel} as a recovery provider.`,
		);
		return jsonResponse(
			{
				ok: true,
				replaced: linked.replaced,
				linked_provider: linked.binding,
				email_notice_sent: emailNoticeSent,
			},
			200,
		);
	}

	if (pathname === '/api/v1/sync/recovery/unlink' && method === 'POST') {
		const caller = await resolveSessionUser(app, request);
		if (!caller) return jsonResponse({code: 'UNAUTHORIZED', message: 'Unauthorized'}, 401);
		const body = await readJsonBody(request);
		const currentPassword = typeof body.current_password === 'string' ? body.current_password : '';
		const confirmUnlink = body.confirm_unlink === true;
		const acknowledgeOnlyMethod = body.acknowledge_only_method === true;

		if (!currentPassword || !caller.passwordHash) {
			return jsonResponse(
				{code: 'PASSWORD_REQUIRED', message: 'Enter your current SYNC password to unlink your recovery provider.'},
				400,
			);
		}
		const passwordValid = await verifyPassword({password: currentPassword, passwordHash: caller.passwordHash});
		if (!passwordValid) {
			return jsonResponse({code: 'INVALID_PASSWORD', message: 'Current SYNC password is incorrect.'}, 401);
		}

		const kit = await recoveryKits.find(caller.id);
		const unlinked = await unlinkRecoveryProvider({
			userId: caller.id.toString(),
			hasRecoveryKit: kit !== null,
			confirmUnlink,
			acknowledgeOnlyMethod,
		});
		if (!unlinked.ok) {
			return jsonResponse({code: unlinked.code, message: unlinked.message}, unlinked.status);
		}
		const providerLabel = getRecoveryProviderLabel(unlinked.unlinked_provider);
		const emailNoticeSent = reportSecurityNoticeAttempt(
			caller,
			'recovery_provider_unlinked',
			`Unlinked ${providerLabel} recovery provider.`,
		);
		return jsonResponse(
			{
				ok: true,
				unlinked_provider: unlinked.unlinked_provider,
				email_notice_sent: emailNoticeSent,
			},
			200,
		);
	}

	if (pathname === '/api/v1/sync/recovery/forgot/start' && method === 'POST') {
		const body = await readJsonBody(request);
		const login = typeof body.login === 'string' ? body.login : '';
		if (!login.trim()) {
			return jsonResponse(
				{code: 'LOGIN_REQUIRED', message: 'Enter your SYNC username or email address to continue.'},
				400,
			);
		}
		const res = await startForgotProviderRecovery({
			login,
			clientIp: getClientIp(request),
			resolveUserIdByLogin: resolveLoginToUserId,
		});
		if (!res.ok) {
			return jsonResponse({code: res.code, message: res.message}, res.status);
		}
		return jsonResponse(res, 200);
	}

	if (pathname === '/api/v1/sync/recovery/forgot/verify' && method === 'POST') {
		const body = await readJsonBody(request);
		const transactionId = typeof body.transaction_id === 'string' ? body.transaction_id : '';
		const idToken = typeof body.id_token === 'string' ? body.id_token : '';
		const res = await verifyForgotProviderRecovery({
			transactionId,
			idToken,
			clientIp: getClientIp(request),
		});
		if (!res.ok) {
			return jsonResponse({code: res.code, message: res.message}, res.status);
		}
		return jsonResponse(res, 200);
	}

	if (pathname === '/api/v1/sync/recovery/forgot/complete' && method === 'POST') {
		const body = await readJsonBody(request);
		const transactionId = typeof body.transaction_id === 'string' ? body.transaction_id : '';
		const resetToken = typeof body.reset_token === 'string' ? body.reset_token : '';
		const newPassword = typeof body.new_password === 'string' ? body.new_password : '';

		// Validate password before consuming the verified recovery token so a typo doesn't waste it.
		if (newPassword.length < 8 || newPassword.length > 128) {
			return jsonResponse(
				{code: 'INVALID_PASSWORD', message: 'Your new password must be between 8 and 128 characters.'},
				400,
			);
		}

		const consumed = await consumeVerifiedRecoveryTransaction({transactionId, resetToken});
		if (!consumed.ok) {
			return jsonResponse({code: consumed.code, message: consumed.message}, consumed.status);
		}

		const userRepo = getUserRepository();
		const userId = createUserID(BigInt(consumed.userId));
		const user = await userRepo.findUnique(userId);
		if (!user || user.isBot || user.isSystem || user.pendingDeletionAt !== null) {
			return jsonResponse({code: 'UNKNOWN_USER', message: 'Account is no longer available.'}, 404);
		}

		const previousKit = await recoveryKits.find(userId);
		const issued = issueNewRecoveryKey();
		let rotatedKit = false;
		try {
			if (previousKit) {
				const swapped = await recoveryKits.replaceIfUnchanged({
					userId,
					expectedSecretHash: previousKit.secret_hash,
					secretHash: issued.secretHash,
					createdAt: issued.createdAt,
				});
				if (!swapped) {
					await recordRecoveryOutcome({
						userId: consumed.userId,
						succeeded: false,
						reason: 'recovery_kit_cas_conflict',
					});
					return jsonResponse(
						{code: 'RECOVERY_CONFLICT', message: 'Recovery state changed concurrently. Please try again.'},
						409,
					);
				}
			} else {
				await recoveryKits.upsert({
					user_id: userId,
					secret_hash: issued.secretHash,
					created_at: issued.createdAt,
				});
			}
			rotatedKit = true;

			const passwordHash = await hashPassword(newPassword);
			await userRepo.patchUpsert(
				userId,
				{
					password_hash: passwordHash,
					password_last_changed_at: new Date(),
				},
				user.toRow(),
			);
			await userRepo.deleteAllPasswordResetTokens(userId);
			const sessionsRevoked = await revokeAllAuthSessions(
				{users: userRepo, gateway: getGatewayService()},
				userId,
			);

			await recordRecoveryOutcome({userId: consumed.userId, succeeded: true});
			const emailNoticeSent = reportSecurityNoticeAttempt(
				user,
				'account_recovered_via_provider',
				'Your SYNC password was reset and your previous recovery kit was permanently invalidated.',
			);

			return jsonResponse(
				{
					ok: true,
					user_id: userId.toString(),
					username: user.username,
					recovery_key: issued.formatted,
					created_at: issued.createdAt.toISOString(),
					sessions_revoked: sessionsRevoked,
					email_notice_sent: emailNoticeSent,
				},
				200,
			);
		} catch (error) {
			if (rotatedKit) {
				try {
					if (previousKit) {
						await recoveryKits.replaceIfUnchanged({
							userId,
							expectedSecretHash: issued.secretHash,
							secretHash: previousKit.secret_hash,
							createdAt: previousKit.created_at,
						});
					} else {
						await recoveryKits.delete(userId);
					}
				} catch (restoreError) {
					Logger.error({error: restoreError, userId: userId.toString()}, '[SYNC Recovery] Failed to roll back recovery kit');
				}
			}
			await recordRecoveryOutcome({
				userId: consumed.userId,
				succeeded: false,
				reason: error instanceof Error ? error.name : 'unknown_error',
			});
			Logger.error({error, userId: userId.toString()}, '[SYNC Recovery] Failed to complete provider account recovery');
			return jsonResponse(
				{code: 'RECOVERY_COMPLETE_FAILED', message: 'Could not complete account recovery. Please try again.'},
				500,
			);
		}
	}

	return null;
}
