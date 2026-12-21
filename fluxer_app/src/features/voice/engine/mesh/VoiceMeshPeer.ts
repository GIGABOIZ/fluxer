// SPDX-License-Identifier: AGPL-3.0-or-later

import {VoiceSignalSendResult} from '@app/features/gateway/transport/GatewaySocket';
import {Logger} from '@app/features/platform/utils/AppLogger';
import type {VoiceMeshEngine} from '@app/features/voice/engine/mesh/VoiceMeshEngine';
import type {VoiceMeshPeerStatus} from '@app/features/voice/engine/mesh/VoiceMeshPeers';
import {VOICE_MESH_TRACK_KINDS} from '@app/features/voice/engine/mesh/VoiceMeshSender';
import {
	VOICE_MESH_SOURCES,
	type VoiceMeshSignalData,
	type VoiceMeshSource,
	type VoiceMeshTrackInfo,
	voiceMeshTrackSid,
} from '@app/features/voice/engine/mesh/VoiceMeshSignal';
import {buildVoiceParticipantIdentity} from '@app/features/voice/utils/VoiceParticipantIdentity';
import {selectPublisherCodecPreferences, Track} from 'livekit-client';

const logger = new Logger('VoiceMeshPeer');

const SETUP_DEADLINE_MS = 25_000;
const DISCONNECTED_GRACE_MS = 2_500;
const RESTART_DEADLINE_MS = 10_000;
const MAX_PENDING_ICE_CANDIDATES = 96;

type VoiceMeshNegotiationSignal = Exclude<VoiceMeshSignalData, {t: 'tracks'} | {t: 'want'}>;

function withMimeType(mimeType: string): (codec: RTCRtpCodec) => boolean {
	return (codec) => codec.mimeType.toLowerCase() === mimeType;
}

function codecPreferences(src: VoiceMeshSource): Array<RTCRtpCodec> {
	const kind = VOICE_MESH_TRACK_KINDS[src];
	const codecs = RTCRtpReceiver.getCapabilities(kind)?.codecs ?? [];
	if (kind === Track.Kind.Audio) {
		return [...codecs.filter(withMimeType('audio/red')), ...codecs.filter(withMimeType('audio/opus'))];
	}
	return [
		...codecs.filter(withMimeType('video/vp8')),
		...selectPublisherCodecPreferences('h264', codecs).filter(withMimeType('video/h264')),
		...codecs.filter(withMimeType('video/vp9')),
		...codecs.filter(withMimeType('video/rtx')),
	];
}

function applyCodecPreferences(transceiver: RTCRtpTransceiver, src: VoiceMeshSource): void {
	const prefs = codecPreferences(src);
	if (prefs.length === 0 || typeof transceiver.setCodecPreferences !== 'function') return;
	try {
		transceiver.setCodecPreferences(prefs);
	} catch (error) {
		logger.debug('Skipping unsupported codec preference order', {src, error});
	}
}

function tuneOpusSdp(sdp: string): string {
	if (!sdp) return sdp;
	const lineEnding = sdp.includes('\r\n') ? '\r\n' : '\n';
	const lines = sdp.split(/\r?\n/);
	const opusPayloadTypes = new Set<string>();
	for (const line of lines) {
		const rtpmapMatch = /^a=rtpmap:(\d+)\s+opus\/48000(?:\/\d+)?/i.exec(line);
		if (rtpmapMatch?.[1]) {
			opusPayloadTypes.add(rtpmapMatch[1]);
		}
	}
	if (opusPayloadTypes.size === 0) return sdp;

	const desiredParams: ReadonlyArray<readonly [string, string]> = [
		['minptime', '10'],
		['useinbandfec', '1'],
		['usedtx', '0'],
		['maxplaybackrate', '48000'],
		['sprop-maxcapturerate', '48000'],
		['maxaveragebitrate', '128000'],
	];

	return lines
		.map((line) => {
			const fmtpMatch = /^a=fmtp:(\d+)\s+(.+)$/i.exec(line);
			if (!fmtpMatch || !opusPayloadTypes.has(fmtpMatch[1])) return line;
			const params = new Map<string, string>();
			for (const part of fmtpMatch[2].split(';')) {
				const trimmed = part.trim();
				if (!trimmed) continue;
				const eqIdx = trimmed.indexOf('=');
				if (eqIdx > 0) {
					params.set(trimmed.slice(0, eqIdx).trim().toLowerCase(), trimmed.slice(eqIdx + 1).trim());
				} else {
					params.set(trimmed, '');
				}
			}
			for (const [key, value] of desiredParams) {
				if (key === 'maxaveragebitrate') {
					const existing = Number(params.get(key));
					if (Number.isFinite(existing) && existing >= Number(value)) continue;
				}
				params.set(key, value);
			}
			const serialized = [...params.entries()].map(([k, v]) => (v === '' ? k : `${k}=${v}`)).join(';');
			return `a=fmtp:${fmtpMatch[1]} ${serialized}`;
		})
		.join(lineEnding);
}

