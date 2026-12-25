// SPDX-License-Identifier: AGPL-3.0-or-later

import './SyncEnvSetup';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {Context} from 'hono';
import {buildAPIConfigFromMaster, Config, initializeConfig} from '@app/api/Config';
import {createAPIApp} from '@app/api/App';
import {setInjectedMessageResponseDataService} from '@app/api/channel/services/message/MessageResponseDataService';
import {setDatabaseQueryExecutor} from '@app/api/database/CassandraQueryExecution';
import {getFirebaseTable, isFirebaseConfigured, putFirebaseTable} from '@app/api/database/FirebaseClient';
import {
	findCustomBadge,
	insertCustomBadgeIfMissing,
	writeCustomBadgePositionRow,
} from '@app/api/instance/custom_badges/CustomBadgeRepository';
import {
	DEFAULT_SYNC_TIER_LIMITS,
	FOUNDER_BADGE_ID,
	getSyncBadgeByAssetPath,
	SYNC_BADGE_CATALOG,
	type SyncLimitsConfig,
	type SyncTierLimits,
	type SyncUserLimitOverrides,
	VERIFIED_BADGE_ID,
} from './SyncBadgeCatalog';
import {PremiumFlags, UserFlags} from '@fluxer/constants/src/UserConstants';
import {scheduleLegacySyntheticCleanupOnce} from '@app/api/database/FirebaseAuthSync';
import {FirebaseQueryExecutor} from '@app/api/database/FirebaseQueryExecutor';
import {deserializeReviver, PersistentDevQueryExecutor} from '@app/api/database/PersistentDevQueryExecutor';
import {VercelBlobQueryExecutor} from '@app/api/database/VercelBlobQueryExecutor';
import {CatboxStorageService} from '@app/api/infrastructure/CatboxStorageService';
import type {IStorageService} from '@app/api/infrastructure/IStorageService';
import {SearchProvider} from '@app/api/infrastructure/SearchProvider';
import {setInjectedUsersServiceClient} from '@app/api/infrastructure/UsersServiceClient';
import {isVercelBlobConfigured, waitUntilVercel} from '@app/api/infrastructure/VercelBlobClient';
import {
	expandMediaPathCandidates,
	inferMimeType,
	inferMimeTypeFromBuffer,
	VercelBlobStorageService,
} from '@app/api/infrastructure/VercelBlobStorageService';
import {initializeLogger, Logger} from '@app/api/Logger';
import {loadConfig} from '@fluxer/config/src/ConfigLoader';
import {createLogger} from '@fluxer/logger/src/Logger';
import {
	setInjectedBlueskyOAuthService,
	setInjectedGatewayService,
	setInjectedKVProvider,
	setInjectedMediaService,
	setInjectedSnowflakeService,
	setInjectedWorkerService,
} from '@app/api/middleware/ServiceRegistry';
import {
	getInstanceConfigRepository,
	getUserRepository,
	setInjectedGifService,
	setInjectedStorageService,
	setInjectedUnfurlerService,
} from '@app/api/middleware/ServiceSingletons';
import {DirectKlipyGifProvider} from '@app/api/gif/DirectKlipyGifProvider';
import {setInjectedSearchProvider} from '@app/api/SearchFactory';
import {MockBlueskyOAuthService} from '@app/api/test/mocks/MockBlueskyOAuthService';
import {DevUnfurlerService} from '@app/api/infrastructure/DevUnfurlerService';
import {RepositoryBackedMessageResponseDataService} from '@app/api/test/mocks/RepositoryBackedMessageResponseDataService';
import {NoopWorkerService} from '@app/api/test/NoopWorkerService';
import {TestMediaService} from '@app/api/test/TestMediaService';
import type {HonoApp, HonoEnv} from '@app/api/types/HonoEnv';
import {SyncUsersServiceClient} from '@app/SyncInProcessServices';
import {handleSyncGatewayHttpRequest} from '@app/SyncGatewayServer';
import {SyncGatewayService} from '@app/SyncGatewayService';
import {SyncKVProvider, SyncSnowflakeService} from '@app/SyncKVProvider';
import {getSyncVoiceCapabilities, resolveSyncLiveKitConfig, SyncRealtimeBus} from '@app/SyncRealtimeBus';
import {
	getRewardedAdProviderStatus,
	SyncUraniumService,
	UraniumError,
	verifyRewardedAdSignature,
} from '@app/SyncUraniumService';
import {VOICE_P2P_MAX_PARTICIPANTS} from '@fluxer/constants/src/LimitConstants';
import {DEFAULT_VOICE_P2P_CONFIG} from '@fluxer/schema/src/domains/admin/VoiceP2pSchemas';

interface SyncStorageExtras {
	resolveMediaBuffer?: (
		rawPath: string,
	) => Promise<{buffer?: Buffer; redirectUrl?: string; contentType: string; etag?: string} | null>;
	uploadPart?: (params: {
		bucket: string;
		key: string;
		uploadId: string;
		partNumber: number;
		body: Buffer;
	}) => Promise<string>;
}

const MUTATION_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

function parseForwardedOrigin(request: Request): {origin: string; host: string; proto: string} {
	const reqUrl = new URL(request.url);
	const rawHost =
		request.headers.get('x-forwarded-host')?.split(',')[0]?.trim() ||
		request.headers.get('host')?.trim() ||
		reqUrl.host;
	const rawProto =
		request.headers.get('x-forwarded-proto')?.split(',')[0]?.trim() ||
		reqUrl.protocol.replace(/:$/, '') ||
		'https';
	const proto = rawProto === 'http' || rawProto === 'https' ? rawProto : 'https';
	return {origin: `${proto}://${rawHost}`, host: rawHost, proto};
}

function isAllowedDynamicOrigin(origin: string): boolean {
	try {
		const url = new URL(origin);
		if (
			url.hostname === 'localhost' ||
			url.hostname === '127.0.0.1' ||
			url.hostname.endsWith('.vercel.app')
		) {
			return true;
		}
		if (Config.endpoints.webAppOrigins.includes(origin)) {
			return true;
		}
	} catch {
		return false;
	}
	return false;
}

function withCorsHeaders(response: Response, requestOrigin: string | null): Response {
	if (!requestOrigin || !isAllowedDynamicOrigin(requestOrigin)) {
		return response;
	}
	const headers = new Headers(response.headers);
	if (!headers.has('Access-Control-Allow-Origin')) {
		headers.set('Access-Control-Allow-Origin', requestOrigin);
		headers.set('Access-Control-Allow-Credentials', 'true');
		headers.set('Vary', 'Origin');
	}
	return new Response(response.body, {
		status: response.status,
		statusText: response.statusText,
		headers,
	});
}

function applyOriginDiscoveryEndpoints(
	payload: Record<string, unknown>,
	originInfo: {origin: string; host: string; proto: string},
): Record<string, unknown> {
	const wsProto = originInfo.proto === 'https' ? 'wss' : 'ws';
	return {
		...payload,
		endpoints: {
			...(typeof payload.endpoints === 'object' && payload.endpoints !== null ? payload.endpoints : {}),
			api: `${originInfo.origin}/api`,
			api_client: `${originInfo.origin}/api`,
			api_public: `${originInfo.origin}/api`,
			gateway: `${wsProto}://${originInfo.host}/gateway`,
			media: `${originInfo.origin}/media`,
			upload_relay: originInfo.origin,
			static_cdn: `${originInfo.origin}/static`,
			marketing: originInfo.origin,
			admin: `${originInfo.origin}/admin`,
			invite: `${originInfo.origin}/invite`,
			gift: `${originInfo.origin}/gift`,
			webapp: originInfo.origin,
		},
	};
}

function parseVerifiedRelayToken(
	token: string,
): {b: string; k: string; u?: string; p?: number; ct?: string; mb?: number; e?: number} | null {
	try {
		const [payloadB64, sigB64] = token.split('.');
		if (!payloadB64 || !sigB64) return null;
		const secret = Buffer.from(Config.mediaProxy.uploadRelay.relaySecretBase64, 'base64');
		const expectedSig = crypto.createHmac('sha256', secret).update(payloadB64).digest('base64url');
		if (
			sigB64.length !== expectedSig.length ||
			!crypto.timingSafeEqual(Buffer.from(sigB64), Buffer.from(expectedSig))
		) {
			return null;
		}
		const payload = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8')) as {
			b?: string;
			k?: string;
			u?: string;
			p?: number;
			ct?: string;
			mb?: number;
			e?: number;
		};
		if (!payload.b || !payload.k) return null;
		if (payload.e && Math.floor(Date.now() / 1000) > payload.e + 60) return null;
		return {
			b: payload.b,
			k: payload.k,
			u: payload.u,
			p: payload.p,
			ct: payload.ct,
			mb: payload.mb,
			e: payload.e,
		};
	} catch {
		return null;
	}
}

function registerSyncMediaAndRelayRoutes(
	app: HonoApp,
	storageService: IStorageService & SyncStorageExtras,
): void {
	const handleUploadRelay = async (ctx: Context<HonoEnv>) => {
		const reqUrl = new URL(ctx.req.url);
		const tokenParam = reqUrl.searchParams.get('t');
		const tokenPayload = tokenParam ? parseVerifiedRelayToken(tokenParam) : null;
		if (tokenParam && !tokenPayload) {
			return ctx.json({code: 'INVALID_RELAY_TOKEN', message: 'Invalid or expired upload relay token'}, 403);
		}

		const prefixMatch = /^\/(?:api\/v1|api|v1)?\/?upload-relay\/([^/]+)\/(.+)$/.exec(reqUrl.pathname);
		const bucket = tokenPayload?.b || prefixMatch?.[1] || ctx.req.param('bucket') || Config.s3.buckets.uploads;
		const key = decodeURIComponent(tokenPayload?.k || prefixMatch?.[2] || ctx.req.param('key') || '');
		if (!key) {
			return ctx.json({code: 'INVALID_UPLOAD_KEY', message: 'Missing object key'}, 400);
		}
		const body = Buffer.from(await ctx.req.arrayBuffer());
		if (tokenPayload?.mb && body.byteLength > tokenPayload.mb) {
			return ctx.json({code: 'PAYLOAD_TOO_LARGE', message: 'Upload exceeds signed limit'}, 413);
		}
		const uploadId = tokenPayload?.u || reqUrl.searchParams.get('uploadId') || undefined;
		const partNumRaw = tokenPayload?.p ?? reqUrl.searchParams.get('partNumber');
		const partNumber = partNumRaw != null ? Number(partNumRaw) : undefined;
		const contentType = tokenPayload?.ct || ctx.req.header('content-type') || inferMimeType(key);

		let etag: string;
		if (
			uploadId &&
			partNumber &&
			Number.isInteger(partNumber) &&
			partNumber > 0 &&
			storageService.uploadPart
		) {
			etag = await storageService.uploadPart({
				bucket,
				key,
				uploadId,
				partNumber,
				body,
			});
		} else {
			await storageService.uploadObject({
				bucket,
				key,
				body,
				contentType,
			});
			etag = `"${crypto.createHash('md5').update(body).digest('hex')}"`;
		}
		return ctx.json({ok: true, bucket, key, etag}, 200, {
			ETag: etag,
			'Access-Control-Allow-Origin': '*',
			'Access-Control-Expose-Headers': 'ETag',
		});
	};

	app.put('/upload-relay/:bucket/:key{.+}', handleUploadRelay);
	app.post('/upload-relay/:bucket/:key{.+}', handleUploadRelay);
	app.put('/v1/relay/:key{.+}', handleUploadRelay);
	app.post('/v1/relay/:key{.+}', handleUploadRelay);
	app.put('/relay/:key{.+}', handleUploadRelay);
	app.post('/relay/:key{.+}', handleUploadRelay);

	app.get('/media/:path{.+}', async (ctx) => {
		const reqUrl = new URL(ctx.req.url);
		const rawPath = decodeURIComponent(reqUrl.pathname.replace(/^\/(?:api\/v1|api|v1)?\/?media\/?/, ''));
		if (!rawPath) {
			return ctx.body(null, 404);
		}

		let resolved: {buffer?: Buffer; redirectUrl?: string; contentType: string; etag?: string} | null = null;
		if (typeof storageService.resolveMediaBuffer === 'function') {
			resolved = await storageService.resolveMediaBuffer(rawPath);
		}
		if (!resolved) {
			const pathCandidates = expandMediaPathCandidates(rawPath);
			const candidates: Array<{bucket: string; key: string}> = [];
			for (const candidatePath of pathCandidates) {
				const slashIdx = candidatePath.indexOf('/');
				if (slashIdx > 0) {
					candidates.push({bucket: candidatePath.slice(0, slashIdx), key: candidatePath.slice(slashIdx + 1)});
				}
				candidates.push({bucket: Config.s3.buckets.cdn, key: candidatePath});
				candidates.push({bucket: Config.s3.buckets.uploads, key: candidatePath});
				candidates.push({bucket: 'avatars', key: candidatePath});
			}
			for (const candidate of candidates) {
				try {
					const bytes = await storageService.readObject(candidate.bucket, candidate.key);
					const detected = inferMimeTypeFromBuffer(bytes, rawPath);
					resolved = {
						buffer: Buffer.from(bytes),
						contentType: detected !== 'application/octet-stream' ? detected : inferMimeType(candidate.key),
						etag: `"${crypto.createHash('md5').update(bytes).digest('hex')}"`,
					};
					break;
				} catch {
					// Try next bucket
				}
			}
		}

		if (!resolved) {
			const catalogBadge = getSyncBadgeByAssetPath(rawPath);
			if (catalogBadge) {
				resolved = {
					buffer: Buffer.from(catalogBadge.svg, 'utf8'),
					contentType: 'image/svg+xml',
					etag: `"sync-badge-${catalogBadge.slug}-v2"`,
				};
			}
		}

		if (!resolved && (rawPath.startsWith('emoji/') || rawPath.startsWith('badges/'))) {
			const safeRel = path.posix.normalize(rawPath);
			if (!safeRel.startsWith('..') && !path.isAbsolute(safeRel)) {
				const roots = [
					path.resolve(process.cwd(), 'fluxer_static'),
					path.resolve(process.cwd(), '..', 'fluxer_static'),
					path.resolve(process.cwd(), 'fluxer_app', 'dist', 'static'),
					path.resolve(process.cwd(), '..', 'fluxer_app', 'dist', 'static'),
				];
				for (const root of roots) {
					const fullPath = path.resolve(root, safeRel);
					if (fullPath.startsWith(root + path.sep) && fs.existsSync(fullPath)) {
						try {
							const bytes = fs.readFileSync(fullPath);
							resolved = {
								buffer: bytes,
								contentType: inferMimeType(safeRel),
								etag: `"${crypto.createHash('md5').update(bytes).digest('hex')}"`,
							};
							break;
						} catch {
							// Try next candidate
						}
					}
				}
			}
		}

		if (!resolved) {
			return ctx.json({code: 'UNKNOWN_MEDIA', message: 'Media not found'}, 404);
		}

		if (resolved.redirectUrl && !resolved.buffer) {
			return new Response(null, {
				status: 302,
				headers: {
					Location: resolved.redirectUrl,
					'Cache-Control': 'public, max-age=3600',
					'Access-Control-Allow-Origin': '*',
					...(resolved.etag ? {ETag: resolved.etag} : {}),
				},
			});
		}

		const headers: Record<string, string> = {
			'Content-Type': resolved.contentType,
			'Cache-Control':
				rawPath.startsWith('badges/')
					? 'public, max-age=300, must-revalidate'
					: 'public, max-age=31536000, immutable',
			'Access-Control-Allow-Origin': '*',
			...(resolved.etag ? {ETag: resolved.etag} : {}),
		};
		const ifNoneMatch = ctx.req.header('if-none-match');
		if (resolved.etag && ifNoneMatch && ifNoneMatch === resolved.etag) {
			return new Response(null, {status: 304, headers});
		}
		return new Response(resolved.buffer ?? Buffer.alloc(0), {status: 200, headers});
	});
}