export class VoiceMeshPeer {
	readonly participantSid: string;
	readonly identity: string;
	readonly isOfferer: boolean;
	status: VoiceMeshPeerStatus = 'connecting';
	remoteTracks: ReadonlyArray<VoiceMeshTrackInfo> = [];
	remoteWant: ReadonlySet<string> = new Set();
	localWant: {v: number; sids: Array<string>} | null = null;
	infoVersion = 0;
	setupMs: number | null = null;
	iceRestarted = false;
	private readonly createdAt = performance.now();
	private remoteTracksVersion = 0;
	private remoteWantVersion = 0;
	private pc: RTCPeerConnection | null = null;
	private transceivers: ReadonlyArray<RTCRtpTransceiver> = [];
	private generation = 0;
	private generationRetries = 0;
	private answered = false;
	private restarting = false;
	private closed = false;
	private queue: Promise<void> = Promise.resolve();
	private readonly pendingSenderSyncs = new Map<VoiceMeshSource, Promise<void>>();
	private readonly pendingRemoteIce = new Map<number, Array<RTCIceCandidateInit | null>>();
	private localIceCandidates: Array<RTCIceCandidateInit | null> = [];
	private setupTimer: ReturnType<typeof setTimeout> | null = null;
	private disconnectedTimer: ReturnType<typeof setTimeout> | null = null;
	private restartTimer: ReturnType<typeof setTimeout> | null = null;

	constructor(
		private readonly engine: VoiceMeshEngine,
		readonly connectionId: string,
		readonly userId: string,
		localConnectionId: string,
	) {
		this.participantSid = `PA_${connectionId}`;
		this.identity = buildVoiceParticipantIdentity(userId, connectionId);
		this.isOfferer = localConnectionId < connectionId;
	}

	get rtpTransceivers(): ReadonlyArray<RTCRtpTransceiver> {
		return this.transceivers;
	}

	rtpSender(src: VoiceMeshSource): RTCRtpSender | null {
		return this.transceivers[VOICE_MESH_SOURCES.indexOf(src)]?.sender ?? null;
	}

	rtpReceiver(src: VoiceMeshSource): RTCRtpReceiver | null {
		return this.transceivers[VOICE_MESH_SOURCES.indexOf(src)]?.receiver ?? null;
	}

	getStats(): Promise<RTCStatsReport> | null {
		return this.pc?.getStats() ?? null;
	}

	start(): void {
		this.armSetupDeadline();
		void this.enqueue(async () => {
			if (this.isOfferer) {
				if (!this.pc) await this.startGeneration();
				return;
			}
			if (this.generation === 0) this.send({t: 'need-offer', g: 0});
		});
	}