export class SyncRuntime {
	readonly bus = new SyncRealtimeBus();
	readonly gatewayService = new SyncGatewayService(this.bus);
	private firebaseExecutor: FirebaseQueryExecutor | null = null;
	private blobExecutor: VercelBlobQueryExecutor | null = null;
	private devExecutor: PersistentDevQueryExecutor | null = null;
	private app: HonoApp | null = null;
	private initPromise: Promise<void> | null = null;
	private shutdownApiFn: (() => Promise<void>) | null = null;

	async ensureReady(): Promise<void> {
		if (!this.initPromise) {
			this.initPromise = this.initializeInternal().catch((error) => {
				this.initPromise = null;
				throw error;
			});
		}
		await this.initPromise;
	}

	private async initializeInternal(): Promise<void> {
		initializeLogger(createLogger('sync-api'));
		const masterConfig = await loadConfig();
		initializeConfig(buildAPIConfigFromMaster(masterConfig));

		const dbBackend = process.env.SYNC_DATABASE_BACKEND?.trim().toLowerCase();
		if (!process.env.FLUXER_POSTGRES_URL) {
			if (dbBackend === 'blob' && isVercelBlobConfigured()) {
				this.blobExecutor = new VercelBlobQueryExecutor();
				setDatabaseQueryExecutor(this.blobExecutor);
				await this.blobExecutor.ensurePreloaded();
			} else if (isFirebaseConfigured()) {
				this.firebaseExecutor = new FirebaseQueryExecutor();
				setDatabaseQueryExecutor(this.firebaseExecutor);
				await this.firebaseExecutor.ensurePreloaded();
			} else if (!process.env.VERCEL || process.env.SYNC_DATA_DIR?.trim()) {
				this.devExecutor = new PersistentDevQueryExecutor();
				setDatabaseQueryExecutor(this.devExecutor);
			} else {
				throw new Error(
					'SYNC_FIREBASE_NOT_CONFIGURED: Set FIREBASE_DATABASE_URL (or FIREBASE_PROJECT_ID + FIREBASE_SERVICE_ACCOUNT_JSON) in Vercel Environment Variables to store database data in Firebase.',
				);
			}
		}

		setInjectedKVProvider(new SyncKVProvider());
		setInjectedSnowflakeService(new SyncSnowflakeService());
		setInjectedGatewayService(this.gatewayService);
		setInjectedWorkerService(new NoopWorkerService());

		const storageBackend = process.env.SYNC_STORAGE_BACKEND?.trim().toLowerCase();
		const storageService: IStorageService & SyncStorageExtras =
			storageBackend === 'blob' && isVercelBlobConfigured()
				? new VercelBlobStorageService()
				: (new CatboxStorageService() as unknown as IStorageService & SyncStorageExtras);
		setInjectedStorageService(storageService);
		setInjectedMediaService(new TestMediaService(storageService));

		const searchProvider = new SearchProvider(null);
		await searchProvider.initialize();
		setInjectedSearchProvider(searchProvider);
		setInjectedUnfurlerService(new DevUnfurlerService());
		setInjectedBlueskyOAuthService(new MockBlueskyOAuthService());
		setInjectedUsersServiceClient(new SyncUsersServiceClient());
		setInjectedMessageResponseDataService(new RepositoryBackedMessageResponseDataService());
		setInjectedGifService(
			new DirectKlipyGifProvider(async () => {
				try {
					const effective = await getInstanceConfigRepository().getEffectiveGifConfig();
					const active = effective.active_api_key?.trim();
					if (active) return active;
				} catch {
					// Fall back to environment default when instance config is unavailable
				}
				return process.env.FLUXER_KLIPY_API_KEY?.trim() || null;
			}),
		);

		const corsOrigins = [...new Set([...Config.endpoints.webAppOrigins, 'http://localhost:5173', 'http://localhost:3000'])];
		const api = await createAPIApp({
			config: Config,
			logger: Logger,
			corsOrigins,
			mountApiPrefix: true,
			registerRoutes: (routes) => registerSyncMediaAndRelayRoutes(routes, storageService),
			enableBackgroundQueue: false,
		});

		await api.initialize();
		this.app = api.app;
		this.shutdownApiFn = api.shutdown;

		await this.bootstrapDefaultInstanceConfig();
		await this.flushPersistence();
	}

	private async bootstrapDefaultInstanceConfig(): Promise<void> {
		try {
			const repo = getInstanceConfigRepository();
			const currentPublic = await repo.getAppPublicConfig();
			if (!currentPublic.setup.configured || currentPublic.branding.product_name !== 'SYNC') {
				await repo.writeAppPublicConfig({
					setup: {configured: true},
					branding: {
						product_name: 'SYNC',
						theme_color: currentPublic.branding.theme_color || '#5865F2',
					},
				});
			}

			const useLiveKitByDefault =
				resolveSyncLiveKitConfig() !== null && process.env.SYNC_VOICE_PREFER_P2P !== '1';
			const voiceP2p = await repo.getVoiceP2pConfig();
			if (useLiveKitByDefault && voiceP2p.enabled) {
				await repo.setVoiceP2pConfig({
					...DEFAULT_VOICE_P2P_CONFIG,
					...voiceP2p,
					enabled: false,
				});
			} else if (
				!useLiveKitByDefault &&
				(!voiceP2p.enabled || voiceP2p.rollout_basis_points < 10000)
			) {
				await repo.setVoiceP2pConfig({
					...DEFAULT_VOICE_P2P_CONFIG,
					...voiceP2p,
					enabled: true,
					rollout_basis_points: 10000,
					max_participants: Math.max(voiceP2p.max_participants, VOICE_P2P_MAX_PARTICIPANTS),
				});
			}

			const configuredCaptcha = process.env.FLUXER_CAPTCHA_PROVIDER?.trim().toLowerCase();
			if (configuredCaptcha === 'none' || configuredCaptcha === 'altcha') {
				const captchaConfig = await repo.getCaptchaConfig();
				if (captchaConfig.provider !== configuredCaptcha) {
					await repo.updateCaptchaConfig({provider: configuredCaptcha});
				}
			}

			// Run one-time maintenance and badge verification asynchronously so cold starts respond immediately.
			waitUntilVercel(scheduleLegacySyntheticCleanupOnce().catch(() => {}));
			waitUntilVercel(ensureSyncGrantedBadgesOnce().catch(() => {}));
			await this.flushPersistence();
		} catch (error) {
			Logger.warn({error}, '[SYNC Runtime] Default instance bootstrap completed with warnings');
		}
	}

	async flushPersistence(): Promise<void> {
		await Promise.all([
			this.firebaseExecutor ? this.firebaseExecutor.flushPendingWrites() : Promise.resolve(),
			this.blobExecutor ? this.blobExecutor.flushPendingWrites() : Promise.resolve(),
			this.bus.flushPendingWrites(),
		]);
		if (this.devExecutor) {
			this.devExecutor.flush();
		}
	}