	resume(): void {
		if (this.closed || this.status === 'failed') return;
		if (this.status === 'connected') {
			if (this.restarting) void this.enqueue(() => this.recover());
			return;
		}
		// Keep an in-flight PeerConnection intact across transient gateway reconnects instead of tearing down ICE gathering.
		if (this.pc && this.pc.connectionState !== 'failed' && this.pc.connectionState !== 'closed') {
			if (this.isOfferer && !this.answered && this.pc.signalingState === 'have-local-offer' && this.pc.localDescription?.sdp) {
				this.send({t: 'offer', g: this.generation, sdp: this.pc.localDescription.sdp});
				for (const candidate of this.localIceCandidates) {
					this.send({t: 'ice', g: this.generation, c: candidate});
				}
				return;
			}
			if (!this.isOfferer && this.generation === 0) {
				this.send({t: 'need-offer', g: 0});
			}
			return;
		}
		if (this.isOfferer) {
			void this.enqueue(() => this.startGeneration());
			return;
		}
		this.armSetupDeadline();
		this.send({t: 'need-offer', g: 0});
	}

	handleSignal(data: VoiceMeshSignalData): void {
		if (this.closed || this.status === 'failed') return;
		switch (data.t) {
			case 'tracks':
				this.receiveTracks(data.v, data.tracks);
				return;
			case 'want':
				this.receiveWant(data.v, data.sids);
				return;
			default:
				void this.enqueue(() => this.negotiate(data));
		}
	}

	send(data: VoiceMeshSignalData): void {
		if (this.closed || this.status === 'failed') return;
		if (this.engine.sendPeerSignal(this, data) !== VoiceSignalSendResult.Oversized) return;
		logger.warn('Voice signal exceeds the gateway frame cap', {connectionId: this.connectionId, type: data.t});
		this.fail();
	}

	requestSenderSync(src: VoiceMeshSource): Promise<void> {
		const pending = this.pendingSenderSyncs.get(src);
		if (pending) return pending;
		const run = this.enqueue(async () => {
			this.pendingSenderSyncs.delete(src);
			await this.engine.syncPeerSender(this, src);
		});
		this.pendingSenderSyncs.set(src, run);
		return run;
	}

	close(): void {
		if (this.closed) return;
		this.closed = true;
		this.resetTransport();
		this.pendingSenderSyncs.clear();
	}

	private receiveTracks(v: number, tracks: ReadonlyArray<VoiceMeshTrackInfo>): void {
		if (v <= this.remoteTracksVersion) return;
		const sources = new Set<VoiceMeshSource>();
		for (const track of tracks) {
			if (sources.has(track.src) || track.sid !== voiceMeshTrackSid(this.connectionId, track.src)) return;
			sources.add(track.src);
		}
		this.remoteTracksVersion = v;
		this.remoteTracks = tracks;
		this.engine.handlePeerTracks(this);
	}

	private receiveWant(v: number, sids: ReadonlyArray<string>): void {
		if (v <= this.remoteWantVersion) return;
		this.remoteWantVersion = v;
		this.remoteWant = new Set(sids);
		this.engine.handlePeerWant();
	}

	private async negotiate(data: VoiceMeshNegotiationSignal): Promise<void> {
		if (this.status === 'failed') return;
		switch (data.t) {
			case 'offer':
				if (this.isOfferer || data.g < this.generation) return;
				if (data.g > this.generation) {
					await this.acceptGeneration(data.g, data.sdp);
					return;
				}
				await this.answerRestart(data.sdp);
				return;
			case 'answer': {
				const pc = this.pc;
				if (!this.isOfferer || !pc || data.g !== this.generation || pc.signalingState !== 'have-local-offer') return;
				await pc.setRemoteDescription({type: 'answer', sdp: data.sdp});
				if (this.isStale(pc, data.g)) return;
				this.answered = true;
				await this.flushPendingRemoteIce(pc, data.g);
				return;
			}
			case 'ice': {
				const pc = this.pc;
				if (data.g < this.generation) return;
				if (!pc || data.g !== this.generation || !pc.remoteDescription) {
					this.queuePendingRemoteIce(data.g, data.c);
					return;
				}
				try {
					await pc.addIceCandidate(data.c);
				} catch (error) {
					logger.debug('Dropping ICE candidate', {connectionId: this.connectionId, error});
				}
				return;
			}
			case 'need-offer':
				if (!this.isOfferer) return;
				if (data.restart) {
					if (data.g === this.generation) await this.recover();
					return;
				}
				if (data.g === this.generation && this.answered) return;
				if (
					data.g === 0 &&
					this.generation > 0 &&
					this.pc &&
					this.pc.connectionState !== 'failed' &&
					this.pc.connectionState !== 'closed'
				) {
					if (this.answered && this.pc.connectionState === 'connected') return;
					if (!this.answered && this.pc.signalingState === 'have-local-offer' && this.pc.localDescription?.sdp) {
						this.engine.handlePeerResync(this);
						this.send({t: 'offer', g: this.generation, sdp: this.pc.localDescription.sdp});
						for (const candidate of this.localIceCandidates) {
							this.send({t: 'ice', g: this.generation, c: candidate});
						}
						return;
					}
				}
				await this.startGeneration();
		}
	}