	async handleHttpRequest(request: Request, env?: unknown): Promise<Response> {
		try {
			await this.ensureReady();
		} catch (error) {
			const msg = error instanceof Error ? error.message : 'Internal server error';
			if (msg.includes('SYNC_FIREBASE_NOT_CONFIGURED')) {
				return new Response(
					JSON.stringify({
						code: 'FIREBASE_NOT_CONFIGURED',
						message:
							'Firebase database is not configured. Set FIREBASE_DATABASE_URL (or FIREBASE_PROJECT_ID + FIREBASE_SERVICE_ACCOUNT_JSON) in Vercel Environment Variables.',
					}),
					{status: 503, headers: {'Content-Type': 'application/json'}},
				);
			}
			if (/store is suspended|store_suspended/i.test(msg)) {
				return new Response(
					JSON.stringify({
						code: 'STORAGE_STORE_SUSPENDED',
						message:
							'Vercel Blob store is suspended. Configure Firebase (FIREBASE_DATABASE_URL) instead of Vercel Storage.',
					}),
					{status: 503, headers: {'Content-Type': 'application/json'}},
				);
			}
			throw error;
		}
		if (!this.app) {
			return new Response(JSON.stringify({message: 'SYNC server initializing'}), {
				status: 503,
				headers: {'Content-Type': 'application/json'},
			});
		}

		const reqUrl = new URL(request.url);
		const reqOrigin = request.headers.get('origin');
		const originInfo = parseForwardedOrigin(request);
		const shouldRewriteDiscovery =
			!process.env.SYNC_BACKEND_URL?.trim() &&
			reqUrl.pathname.endsWith('/.well-known/fluxer') &&
			isAllowedDynamicOrigin(originInfo.origin);

		let forwardReq = request;
		let clientIfNoneMatch: string | null = null;
		if (shouldRewriteDiscovery) {
			clientIfNoneMatch = request.headers.get('if-none-match');
			if (clientIfNoneMatch) {
				const strippedHeaders = new Headers(request.headers);
				strippedHeaders.delete('if-none-match');
				forwardReq = new Request(request, {headers: strippedHeaders});
			}
		}

		// Ensure Config.mediaProxy.uploadRelay.endpoint matches the active origin on presign requests
		if (!process.env.SYNC_BACKEND_URL?.trim() && isAllowedDynamicOrigin(originInfo.origin)) {
			Config.mediaProxy.uploadRelay.endpoint = originInfo.origin;
		}

		if (request.method === 'OPTIONS' && reqOrigin && isAllowedDynamicOrigin(reqOrigin)) {
			const res = new Response(null, {
				status: 204,
				headers: {
					'Access-Control-Allow-Origin': reqOrigin,
					'Access-Control-Allow-Credentials': 'true',
					'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
					'Access-Control-Allow-Headers':
						request.headers.get('access-control-request-headers') ||
						'Authorization, Content-Type, X-Super-Properties, X-Fluxer-Locale, X-Audit-Log-Reason, X-Sudo-Token',
					'Access-Control-Max-Age': '86400',
					Vary: 'Origin',
				},
			});
			return res;
		}

		if (
			request.method === 'GET' &&
			(reqUrl.pathname === '/api/v1/sync/voice/status' || reqUrl.pathname === '/sync/voice/status')
		) {
			return withCorsHeaders(
				new Response(JSON.stringify(getSyncVoiceCapabilities()), {
					status: 200,
					headers: {
						'Content-Type': 'application/json',
						'Cache-Control': 'no-store',
					},
				}),
				reqOrigin,
			);
		}

		if (
			request.method.toUpperCase() === 'GET' &&
			(reqUrl.pathname === '/api/v1/sync/badges/status' || reqUrl.pathname === '/sync/badges/status')
		) {
			return withCorsHeaders(
				new Response(JSON.stringify(lastGrantedBadgesSummary ?? {badgeExists: false, matched: []}), {
					status: 200,
					headers: {
						'Content-Type': 'application/json',
						'Cache-Control': 'no-store',
					},
				}),
				reqOrigin,
			);
		}

		if (reqUrl.pathname === '/api/v1/sync/limits' && request.method.toUpperCase() === 'GET') {
			const cfg = await loadSyncAdminConfigOnce();
			return withCorsHeaders(
				new Response(JSON.stringify({limits: cfg.limits, badgeCount: SYNC_BADGE_CATALOG.length}), {
					status: 200,
					headers: {'Content-Type': 'application/json', 'Cache-Control': 'no-store'},
				}),
				reqOrigin,
			);
		}

		if (reqUrl.pathname.startsWith('/api/v1/sync/uranium/')) {
			const uraniumRes = await this.handleSyncUraniumRequest(request, reqUrl);
			return withCorsHeaders(uraniumRes, reqOrigin);
		}

		if (reqUrl.pathname.startsWith('/api/v1/sync/admin/')) {
			const adminRes = await this.handleSyncAdminRequest(request, reqUrl);
			return withCorsHeaders(adminRes, reqOrigin);
		}

		const gatewayHttpResponse = await handleSyncGatewayHttpRequest(request, this);
		if (gatewayHttpResponse) {
			return withCorsHeaders(gatewayHttpResponse, reqOrigin);
		}

		let response = await this.app.fetch(forwardReq, env as Record<string, unknown> | undefined);

		if (
			shouldRewriteDiscovery &&
			response.status === 200 &&
			(response.headers.get('content-type') || '').includes('application/json')
		) {
			const rawJson = (await response.json()) as Record<string, unknown>;
			const rewritten = applyOriginDiscoveryEndpoints(rawJson, originInfo);
			const bodyText = JSON.stringify(rewritten);
			const etag = `"${crypto.createHash('sha256').update(bodyText).digest('base64url').slice(0, 27)}"`;
			const headers = new Headers(response.headers);
			headers.set('ETag', etag);
			headers.delete('content-length');
			if (clientIfNoneMatch && clientIfNoneMatch === etag) {
				response = new Response(null, {status: 304, headers});
			} else {
				response = new Response(bodyText, {status: 200, headers});
			}
		}

		if (MUTATION_METHODS.has(request.method.toUpperCase())) {
			await this.flushPersistence();
		} else {
			waitUntilVercel(this.flushPersistence());
		}

		return withCorsHeaders(response, reqOrigin);
	}