	private async startGeneration(): Promise<void> {
		const g = this.generation === 0 ? Date.now() : this.generation + 1;
		this.beginGeneration(g);
		const pc = this.createTransport(g);
		this.transceivers = VOICE_MESH_SOURCES.map((src) => {
			const transceiver = pc.addTransceiver(VOICE_MESH_TRACK_KINDS[src], {direction: 'sendrecv'});
			applyCodecPreferences(transceiver, src);
			return transceiver;
		});
		this.engine.handlePeerTransport(this);
		await this.sendOffer(pc, g, false);
	}

	private async acceptGeneration(g: number, sdp: string): Promise<void> {
		this.beginGeneration(g);
		const pc = this.createTransport(g);
		await pc.setRemoteDescription({type: 'offer', sdp});
		if (this.isStale(pc, g)) return;
		await this.flushPendingRemoteIce(pc, g);
		if (this.isStale(pc, g)) return;
		const transceivers = pc.getTransceivers();
		const matchesLayout =
			transceivers.length === VOICE_MESH_SOURCES.length &&
			VOICE_MESH_SOURCES.every((src, index) => transceivers[index].receiver.track.kind === VOICE_MESH_TRACK_KINDS[src]);
		if (!matchesLayout) {
			logger.warn('Offer does not carry the mesh transceiver layout', {connectionId: this.connectionId});
			this.fail();
			return;
		}
		VOICE_MESH_SOURCES.forEach((src, index) => {
			transceivers[index].direction = 'sendrecv';
			applyCodecPreferences(transceivers[index], src);
		});
		this.transceivers = transceivers;
		this.engine.handlePeerTransport(this);
		await this.sendAnswer(pc, g);
	}

	private async answerRestart(sdp: string): Promise<void> {
		const pc = this.pc;
		if (!pc) return;
		const g = this.generation;
		this.iceRestarted = true;
		await pc.setRemoteDescription({type: 'offer', sdp});
		if (this.isStale(pc, g)) return;
		await this.flushPendingRemoteIce(pc, g);
		if (this.isStale(pc, g)) return;
		await this.sendAnswer(pc, g);
	}

	private async applyLocalDescription(
		pc: RTCPeerConnection,
		description: RTCSessionDescriptionInit,
	): Promise<string> {
		const tunedSdp = description.sdp ? tuneOpusSdp(description.sdp) : description.sdp;
		try {
			await pc.setLocalDescription({type: description.type, sdp: tunedSdp});
			return pc.localDescription?.sdp ?? tunedSdp ?? '';
		} catch {
			await pc.setLocalDescription(description);
			return pc.localDescription?.sdp ?? description.sdp ?? '';
		}
	}

	private async sendOffer(pc: RTCPeerConnection, g: number, iceRestart: boolean): Promise<void> {
		const offer = await pc.createOffer({iceRestart});
		if (this.isStale(pc, g)) return;
		const sdp = await this.applyLocalDescription(pc, offer);
		if (this.isStale(pc, g)) return;
		this.send({t: 'offer', g, sdp});
	}

	private async sendAnswer(pc: RTCPeerConnection, g: number): Promise<void> {
		const answer = await pc.createAnswer();
		if (this.isStale(pc, g)) return;
		const sdp = await this.applyLocalDescription(pc, answer);
		if (this.isStale(pc, g)) return;
		this.send({t: 'answer', g, sdp});
	}

	private async recover(): Promise<void> {
		const pc = this.pc;
		if (!pc || this.status === 'failed') return;
		if (this.restarting) {
			this.resendRestart(pc);
			return;
		}
		this.restarting = true;
		this.iceRestarted = true;
		this.restartTimer = setTimeout(() => {
			this.restartTimer = null;
			if (pc.connectionState !== 'connected') {
				this.handleRestartFailure();
				return;
			}
			this.restarting = false;
		}, RESTART_DEADLINE_MS);
		if (this.isOfferer) {
			if (pc.signalingState === 'have-local-offer' && pc.localDescription?.sdp) {
				this.engine.handlePeerResync(this);
				this.send({t: 'offer', g: this.generation, sdp: pc.localDescription.sdp});
				for (const candidate of this.localIceCandidates) {
					this.send({t: 'ice', g: this.generation, c: candidate});
				}
				return;
			}
			if (typeof pc.restartIce === 'function') {
				try {
					pc.restartIce();
				} catch {
					// Ignore if browser rejects restartIce prior to createOffer
				}
			}
			await this.sendOffer(pc, this.generation, true);
			return;
		}
		this.send({t: 'need-offer', g: this.generation, restart: true});
	}

	private resendRestart(pc: RTCPeerConnection): void {
		if (!this.isOfferer) {
			this.send({t: 'need-offer', g: this.generation, restart: true});
			return;
		}
		const offer = pc.localDescription;
		if (pc.signalingState !== 'have-local-offer' || !offer) return;
		this.send({t: 'offer', g: this.generation, sdp: offer.sdp});
	}

	private beginGeneration(g: number): void {
		this.resetTransport();
		this.generation = g;
		this.localIceCandidates = [];
		for (const queuedGen of Array.from(this.pendingRemoteIce.keys())) {
			if (queuedGen < g) this.pendingRemoteIce.delete(queuedGen);
		}
		this.answered = false;
		this.restarting = false;
		this.setStatus('connecting');
		this.armSetupDeadline();
	}

	private queuePendingRemoteIce(g: number, candidate: RTCIceCandidateInit | null): void {
		let bucket = this.pendingRemoteIce.get(g);
		if (!bucket) {
			bucket = [];
			this.pendingRemoteIce.set(g, bucket);
		}
		if (bucket.length < MAX_PENDING_ICE_CANDIDATES) {
			bucket.push(candidate);
		}
	}

	private async flushPendingRemoteIce(pc: RTCPeerConnection, g: number): Promise<void> {
		const queued = this.pendingRemoteIce.get(g);
		if (!queued || queued.length === 0) return;
		this.pendingRemoteIce.delete(g);
		for (const candidate of queued) {
			if (this.isStale(pc, g)) return;
			try {
				await pc.addIceCandidate(candidate);
			} catch (error) {
				logger.debug('Dropping buffered ICE candidate', {connectionId: this.connectionId, error});
			}
		}
	}

	private pendingTrackUnmuteCleanups: Array<() => void> = [];