	async handleSyncUraniumRequest(request: Request, reqUrl: URL): Promise<Response> {
		const json = (body: unknown, status = 200) =>
			new Response(JSON.stringify(body), {
				status,
				headers: {'Content-Type': 'application/json', 'Cache-Control': 'no-store'},
			});
		const service = getSharedUraniumService();
		const method = request.method.toUpperCase();
		const pathname = reqUrl.pathname;

		const resolveCaller = async (): Promise<{
			id: string;
			username: string;
			isOwner: boolean;
			isAdmin: boolean;
		} | null> => {
			const authHeader = request.headers.get('authorization');
			if (!authHeader || !this.app) return null;
			const meRes = await this.app.fetch(
				new Request('http://internal/api/v1/users/@me', {
					method: 'GET',
					headers: {Authorization: authHeader},
				}),
			);
			if (meRes.status !== 200) return null;
			const meJson = (await meRes.json()) as {id?: string};
			if (!meJson?.id) return null;
			const userRepo = getUserRepository();
			const user = await userRepo.findUnique(BigInt(meJson.id) as never);
			if (!user) return null;
			const isOwner = user.acls.has('*') || isFounderUsername(user.username);
			const isAdmin =
				isOwner ||
				user.acls.has('admin:authenticate') ||
				user.acls.has('user:lookup') ||
				user.acls.has('user:update:badges') ||
				user.acls.has('user:update:flags');
			return {id: user.id.toString(), username: user.username, isOwner, isAdmin};
		};

		try {
			// Server-to-server rewarded ad provider callback (HMAC-SHA256 verified, replay-protected)
			if (pathname === '/api/v1/sync/uranium/ads/callback' && method === 'POST') {
				const rawBody = await request.text();
				const sig = request.headers.get('x-sync-ad-signature');
				if (!verifyRewardedAdSignature(rawBody, sig)) {
					await service.recordInvalidAdWebhook('Missing or invalid HMAC signature on /ads/callback');
					return json({message: 'Invalid ad provider webhook signature'}, 401);
				}
				const payload = JSON.parse(rawBody || '{}') as {session_id?: string; provider_tx_id?: string};
				if (!payload.session_id || !payload.provider_tx_id) {
					return json({message: 'session_id and provider_tx_id are required'}, 400);
				}
				const result = await service.completeVerifiedAdReward({
					sessionId: String(payload.session_id),
					providerTxId: String(payload.provider_tx_id),
					source: 'webhook',
				});
				return json(result);
			}

			// Public profile read (strict backend privacy enforcement)
			const profileMatch = /^\/api\/v1\/sync\/uranium\/profile\/(\d+)$/.exec(pathname);
			if (profileMatch && method === 'GET') {
				const caller = await resolveCaller();
				const data = await service.getProfileUraniumAndDecorations(profileMatch[1]!, caller?.id ?? null);
				return json(data);
			}

			const caller = await resolveCaller();
			if (!caller) {
				return json({message: 'Unauthorized'}, 401);
			}

			if (pathname === '/api/v1/sync/uranium/wallet' && method === 'GET') {
				const summary = await service.getWalletSummary(caller.id);
				return json({...summary, is_admin: caller.isAdmin});
			}

			if (pathname === '/api/v1/sync/uranium/transactions' && method === 'GET') {
				const limit = Number(reqUrl.searchParams.get('limit') ?? 50);
				return json(await service.listTransactions(caller.id, Number.isFinite(limit) ? limit : 50));
			}

			if (pathname === '/api/v1/sync/uranium/privacy' && method === 'PATCH') {
				const body = (await request.json().catch(() => null)) as {show_balance_on_profile?: boolean} | null;
				if (!body || typeof body.show_balance_on_profile !== 'boolean') {
					return json({message: 'show_balance_on_profile boolean is required'}, 400);
				}
				return json(await service.setPrivacy(caller.id, body.show_balance_on_profile));
			}

			if (pathname === '/api/v1/sync/uranium/marketplace' && method === 'GET') {
				return json(await service.getMarketplace(caller.id));
			}

			if (pathname === '/api/v1/sync/uranium/inventory' && method === 'GET') {
				return json(await service.getInventory(caller.id));
			}

			const purchaseMatch = /^\/api\/v1\/sync\/uranium\/packs\/([a-zA-Z0-9_-]+)\/purchase$/.exec(pathname);
			if (purchaseMatch && method === 'POST') {
				const body = (await request.json().catch(() => ({}))) as {idempotency_key?: string};
				const idemKey =
					request.headers.get('idempotency-key') ||
					(typeof body.idempotency_key === 'string' ? body.idempotency_key : null);
				// Never accept client-submitted prices or balances
				return json(await service.purchasePack(caller.id, purchaseMatch[1]!, idemKey));
			}

			if (pathname === '/api/v1/sync/uranium/equip' && method === 'PUT') {
				const body = (await request.json().catch(() => null)) as {
					category?: string;
					decoration_id?: string | null;
				} | null;
				if (!body || typeof body.category !== 'string') {
					return json({message: 'category is required'}, 400);
				}
				return json(
					await service.equipDecoration(
						caller.id,
						body.category,
						typeof body.decoration_id === 'string' ? body.decoration_id : null,
					),
				);
			}

			if (pathname === '/api/v1/sync/uranium/ads/start' && method === 'POST') {
				return json(await service.startAdSession(caller.id));
			}

			if (pathname === '/api/v1/sync/uranium/ads/cancel' && method === 'POST') {
				const body = (await request.json().catch(() => null)) as {session_id?: string} | null;
				if (!body?.session_id) return json({message: 'session_id is required'}, 400);
				return json(await service.cancelAdSession(caller.id, String(body.session_id)));
			}

			// Development/test mode rewarded ad completion (strictly disabled in live production unless opted in)
			if (pathname === '/api/v1/sync/uranium/ads/dev-complete' && method === 'POST') {
				const status = getRewardedAdProviderStatus();
				if (!status.devAdsEnabled) {
					return json(
						{
							message:
								'Development rewarded ad completion is disabled. Configure SYNC_REWARDED_AD_PROVIDER and SYNC_REWARDED_AD_WEBHOOK_SECRET for live verified callbacks.',
						},
						403,
					);
				}
				const body = (await request.json().catch(() => null)) as {session_id?: string} | null;
				if (!body?.session_id) return json({message: 'session_id is required'}, 400);
				return json(
					await service.completeVerifiedAdReward({
						sessionId: String(body.session_id),
						providerTxId: `dev_${String(body.session_id)}`,
						source: 'dev_test',
					}),
				);
			}

			// ── Admin Routes ──────────────────────────────────────────────
			if (pathname.startsWith('/api/v1/sync/uranium/admin/')) {
				if (!caller.isAdmin) {
					return json({message: 'Forbidden: Administrator privileges required'}, 403);
				}

				if (pathname === '/api/v1/sync/uranium/admin/overview' && method === 'GET') {
					return json(await service.getAdminOverview());
				}

				if (pathname === '/api/v1/sync/uranium/admin/config' && method === 'PUT') {
					const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
					if (!body) return json({message: 'Invalid JSON payload'}, 400);
					return json(
						await service.updateConfig(
							{
								adsEnabled:
									typeof (body.ads_enabled ?? body.adsEnabled) === 'boolean'
										? Boolean(body.ads_enabled ?? body.adsEnabled)
										: undefined,
								adRewardAmount: Number(body.ad_reward_amount ?? body.adRewardAmount),
								dailyEarnLimit: Number(body.daily_earn_limit ?? body.dailyEarnLimit),
								hourlyAdLimit: Number(body.hourly_ad_limit ?? body.hourlyAdLimit),
								adCooldownSeconds: Number(body.ad_cooldown_seconds ?? body.adCooldownSeconds),
							},
							caller.username,
						),
					);
				}

				if (pathname === '/api/v1/sync/uranium/admin/packs' && method === 'POST') {
					const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
					if (!body) return json({message: 'Invalid JSON payload'}, 400);
					return json(await service.createPack(body, caller.username), 201);
				}

				const packAdminMatch = /^\/api\/v1\/sync\/uranium\/admin\/packs\/([a-zA-Z0-9_-]+)$/.exec(pathname);
				if (packAdminMatch && method === 'PATCH') {
					const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
					if (!body) return json({message: 'Invalid JSON payload'}, 400);
					return json(await service.updatePack(packAdminMatch[1]!, body, caller.username));
				}
				if (packAdminMatch && method === 'DELETE') {
					return json(await service.deletePack(packAdminMatch[1]!));
				}

				if (pathname === '/api/v1/sync/uranium/admin/decorations' && method === 'POST') {
					const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
					if (!body) return json({message: 'Invalid JSON payload'}, 400);
					return json(await service.createDecoration(body), 201);
				}

				const decoAdminMatch = /^\/api\/v1\/sync\/uranium\/admin\/decorations\/([a-zA-Z0-9_-]+)$/.exec(pathname);
				if (decoAdminMatch && method === 'DELETE') {
					return json(await service.removeDecorationFromPack(decoAdminMatch[1]!));
				}

				if (pathname === '/api/v1/sync/uranium/admin/adjust' && method === 'POST') {
					const body = (await request.json().catch(() => null)) as {
						user_id?: string;
						amount?: number;
						reason?: string;
					} | null;
					if (!body?.user_id || body.amount === undefined || !body.reason) {
						return json({message: 'user_id, amount, and reason are required'}, 400);
					}
					return json(
						await service.adminAdjustBalance(
							String(body.user_id),
							Number(body.amount),
							String(body.reason),
							caller.username,
						),
					);
				}
			}

			return json({message: 'Unknown Uranium route'}, 404);
		} catch (error) {
			if (error instanceof UraniumError) {
				return json({code: error.code, message: error.message}, error.status);
			}
			Logger.error({error, pathname, method}, '[SYNC Uranium] Request failed');
			return json({message: 'Internal Uranium service error'}, 500);
		}
	}

	async handleSyncAdminRequest(request: Request, reqUrl: URL): Promise<Response> {
		const json = (body: unknown, status = 200) =>
			new Response(JSON.stringify(body), {
				status,
				headers: {'Content-Type': 'application/json', 'Cache-Control': 'no-store'},
			});

		const authHeader = request.headers.get('authorization');
		if (!authHeader || !this.app) {
			return json({message: 'Unauthorized'}, 401);
		}
		const meRes = await this.app.fetch(
			new Request('http://internal/api/v1/users/@me', {
				method: 'GET',
				headers: {Authorization: authHeader},
			}),
		);
		if (meRes.status !== 200) {
			return json({message: 'Invalid or expired admin session'}, 401);
		}
		const meJson = (await meRes.json()) as {id?: string};
		if (!meJson?.id) {
			return json({message: 'Invalid session user'}, 401);
		}
		const userRepo = getUserRepository();
		const caller = await userRepo.findUnique(BigInt(meJson.id) as never);
		if (!caller) {
			return json({message: 'Admin user not found'}, 401);
		}
		const isOwner = caller.acls.has('*') || isFounderUsername(caller.username);
		const isAdmin =
			isOwner ||
			caller.acls.has('admin:authenticate') ||
			caller.acls.has('user:lookup') ||
			caller.acls.has('user:update:badges') ||
			caller.acls.has('user:update:flags');
		if (!isAdmin) {
			return json({message: 'Forbidden: Administrator privileges required'}, 403);
		}

		const method = request.method.toUpperCase();
		const pathname = reqUrl.pathname;
		const cfg = await loadSyncAdminConfigOnce();

		// GET /api/v1/sync/admin/config
		if (pathname === '/api/v1/sync/admin/config' && method === 'GET') {
			return json({
				limits: cfg.limits,
				badges: SYNC_BADGE_CATALOG.map((b) => ({
					id: b.id,
					position: b.position,
					slug: b.slug,
					name: b.name,
					description: b.description,
					category: b.category,
					color: b.color,
					asset: b.asset,
					assetUrl: `/api/media/${b.asset}`,
					svg: b.svg,
				})),
				overrideCount: Object.keys(cfg.userOverrides).length,
			});
		}

		// PUT /api/v1/sync/admin/limits
		if (pathname === '/api/v1/sync/admin/limits' && method === 'PUT') {
			if (!isOwner && !caller.acls.has('user:update:flags')) {
				return json({message: 'Forbidden: Owner or flag-update ACL required'}, 403);
			}
			const body = (await request.json().catch(() => null)) as Partial<SyncLimitsConfig> | null;
			if (!body || !body.free || !body.premium) {
				return json({message: 'Both free and premium limit objects are required'}, 400);
			}
			const sanitizeTier = (raw: Partial<SyncTierLimits>, fallback: SyncTierLimits): SyncTierLimits => {
				const num = (v: unknown, def: number, min: number, max: number) => {
					const n = Number(v);
					return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : def;
				};
				const resVal = raw.maxScreenShareRes;
				const allowedRes = new Set(['720p', '1080p', '1440p', '4k']);
				return {
					maxUploadSizeMB: num(raw.maxUploadSizeMB, fallback.maxUploadSizeMB, 1, 10000),
					maxGuilds: num(raw.maxGuilds, fallback.maxGuilds, 1, 5000),
					maxMessageLength: num(raw.maxMessageLength, fallback.maxMessageLength, 100, 20000),
					maxBioLength: num(raw.maxBioLength, fallback.maxBioLength, 10, 5000),
					maxCustomBadgesPerUser: num(raw.maxCustomBadgesPerUser, fallback.maxCustomBadgesPerUser, 0, 100),
					maxPinnedMessages: num(raw.maxPinnedMessages, fallback.maxPinnedMessages, 0, 1000),
					customEmojiLimit: num(raw.customEmojiLimit, fallback.customEmojiLimit, 0, 5000),
					voiceBitrateKbps: num(raw.voiceBitrateKbps, fallback.voiceBitrateKbps, 16, 512),
					maxScreenShareRes:
						typeof resVal === 'string' && allowedRes.has(resVal)
							? (resVal as SyncTierLimits['maxScreenShareRes'])
							: fallback.maxScreenShareRes,
					allowAnimatedAvatars:
						typeof raw.allowAnimatedAvatars === 'boolean'
							? raw.allowAnimatedAvatars
							: fallback.allowAnimatedAvatars,
					allowPunkTheme:
						typeof raw.allowPunkTheme === 'boolean' ? raw.allowPunkTheme : fallback.allowPunkTheme,
				};
			};
			cfg.limits = {
				free: sanitizeTier(body.free, DEFAULT_SYNC_TIER_LIMITS.free),
				premium: sanitizeTier(body.premium, DEFAULT_SYNC_TIER_LIMITS.premium),
				updatedAt: new Date().toISOString(),
				updatedBy: caller.username,
			};
			await persistSyncAdminConfig(cfg);
			return json({limits: cfg.limits});
		}

		// GET /api/v1/sync/admin/users
		if (pathname === '/api/v1/sync/admin/users' && method === 'GET') {
			const query = (reqUrl.searchParams.get('query') ?? '').trim().toLowerCase();
			const rawRes = await getFirebaseTable('users');
			const parsedTable =
				typeof rawRes?.rawJson === 'string' && rawRes.rawJson.trim().length > 0
					? (JSON.parse(rawRes.rawJson, deserializeReviver) as unknown)
					: rawRes;
			const userIds: Array<string> = [];
			const seen = new Set<string>();
			const collectIds = (node: unknown) => {
				if (!node || typeof node !== 'object') return;
				if (Array.isArray(node)) {
					for (const item of node) collectIds(item);
					return;
				}
				const obj = node as Record<string, unknown>;
				if (typeof obj.username === 'string' && obj.user_id != null) {
					const uid = String(obj.user_id);
					if (!seen.has(uid)) {
						seen.add(uid);
						userIds.push(uid);
					}
					return;
				}
				for (const val of Object.values(obj)) collectIds(val);
			};
			collectIds(parsedTable);

			const results: Array<Record<string, unknown>> = [];
			for (const uid of userIds) {
				if (!/^\d+$/.test(uid)) continue;
				const u = await userRepo.findUnique(BigInt(uid) as never);
				if (!u) continue;
				if (query) {
					const haystack = `${u.id} ${u.username} ${u.globalName ?? ''} ${u.email ?? ''}`.toLowerCase();
					if (!haystack.includes(query)) continue;
				}
				results.push({
					id: u.id.toString(),
					username: u.username,
					discriminator: u.discriminator,
					global_name: u.globalName,
					email: isOwner || caller.acls.has('user:view:email') ? u.email : null,
					email_verified: u.emailVerified,
					bot: u.isBot,
					system: u.isSystem,
					flags: u.flags.toString(),
					premium_flags: u.premiumFlags,
					premium_type: u.premiumType,
					is_premium:
						(u.premiumFlags & PremiumFlags.ENABLED_OVERRIDE) !== 0 ||
						(u.premiumType !== null && u.premiumType > 0),
					is_staff: (u.flags & UserFlags.STAFF) !== 0n,
					is_partner: (u.flags & UserFlags.PARTNER) !== 0n,
					is_bug_hunter: (u.flags & UserFlags.BUG_HUNTER) !== 0n,
					is_rate_limit_bypass: (u.flags & UserFlags.RATE_LIMIT_BYPASS) !== 0n,
					is_founder: isFounderUsername(u.username),
					badge_ids: Array.from(u.badgeIds, (id) => id.toString()),
					acls: Array.from(u.acls),
					temp_banned_until: u.tempBannedUntil ? u.tempBannedUntil.toISOString() : null,
					last_active_at: u.lastActiveAt ? u.lastActiveAt.toISOString() : null,
					last_active_ip: u.lastActiveIp,
					has_password: Boolean(u.passwordHash),
					has_totp: Boolean(u.totpSecret),
					custom_limits: cfg.userOverrides[u.id.toString()] ?? null,
				});
			}
			// Sort Founder first, then Staff, then Premium, then newest
			results.sort((a, b) => {
				const score = (u: Record<string, unknown>) =>
					(u.is_founder ? 100 : 0) + (u.is_staff ? 50 : 0) + (u.is_premium ? 20 : 0);
				return score(b) - score(a);
			});
			return json({users: results, total: results.length});
		}

		// PATCH /api/v1/sync/admin/users/:userId
		const userPatchMatch = /^\/api\/v1\/sync\/admin\/users\/(\d+)$/.exec(pathname);
		if (userPatchMatch && method === 'PATCH') {
			if (
				!isOwner &&
				!caller.acls.has('user:update:badges') &&
				!caller.acls.has('user:update:flags')
			) {
				return json({message: 'Forbidden: Missing update privileges'}, 403);
			}
			const targetId = userPatchMatch[1]!;
			const target = await userRepo.findUnique(BigInt(targetId) as never);
			if (!target) {
				return json({message: 'User not found'}, 404);
			}
			const body = (await request.json().catch(() => null)) as {
				badge_ids?: Array<string>;
				is_staff?: boolean;
				is_partner?: boolean;
				is_bug_hunter?: boolean;
				is_rate_limit_bypass?: boolean;
				is_premium?: boolean;
				email_verified?: boolean;
				acls?: Array<string>;
				global_name?: string | null;
				custom_limits?: SyncUserLimitOverrides | null;
			} | null;
			if (!body) {
				return json({message: 'Invalid JSON payload'}, 400);
			}

			let nextFlags = target.flags;
			const toggleBigFlag = (bit: bigint, enabled?: boolean) => {
				if (typeof enabled !== 'boolean') return;
				nextFlags = enabled ? nextFlags | bit : nextFlags & ~bit;
			};
			toggleBigFlag(UserFlags.STAFF, body.is_staff);
			toggleBigFlag(UserFlags.PARTNER, body.is_partner);
			toggleBigFlag(UserFlags.BUG_HUNTER, body.is_bug_hunter);
			toggleBigFlag(UserFlags.RATE_LIMIT_BYPASS, body.is_rate_limit_bypass);

			let nextPremiumFlags = target.premiumFlags;
			let nextPremiumType = target.premiumType;
			if (typeof body.is_premium === 'boolean') {
				if (body.is_premium) {
					nextPremiumFlags = nextPremiumFlags | PremiumFlags.ENABLED_OVERRIDE;
					if (!nextPremiumType) nextPremiumType = 2 as never;
				} else {
					nextPremiumFlags = nextPremiumFlags & ~PremiumFlags.ENABLED_OVERRIDE;
					nextPremiumType = null;
				}
			}

			const patch: Record<string, unknown> = {
				flags: nextFlags,
				premium_flags: nextPremiumFlags,
				premium_type: nextPremiumType,
			};
			if (Array.isArray(body.badge_ids)) {
				const validIds = new Set<bigint>();
				for (const raw of body.badge_ids) {
					if (/^\d+$/.test(String(raw))) {
						validIds.add(BigInt(String(raw)));
					}
				}
				patch.badge_ids = validIds;
			}
			if (typeof body.email_verified === 'boolean') {
				patch.email_verified = body.email_verified;
			}
			if (Array.isArray(body.acls) && isOwner) {
				patch.acls = new Set(body.acls.map((a) => String(a).trim()).filter(Boolean));
			}
			if (body.global_name !== undefined) {
				patch.global_name = body.global_name ? String(body.global_name).slice(0, 32) : null;
			}

			await userRepo.patchUpsert(target.id, patch as never, target.toRow());

			if (body.custom_limits !== undefined) {
				if (body.custom_limits === null || Object.keys(body.custom_limits).length === 0) {
					delete cfg.userOverrides[targetId];
				} else {
					cfg.userOverrides[targetId] = body.custom_limits;
				}
				await persistSyncAdminConfig(cfg);
			}
			await this.flushPersistence();

			const updated = await userRepo.findUnique(BigInt(targetId) as never);
			return json({
				ok: true,
				user: updated
					? {
							id: updated.id.toString(),
							username: updated.username,
							global_name: updated.globalName,
							flags: updated.flags.toString(),
							premium_flags: updated.premiumFlags,
							premium_type: updated.premiumType,
							is_premium:
								(updated.premiumFlags & PremiumFlags.ENABLED_OVERRIDE) !== 0 ||
								(updated.premiumType !== null && updated.premiumType > 0),
							is_staff: (updated.flags & UserFlags.STAFF) !== 0n,
							is_partner: (updated.flags & UserFlags.PARTNER) !== 0n,
							is_bug_hunter: (updated.flags & UserFlags.BUG_HUNTER) !== 0n,
							is_rate_limit_bypass: (updated.flags & UserFlags.RATE_LIMIT_BYPASS) !== 0n,
							badge_ids: Array.from(updated.badgeIds, (id) => id.toString()),
							acls: Array.from(updated.acls),
							custom_limits: cfg.userOverrides[targetId] ?? null,
						}
					: null,
			});
		}

		return json({message: 'Unknown SYNC admin route'}, 404);
	}