	private createTransport(g: number): RTCPeerConnection {
		const pc = new RTCPeerConnection({
			iceServers: this.engine.iceServers,
			bundlePolicy: 'max-bundle',
			rtcpMuxPolicy: 'require',
			iceCandidatePoolSize: 4,
		});
		pc.onicecandidate = (event) => {
			if (this.pc !== pc) return;
			const serialized = event.candidate ? event.candidate.toJSON() : null;
			if (this.generation === g && this.localIceCandidates.length < MAX_PENDING_ICE_CANDIDATES) {
				this.localIceCandidates.push(serialized);
			}
			this.send({t: 'ice', g, c: serialized});
		};
		pc.ontrack = (event) => {
			if (this.pc !== pc) return;
			this.engine.handlePeerTrackEvent(this);
			const track = event.track;
			const onTrackStateChange = () => {
				if (this.pc !== pc || this.closed) return;
				this.engine.handlePeerTrackEvent(this);
			};
			track.addEventListener('unmute', onTrackStateChange);
			track.addEventListener('mute', onTrackStateChange);
			this.pendingTrackUnmuteCleanups.push(() => {
				track.removeEventListener('unmute', onTrackStateChange);
				track.removeEventListener('mute', onTrackStateChange);
			});
		};
		const syncTransportState = () => {
			if (this.pc !== pc) return;
			this.handleConnectionState(pc.connectionState, pc.iceConnectionState);
		};
		pc.onconnectionstatechange = syncTransportState;
		pc.oniceconnectionstatechange = syncTransportState;
		this.pc = pc;
		return pc;
	}

	private handleConnectionState(state: RTCPeerConnectionState, iceState?: RTCIceConnectionState): void {
		if (state === 'connected') {
			this.clearTimers();
			this.restarting = false;
			this.generationRetries = 0;
			this.setupMs ??= Math.round(performance.now() - this.createdAt);
			this.setStatus('connected');
			return;
		}
		if (state === 'failed' || iceState === 'failed') {
			if (this.restarting) {
				this.handleRestartFailure();
				return;
			}
			void this.enqueue(() => this.recover());
			return;
		}
		if (state === 'disconnected' || iceState === 'disconnected') {
			this.disconnectedTimer ??= setTimeout(() => {
				this.disconnectedTimer = null;
				void this.enqueue(() => this.recover());
			}, DISCONNECTED_GRACE_MS);
		}
	}

	private handleRestartFailure(): void {
		if (this.closed || this.status === 'failed') return;
		if (this.generationRetries < 1) {
			this.generationRetries += 1;
			this.restarting = false;
			this.clearTimers();
			if (this.isOfferer) {
				void this.enqueue(() => this.startGeneration());
			} else {
				this.armSetupDeadline();
				this.send({t: 'need-offer', g: this.generation + 1});
			}
			return;
		}
		this.fail();
	}

	private fail(): void {
		if (this.closed || this.status === 'failed') return;
		this.resetTransport();
		this.setStatus('failed');
		this.engine.handlePeerTransport(this);
	}

	private setStatus(status: VoiceMeshPeerStatus): void {
		if (this.status === status) return;
		this.status = status;
		this.engine.handlePeerStatus(this);
	}

	private armSetupDeadline(): void {
		if (this.setupTimer) clearTimeout(this.setupTimer);
		this.setupTimer = setTimeout(() => {
			this.setupTimer = null;
			this.fail();
		}, SETUP_DEADLINE_MS);
	}

	private clearTimers(): void {
		for (const timer of [this.setupTimer, this.disconnectedTimer, this.restartTimer]) {
			if (timer) clearTimeout(timer);
		}
		this.setupTimer = null;
		this.disconnectedTimer = null;
		this.restartTimer = null;
	}

	private resetTransport(): void {
		this.clearTimers();
		for (const cleanup of this.pendingTrackUnmuteCleanups) {
			cleanup();
		}
		this.pendingTrackUnmuteCleanups = [];
		const pc = this.pc;
		this.pc = null;
		this.transceivers = [];
		if (!pc) return;
		pc.onicecandidate = null;
		pc.ontrack = null;
		pc.onconnectionstatechange = null;
		pc.oniceconnectionstatechange = null;
		pc.close();
	}

	private isStale(pc: RTCPeerConnection, g: number): boolean {
		return this.closed || this.pc !== pc || this.generation !== g;
	}

	private enqueue(task: () => Promise<void> | void): Promise<void> {
		this.queue = this.queue
			.then(async () => {
				if (this.closed) return;
				await task();
			})
			.catch((error: unknown) => {
				if (this.closed) return;
				logger.warn('Mesh negotiation failed', {connectionId: this.connectionId, error});
				this.fail();
			});
		return this.queue;
	}
}