	async shutdown(): Promise<void> {
		await this.flushPersistence();
		if (this.shutdownApiFn) {
			await this.shutdownApiFn();
		}
	}
}

let sharedRuntime: SyncRuntime | null = null;
let sharedUraniumService: SyncUraniumService | null = null;

function getSharedUraniumService(): SyncUraniumService {
	if (!sharedUraniumService) {
		sharedUraniumService = new SyncUraniumService();
	}
	return sharedUraniumService;
}

interface SyncAdminPersistedConfig {
	limits: SyncLimitsConfig;
	userOverrides: Record<string, SyncUserLimitOverrides>;
	founderGrantedAllBadges?: boolean;
}

let cachedSyncAdminConfig: SyncAdminPersistedConfig | null = null;
let cachedSyncAdminConfigEtag: string | null = null;
let loadSyncAdminConfigPromise: Promise<SyncAdminPersistedConfig> | null = null;

async function loadSyncAdminConfigOnce(): Promise<SyncAdminPersistedConfig> {
	if (cachedSyncAdminConfig) return cachedSyncAdminConfig;
	if (loadSyncAdminConfigPromise) return loadSyncAdminConfigPromise;
	loadSyncAdminConfigPromise = (async () => {
		try {
			const res = await getFirebaseTable('sync_admin_config');
			const raw =
				res && res.statusCode === 200 && res.rawJson
					? (JSON.parse(res.rawJson) as Partial<SyncAdminPersistedConfig>)
					: null;
			cachedSyncAdminConfigEtag = res?.etag ?? null;
			cachedSyncAdminConfig = {
				limits: {
					free: {...DEFAULT_SYNC_TIER_LIMITS.free, ...(raw?.limits?.free ?? {})},
					premium: {...DEFAULT_SYNC_TIER_LIMITS.premium, ...(raw?.limits?.premium ?? {})},
					updatedAt: raw?.limits?.updatedAt,
					updatedBy: raw?.limits?.updatedBy,
				},
				userOverrides: raw?.userOverrides && typeof raw.userOverrides === 'object' ? raw.userOverrides : {},
				founderGrantedAllBadges: Boolean(raw?.founderGrantedAllBadges),
			};
		} catch (error) {
			Logger.warn({error}, '[SYNC Admin] Falling back to default tier limits');
			cachedSyncAdminConfig = {
				limits: {
					free: {...DEFAULT_SYNC_TIER_LIMITS.free},
					premium: {...DEFAULT_SYNC_TIER_LIMITS.premium},
				},
				userOverrides: {},
			};
		}
		return cachedSyncAdminConfig;
	})();
	return loadSyncAdminConfigPromise;
}

async function persistSyncAdminConfig(cfg: SyncAdminPersistedConfig): Promise<void> {
	cachedSyncAdminConfig = cfg;
	try {
		const res = await putFirebaseTable('sync_admin_config', JSON.stringify(cfg), cachedSyncAdminConfigEtag);
		cachedSyncAdminConfigEtag = res?.etag ?? cachedSyncAdminConfigEtag;
	} catch (error) {
		Logger.warn({error}, '[SYNC Admin] Failed to persist sync_admin_config to Firebase');
		throw error;
	}
}

let grantedBadgesPromise: Promise<void> | null = null;
let lastGrantedBadgesSummary: {
	badgeExists: boolean;
	totalBadgesSeeded?: number;
	totalUsersScanned: number;
	matched: Array<{
		username: string;
		globalName: string | null;
		hasStaff: boolean;
		hasVerified: boolean;
		hasFounder?: boolean;
		isOwner?: boolean;
		badgeCount?: number;
		avatarHash?: string | null;
		bannerHash?: string | null;
		avatarMediaPath?: string | null;
		bannerMediaPath?: string | null;
	}>;
} | null = null;
const CORE_STAFF_BADGE_ID = 900000000000000004n;
const MODERATOR_BADGE_ID = 900000000000000006n;
const OG_MEMBER_BADGE_ID = 900000000000000010n;
const SPECIAL_STAFF_BADGE_IDS = [OG_MEMBER_BADGE_ID, MODERATOR_BADGE_ID, CORE_STAFF_BADGE_ID] as const;

const GRANTED_BADGE_NEEDLES = ['veronika', 'mentalist', 'gigaboiz', 'gaboiz', 'indresh maurya', 'indreshmaurya'] as const;
const SPECIAL_BADGE_NEEDLES = ['indresh maurya', 'indreshmaurya', 'mentalist'] as const;

function normalizeBadgeIdentity(value: string): string {
	return value.trim().toLowerCase().replace(/[._-]+/g, ' ').replace(/\s+/g, ' ');
}

function isFounderUsername(username: string): boolean {
	return username.trim().toLowerCase() === 'gigaboiz';
}

function matchesGrantedBadgeUser(username: string, globalName: string): boolean {
	const u = normalizeBadgeIdentity(username);
	const g = normalizeBadgeIdentity(globalName);
	return GRANTED_BADGE_NEEDLES.some((needle) => u.includes(needle) || g.includes(needle));
}

function matchesSpecialBadgeUser(username: string, globalName: string): boolean {
	const u = normalizeBadgeIdentity(username);
	const g = normalizeBadgeIdentity(globalName);
	return SPECIAL_BADGE_NEEDLES.some((needle) => u.includes(needle) || g.includes(needle));
}

async function ensureSyncGrantedBadgesOnce(): Promise<void> {
	if (grantedBadgesPromise) return grantedBadgesPromise;
	grantedBadgesPromise = (async () => {
		try {
			let seededCount = 0;
			for (const def of SYNC_BADGE_CATALOG) {
				const existing = await findCustomBadge(BigInt(def.id));
				if (!existing) {
					const badge = {
						id: def.id,
						type: 'user' as const,
						position: BigInt(def.position),
						name: def.name,
						description: def.description,
						asset: def.asset,
						href: null,
						updatedAt: new Date(),
					};
					await insertCustomBadgeIfMissing(badge);
					await writeCustomBadgePositionRow(badge);
				}
				seededCount++;
			}

			const userRepo = getUserRepository();
			const rawRes = await getFirebaseTable('users');
			const parsedTable =
				typeof rawRes?.rawJson === 'string' && rawRes.rawJson.trim().length > 0
					? (JSON.parse(rawRes.rawJson, deserializeReviver) as unknown)
					: rawRes;
			const userEntries: Array<{uid: string; username: string; globalName: string}> = [];
			const seenUids = new Set<string>();
			const collectUsers = (node: unknown): void => {
				if (!node || typeof node !== 'object') return;
				if (Array.isArray(node)) {
					for (const item of node) collectUsers(item);
					return;
				}
				const rec = node as Record<string, unknown>;
				if (typeof rec.username === 'string' && rec.user_id != null) {
					const uid = String(rec.user_id);
					if (!seenUids.has(uid)) {
						seenUids.add(uid);
						userEntries.push({
							uid,
							username: rec.username.trim().toLowerCase(),
							globalName: typeof rec.global_name === 'string' ? rec.global_name.trim().toLowerCase() : '',
						});
					}
					return;
				}
				for (const val of Object.values(rec)) collectUsers(val);
			};
			collectUsers(parsedTable);

			const matched: Array<{
				username: string;
				globalName: string | null;
				hasStaff: boolean;
				hasVerified: boolean;
				hasFounder?: boolean;
				avatarHash?: string | null;
				bannerHash?: string | null;
				avatarMediaPath?: string | null;
				bannerMediaPath?: string | null;
			}> = [];
			const candidateUsers = userEntries.filter((entry) => matchesGrantedBadgeUser(entry.username, entry.globalName));
			Logger.info(
				{
					totalUsersScanned: userEntries.length,
					candidateCount: candidateUsers.length,
					nonTestUsers: userEntries
						.filter((e) => !/^(uivoice|dmcall|soak_|verify|test|p2p)/.test(e.username))
						.map((e) => ({u: e.username, g: e.globalName}))
						.slice(0, 20),
				},
				'[SYNC Badges] Scanned users table',
			);
			for (const entry of candidateUsers) {
				const user = await userRepo.findUnique(BigInt(entry.uid) as never);
				if (!user) {
					Logger.warn({uid: entry.uid, username: entry.username}, '[SYNC Badges] userRepo.findUnique returned null');
					continue;
				}
				const nextFlags = user.flags | UserFlags.STAFF;
				const nextBadges = new Set<bigint>(user.badgeIds);
				const hadBadge = nextBadges.has(VERIFIED_BADGE_ID);
				nextBadges.add(VERIFIED_BADGE_ID);
				const shouldHaveFounder = isFounderUsername(user.username);
				const hadFounder = nextBadges.has(FOUNDER_BADGE_ID);
				const shouldHaveSpecialBadges = matchesSpecialBadgeUser(user.username, user.globalName ?? '');
				let addedSpecialBadge = false;
				if (shouldHaveSpecialBadges) {
					for (const badgeId of SPECIAL_STAFF_BADGE_IDS) {
						if (!nextBadges.has(badgeId)) {
							nextBadges.add(badgeId);
							addedSpecialBadge = true;
						}
					}
				}
				const nextAcls = new Set<string>(user.acls);
				const hadOwnerAcl = nextAcls.has('*');
				let grantedAllNow = false;
				if (shouldHaveFounder) {
					nextBadges.add(FOUNDER_BADGE_ID);
					nextAcls.add('*');
					const syncCfg = await loadSyncAdminConfigOnce();
					if (!syncCfg.founderGrantedAllBadges) {
						for (const def of SYNC_BADGE_CATALOG) {
							nextBadges.add(BigInt(def.id));
						}
						syncCfg.founderGrantedAllBadges = true;
						await persistSyncAdminConfig(syncCfg);
						grantedAllNow = true;
					}
				}
				if (
					user.flags !== nextFlags ||
					!hadBadge ||
					addedSpecialBadge ||
					(shouldHaveFounder && (!hadFounder || !hadOwnerAcl || grantedAllNow)) ||
					!user.emailVerified
				) {
					await userRepo.patchUpsert(
						user.id,
						{
							flags: nextFlags,
							badge_ids: nextBadges,
							acls: nextAcls,
							email_verified: true,
						},
						user.toRow(),
					);
					Logger.info(
						{
							userId: user.id.toString(),
							username: user.username,
							founder: shouldHaveFounder,
							badgeCount: nextBadges.size,
						},
						'[SYNC Badges] Granted badges & privileges',
					);
				}
				matched.push({
					username: user.username,
					globalName: user.globalName ?? null,
					hasStaff: (nextFlags & UserFlags.STAFF) !== 0n,
					hasVerified: nextBadges.has(VERIFIED_BADGE_ID),
					hasFounder: nextBadges.has(FOUNDER_BADGE_ID),
					isOwner: nextAcls.has('*'),
					badgeCount: nextBadges.size,
					avatarHash: user.avatarHash ?? null,
					bannerHash: user.bannerHash ?? null,
					avatarMediaPath: user.avatarHash ? `/api/media/avatars/${user.id}/${user.avatarHash}.webp` : null,
					bannerMediaPath: user.bannerHash ? `/api/media/banners/${user.id}/${user.bannerHash}.webp` : null,
				});
			}
			lastGrantedBadgesSummary = {
				badgeExists: true,
				totalBadgesSeeded: seededCount,
				totalUsersScanned: userEntries.length,
				matched,
			};
		} catch (error) {
			Logger.warn({error}, '[SYNC Badges] Failed to grant badges');
		}
	})();
	return grantedBadgesPromise;
}

export function getSyncRuntime(): SyncRuntime {
	if (!sharedRuntime) {
		sharedRuntime = new SyncRuntime();
	}
	return sharedRuntime;
}
