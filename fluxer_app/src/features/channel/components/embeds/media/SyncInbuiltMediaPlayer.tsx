// SPDX-License-Identifier: AGPL-3.0-or-later

import * as Modal from '@app/features/app/components/dialogs/Modal';
import ActiveMediaCoordinator from '@app/features/channel/components/embeds/media/ActiveMediaCoordinator';
import styles from '@app/features/channel/components/embeds/media/SyncInbuiltMediaPlayer.module.css';
import {
	checkBrowserVideoSupport,
	detectAspectRatioPreset,
	extractYouTubeVideoInfo,
	formatVideoTime,
	getAspectRatioCssValue,
	getVideoFormatLabel,
	type SocialVideoEmbedInfo,
	type VideoAspectPreset,
	type YouTubeVideoInfo,
} from '@app/features/channel/components/embeds/media/SyncMediaUrlUtils';
import * as ModalCommands from '@app/features/ui/commands/ModalCommands';
import {modal} from '@app/features/ui/commands/ModalCommands';
import {
	ArrowClockwiseIcon,
	ArrowsInSimpleIcon,
	ArrowsOutIcon,
	ArrowsOutSimpleIcon,
	ArrowSquareOutIcon,
	ClosedCaptioningIcon,
	DownloadSimpleIcon,
	PauseIcon,
	PictureInPictureIcon,
	PlayIcon,
	SpeakerHighIcon,
	SpeakerXIcon,
	WarningCircleIcon,
	XIcon,
} from '@phosphor-icons/react';
import React, {useCallback, useEffect, useId, useMemo, useRef, useState} from 'react';

const PLAYBACK_RATES = [0.5, 1, 1.25, 1.5, 2] as const;
const STALL_TIMEOUT_MS = 12_000;
const ASPECT_PRESETS: ReadonlyArray<{id: VideoAspectPreset; label: string; title: string}> = [
	{id: 'auto', label: 'Auto', title: 'Match video natural ratio'},
	{id: '9:16', label: '9:16', title: 'Vertical portrait (9:16)'},
	{id: '16:9', label: '16:9', title: 'Horizontal widescreen (16:9)'},
	{id: '16:4', label: '16:4', title: 'Ultra-wide strip (16:4)'},
];

function safeFilenameFromSrc(src: string, fallback?: string): string {
	if (fallback && fallback.trim()) return fallback.trim();
	try {
		const u = new URL(src, 'https://placeholder.local');
		const seg = u.pathname.split('/').filter(Boolean).pop();
		if (seg) return decodeURIComponent(seg);
	} catch {
		// Fall through
	}
	return 'video';
}

function isSafeHttpUrl(url: string): boolean {
	try {
		const parsed = new URL(url, 'https://placeholder.local');
		return parsed.protocol === 'https:' || parsed.protocol === 'http:';
	} catch {
		return false;
	}
}

function getSafeVideoErrorMessage(video: HTMLVideoElement | null, formatLabel: string, contentType?: string): string {
	const code = video?.error?.code;
	const support = checkBrowserVideoSupport(formatLabel, contentType);
	if (code === 4) {
		if (support.hint) return support.hint;
		return `This browser can't natively decode this ${formatLabel} video (common with HEVC, AC3, or DTS). Convert to H.264 MP4/WebM or download to open externally.`;
	}
	if (code === 3) {
		return `Playback hit a decoding error for this ${formatLabel} file.`;
	}
	if (code === 2) {
		return 'Network interrupted while loading the video. Check your connection and click Retry.';
	}
	return `Unable to play this ${formatLabel} video inline.`;
}

function computeBufferedPercentAtTime(video: HTMLVideoElement, currentTime: number): number {
	const {buffered, duration} = video;
	if (!Number.isFinite(duration) || duration <= 0 || buffered.length === 0) return 0;
	try {
		for (let i = 0; i < buffered.length; i += 1) {
			const start = buffered.start(i);
			const end = buffered.end(i);
			if (currentTime >= start - 0.25 && currentTime <= end + 0.25) {
				return Math.max(0, Math.min(100, (end / duration) * 100));
			}
		}
		const fallbackEnd = buffered.end(buffered.length - 1);
		return Number.isFinite(fallbackEnd) ? Math.max(0, Math.min(100, (fallbackEnd / duration) * 100)) : 0;
	} catch {
		return 0;
	}
}

function releaseVideoElement(video: HTMLVideoElement | null): void {
	if (!video) return;
	try {
		video.pause();
		video.removeAttribute('src');
		video.load();
	} catch {
		// Ignore cleanup error
	}
}

interface PlayerErrorBoundaryState {
	hasError: boolean;
}

class VideoPlayerErrorBoundary extends React.Component<
	{src: string; title: string; children: React.ReactNode},
	PlayerErrorBoundaryState
> {
	override state: PlayerErrorBoundaryState = {hasError: false};

	static getDerivedStateFromError(): PlayerErrorBoundaryState {
		return {hasError: true};
	}

	override componentDidCatch(): void {
		// Error UI below handles recovery without crashing the chat tree.
	}

	override render(): React.ReactNode {
		if (this.state.hasError) {
			return (
				<div className={styles.errorBox}>
					<WarningCircleIcon size={26} weight="duotone" color="#fb7185" />
					<div className={styles.errorTitle}>Video player hit an error</div>
					<p className={styles.errorText}>Try reloading the player or open {this.props.title} in a new tab.</p>
					<div className={styles.errorActions}>
						<button type="button" className={styles.iconBtn} onClick={() => this.setState({hasError: false})}>
							<ArrowClockwiseIcon size={14} weight="bold" />
							<span>Retry</span>
						</button>
						<a href={this.props.src} target="_blank" rel="noopener noreferrer" className={styles.iconBtn}>
							<ArrowSquareOutIcon size={14} weight="bold" />
							<span>Open</span>
						</a>
					</div>
				</div>
			);
		}
		return this.props.children;
	}
}

interface AdaptiveVideoCoreProps {
	src: string;
	title?: string;
	filename?: string;
	contentType?: string;
	initialWidth?: number;
	initialHeight?: number;
	autoPlay?: boolean;
	isModal?: boolean;
	onClose?: () => void;
}

export const AdaptiveVideoCore: React.FC<AdaptiveVideoCoreProps> = ({
	src,
	title,
	filename,
	contentType,
	initialWidth = 0,
	initialHeight = 0,
	autoPlay = false,
	isModal = false,
	onClose,
}) => {
	const playerId = useId();
	const cardRef = useRef<HTMLDivElement | null>(null);
	const stageRef = useRef<HTMLDivElement | null>(null);
	const videoRef = useRef<HTMLVideoElement | null>(null);
	const stallTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

	const displayTitle = useMemo(() => safeFilenameFromSrc(src, title || filename), [src, title, filename]);
	const formatLabel = useMemo(
		() => getVideoFormatLabel(src, filename || title, contentType),
		[src, filename, title, contentType],
	);
	const formatSupport = useMemo(
		() => checkBrowserVideoSupport(formatLabel, contentType),
		[formatLabel, contentType],
	);

	const [aspectPreset, setAspectPreset] = useState<VideoAspectPreset>('auto');
	const [fitMode, setFitMode] = useState<'contain' | 'cover'>('contain');
	const [naturalSize, setNaturalSize] = useState<{width: number; height: number}>({
		width: Number.isFinite(initialWidth) && initialWidth > 0 ? initialWidth : 0,
		height: Number.isFinite(initialHeight) && initialHeight > 0 ? initialHeight : 0,
	});
	const [isPlaying, setIsPlaying] = useState(false);
	const [isBuffering, setIsBuffering] = useState(false);
	const [hasLoadedMetadata, setHasLoadedMetadata] = useState(false);
	const [hasCaptions, setHasCaptions] = useState(false);
	const [captionsEnabled, setCaptionsEnabled] = useState(false);
	const [currentTime, setCurrentTime] = useState(0);
	const [duration, setDuration] = useState(0);
	const [bufferedPct, setBufferedPct] = useState(0);
	const [volume, setVolume] = useState(1);
	const [isMuted, setIsMuted] = useState(false);
	const [rateIndex, setRateIndex] = useState(1);
	const [isFullscreen, setIsFullscreen] = useState(false);
	const [errorMessage, setErrorMessage] = useState<string | null>(null);
	const [reloadKey, setReloadKey] = useState(0);

	const clearStallTimer = useCallback(() => {
		if (stallTimerRef.current) {
			clearTimeout(stallTimerRef.current);
			stallTimerRef.current = null;
		}
	}, []);

	// Register with single-active media coordinator
	useEffect(() => {
		return ActiveMediaCoordinator.register(playerId, () => {
			const el = videoRef.current;
			if (el && !el.paused) {
				try {
					el.pause();
				} catch {
					// Ignore
				}
			}
		});
	}, [playerId]);

	// Reset playback state when source changes
	useEffect(() => {
		clearStallTimer();
		setErrorMessage(null);
		setCurrentTime(0);
		setDuration(0);
		setBufferedPct(0);
		setIsPlaying(false);
		setIsBuffering(false);
		setHasLoadedMetadata(false);
		setHasCaptions(false);
		setCaptionsEnabled(false);
		setNaturalSize({
			width: Number.isFinite(initialWidth) && initialWidth > 0 ? initialWidth : 0,
			height: Number.isFinite(initialHeight) && initialHeight > 0 ? initialHeight : 0,
		});
	}, [src, initialWidth, initialHeight, clearStallTimer]);

	// Release media buffers and stop network streams cleanly on unmount
	useEffect(() => {
		return () => {
			clearStallTimer();
			ActiveMediaCoordinator.release(playerId);
			releaseVideoElement(videoRef.current);
		};
	}, [clearStallTimer, playerId]);

	// Sync fullscreen indicator safely
	useEffect(() => {
		const handleFsChange = () => {
			try {
				const fsEl = document.fullscreenElement;
				setIsFullscreen(Boolean(fsEl && stageRef.current && (fsEl === stageRef.current || stageRef.current.contains(fsEl))));
			} catch {
				setIsFullscreen(false);
			}
		};
		document.addEventListener('fullscreenchange', handleFsChange);
		return () => document.removeEventListener('fullscreenchange', handleFsChange);
	}, []);

	const resolvedPreset = useMemo<Exclude<VideoAspectPreset, 'auto'>>(() => {
		if (aspectPreset !== 'auto') return aspectPreset;
		return detectAspectRatioPreset(naturalSize.width, naturalSize.height);
	}, [aspectPreset, naturalSize.width, naturalSize.height]);

	const stageAspectRatio = useMemo(
		() => getAspectRatioCssValue(aspectPreset, naturalSize.width, naturalSize.height),
		[aspectPreset, naturalSize.width, naturalSize.height],
	);

	const isVerticalFrame = resolvedPreset === '9:16';
	const isUltraWideFrame = resolvedPreset === '16:4';

	const togglePlay = useCallback(() => {
		const el = videoRef.current;
		if (!el || errorMessage) return;
		if (el.paused || el.ended) {
			ActiveMediaCoordinator.claim(playerId);
			void el.play().catch(() => {
				// Autoplay or codec rejection handled cleanly
			});
		} else {
			el.pause();
		}
	}, [errorMessage, playerId]);

	const seekBy = useCallback(
		(deltaSeconds: number) => {
			const el = videoRef.current;
			if (!el || !Number.isFinite(duration) || duration <= 0) return;
			const next = Math.max(0, Math.min(duration, el.currentTime + deltaSeconds));
			try {
				el.currentTime = next;
				setCurrentTime(next);
				setBufferedPct(computeBufferedPercentAtTime(el, next));
			} catch {
				// Ignore unseekable stream
			}
		},
		[duration],
	);

	const handleSeek = useCallback(
		(event: React.ChangeEvent<HTMLInputElement>) => {
			const el = videoRef.current;
			const next = Number.parseFloat(event.target.value);
			if (!el || !Number.isFinite(next) || !Number.isFinite(duration) || duration <= 0) return;
			const clamped = Math.max(0, Math.min(duration, next));
			try {
				el.currentTime = clamped;
				setCurrentTime(clamped);
				setBufferedPct(computeBufferedPercentAtTime(el, clamped));
			} catch {
				// Ignore unseekable streams
			}
		},
		[duration],
	);

	const toggleMute = useCallback(() => {
		const el = videoRef.current;
		if (!el) return;
		const nextMuted = !el.muted;
		el.muted = nextMuted;
		setIsMuted(nextMuted);
		if (!nextMuted && el.volume === 0) {
			el.volume = 0.7;
			setVolume(0.7);
		}
	}, []);

	const handleVolumeChange = useCallback((event: React.ChangeEvent<HTMLInputElement>) => {
		const el = videoRef.current;
		const next = Number.parseFloat(event.target.value);
		if (!Number.isFinite(next)) return;
		const clamped = Math.max(0, Math.min(1, next));
		setVolume(clamped);
		if (el) {
			el.volume = clamped;
			el.muted = clamped === 0;
		}
		setIsMuted(clamped === 0);
	}, []);

	const adjustVolume = useCallback((delta: number) => {
		const el = videoRef.current;
		const current = el ? (el.muted ? 0 : el.volume) : volume;
		const next = Math.max(0, Math.min(1, Number((current + delta).toFixed(2))));
		setVolume(next);
		setIsMuted(next === 0);
		if (el) {
			el.volume = next;
			el.muted = next === 0;
		}
	}, [volume]);

	const cycleSpeed = useCallback(() => {
		const nextIdx = (rateIndex + 1) % PLAYBACK_RATES.length;
		setRateIndex(nextIdx);
		if (videoRef.current) {
			try {
				videoRef.current.playbackRate = PLAYBACK_RATES[nextIdx];
			} catch {
				// Ignore unsupported rate
			}
		}
	}, [rateIndex]);

	const toggleCaptions = useCallback(() => {
		const el = videoRef.current;
		if (!el || el.textTracks.length === 0) return;
		const next = !captionsEnabled;
		for (let i = 0; i < el.textTracks.length; i += 1) {
			el.textTracks[i]!.mode = next ? 'showing' : 'hidden';
		}
		setCaptionsEnabled(next);
	}, [captionsEnabled]);

	const togglePip = useCallback(async () => {
		const el = videoRef.current;
		if (!el || typeof document === 'undefined') return;
		try {
			if (document.pictureInPictureElement) {
				await document.exitPictureInPicture();
			} else if (typeof el.requestPictureInPicture === 'function') {
				await el.requestPictureInPicture();
			}
		} catch {
			// PiP unsupported or blocked
		}
	}, []);

	const toggleFullscreen = useCallback(async () => {
		const stage = stageRef.current;
		const el = videoRef.current;
		if (!stage) return;
		try {
			if (document.fullscreenElement) {
				await document.exitFullscreen();
			} else if (typeof stage.requestFullscreen === 'function') {
				await stage.requestFullscreen();
			} else if (el && typeof (el as HTMLVideoElement & {webkitEnterFullscreen?: () => void}).webkitEnterFullscreen === 'function') {
				(el as HTMLVideoElement & {webkitEnterFullscreen?: () => void}).webkitEnterFullscreen?.();
			}
		} catch {
			// Fullscreen unavailable or blocked
		}
	}, []);

	const handleKeyDown = useCallback(
		(event: React.KeyboardEvent<HTMLDivElement>) => {
			const tag = (event.target as HTMLElement | null)?.tagName;
			if (tag === 'INPUT' || tag === 'TEXTAREA') return;
			const key = event.key.toLowerCase();
			if (key === ' ' || key === 'k') {
				event.preventDefault();
				togglePlay();
			} else if (key === 'arrowleft') {
				event.preventDefault();
				seekBy(-5);
			} else if (key === 'arrowright') {
				event.preventDefault();
				seekBy(5);
			} else if (key === 'j') {
				event.preventDefault();
				seekBy(-10);
			} else if (key === 'l') {
				event.preventDefault();
				seekBy(10);
			} else if (key === 'arrowup') {
				event.preventDefault();
				adjustVolume(0.1);
			} else if (key === 'arrowdown') {
				event.preventDefault();
				adjustVolume(-0.1);
			} else if (key === 'm') {
				event.preventDefault();
				toggleMute();
			} else if (key === 'f') {
				event.preventDefault();
				void toggleFullscreen();
			} else if (key === 'home' && videoRef.current) {
				event.preventDefault();
				videoRef.current.currentTime = 0;
				setCurrentTime(0);
			} else if (key === 'end' && videoRef.current && duration > 0) {
				event.preventDefault();
				videoRef.current.currentTime = duration;
				setCurrentTime(duration);
			} else if (/^[0-9]$/.test(key) && videoRef.current && duration > 0) {
				event.preventDefault();
				const pct = Number.parseInt(key, 10) / 10;
				videoRef.current.currentTime = duration * pct;
				setCurrentTime(duration * pct);
			}
		},
		[adjustVolume, duration, seekBy, toggleFullscreen, toggleMute, togglePlay],
	);

	const handleLoadedMetadata = useCallback(() => {
		const el = videoRef.current;
		if (!el) return;
		clearStallTimer();
		setHasLoadedMetadata(true);
		setErrorMessage(null);
		if (Number.isFinite(el.duration) && el.duration > 0) {
			setDuration(el.duration);
		}
		if (Number.isFinite(el.videoWidth) && el.videoWidth > 0 && Number.isFinite(el.videoHeight) && el.videoHeight > 0) {
			setNaturalSize({width: el.videoWidth, height: el.videoHeight});
		}
		setHasCaptions(el.textTracks.length > 0);
		el.volume = volume;
		el.muted = isMuted;
		el.playbackRate = PLAYBACK_RATES[rateIndex];
	}, [clearStallTimer, volume, isMuted, rateIndex]);

	const handleProgress = useCallback(() => {
		const el = videoRef.current;
		if (!el) return;
		setBufferedPct(computeBufferedPercentAtTime(el, el.currentTime));
	}, []);

	const armStallWatchdog = useCallback(() => {
		clearStallTimer();
		setIsBuffering(true);
		stallTimerRef.current = setTimeout(() => {
			if (videoRef.current && !videoRef.current.paused && videoRef.current.readyState < 3) {
				setErrorMessage('Stream stalled due to a slow or interrupted network connection. Click Retry to recover.');
				setIsBuffering(false);
				setIsPlaying(false);
			}
		}, STALL_TIMEOUT_MS);
	}, [clearStallTimer]);

	const handleRetry = useCallback(() => {
		clearStallTimer();
		setErrorMessage(null);
		setIsBuffering(true);
		setReloadKey((k) => k + 1);
	}, [clearStallTimer]);

	const canPip =
		typeof document !== 'undefined' && Boolean((document as Document & {pictureInPictureEnabled?: boolean}).pictureInPictureEnabled);

	const progressPct = duration > 0 ? Math.max(0, Math.min(100, (currentTime / duration) * 100)) : 0;

	const cardClassName = isModal
		? 'syncMediaModalCard'
		: `syncInlineMediaCard ${styles.inlineCard} ${isVerticalFrame ? styles.inlineCardVertical : ''} ${isUltraWideFrame ? styles.inlineCardWide : ''}`;

	const stageClassName = [
		styles.stage,
		isModal
			? isVerticalFrame
				? styles.stageModalVertical
				: styles.stageModal
			: isVerticalFrame
				? styles.stageInlineVertical
				: isUltraWideFrame
					? styles.stageInlineUltraWide
					: styles.stageInline,
	].join(' ');

	return (
		<div
			ref={cardRef}
			className={cardClassName}
			tabIndex={0}
			onKeyDown={handleKeyDown}
			data-flx={isModal ? 'channel.embeds.sync-video-modal' : 'channel.embeds.sync-video-player'}
		>
			<div className={isModal ? 'syncMediaModalHeader' : 'syncInlineMediaTopBar'}>
				<div className="syncMediaModalTitle">
					<span className="syncMediaVideoPill">{formatLabel}</span>
					<span className="syncMediaTitleText" title={displayTitle}>
						{displayTitle}
					</span>
				</div>
				<div className="syncMediaModalActions">
					{!isModal ? (
						<button
							type="button"
							className="syncMediaBtn"
							onClick={() => {
								ActiveMediaCoordinator.pauseAll();
								openSyncVideoModal(src, displayTitle, filename, contentType, naturalSize.width, naturalSize.height);
							}}
							title="Open in SYNC Theater Player"
						>
							<ArrowsOutSimpleIcon size={14} />
							<span>Theater</span>
						</button>
					) : null}
					{isSafeHttpUrl(src) ? (
						<a href={src} target="_blank" rel="noopener noreferrer" className="syncMediaBtn" title="Open video in new tab">
							<ArrowSquareOutIcon size={14} />
						</a>
					) : null}
					{isModal && onClose ? (
						<button type="button" className="syncMediaBtn" onClick={onClose} aria-label="Close video player">
							<XIcon size={16} />
						</button>
					) : null}
				</div>
			</div>

			{!formatSupport.likelySupported && !errorMessage ? (
				<div className={styles.errorText} style={{padding: '0.35rem 0.75rem', fontSize: '0.72rem', color: '#ffe07d'}}>
					{formatSupport.hint}
				</div>
			) : null}

			<div className={styles.ratioBar} role="group" aria-label="Video aspect ratio">
				{ASPECT_PRESETS.map((preset) => (
					<button
						key={preset.id}
						type="button"
						className={`${styles.ratioPill} ${aspectPreset === preset.id ? styles.ratioPillActive : ''}`}
						aria-pressed={aspectPreset === preset.id}
						title={preset.title}
						onClick={() => setAspectPreset(preset.id)}
					>
						{preset.label}
					</button>
				))}
				<button
					type="button"
					className={`${styles.ratioPill} ${fitMode === 'cover' ? styles.ratioPillActive : ''}`}
					aria-pressed={fitMode === 'cover'}
					title="Toggle contain (full frame) vs cover (fill frame)"
					onClick={() => setFitMode((mode) => (mode === 'contain' ? 'cover' : 'contain'))}
				>
					{fitMode === 'contain' ? 'Fit' : 'Fill'}
				</button>
				<span className={styles.ratioSpacer} />
				<span className={styles.metaTag}>
					{naturalSize.width > 0 && naturalSize.height > 0 ? `${naturalSize.width}x${naturalSize.height}` : resolvedPreset}
				</span>
			</div>

			<div ref={stageRef} className={stageClassName} style={{aspectRatio: stageAspectRatio}}>
				{errorMessage ? (
					<div className={styles.errorBox}>
						<WarningCircleIcon size={28} weight="duotone" color="#fb7185" />
						<div className={styles.errorTitle}>Cannot play {formatLabel} inline</div>
						<p className={styles.errorText}>{errorMessage}</p>
						<div className={styles.errorActions}>
							<button type="button" className={styles.iconBtn} onClick={handleRetry}>
								<ArrowClockwiseIcon size={14} weight="bold" />
								<span>Retry</span>
							</button>
							<a href={src} download={displayTitle} className={styles.iconBtn}>
								<DownloadSimpleIcon size={14} weight="bold" />
								<span>Download</span>
							</a>
							<a href={src} target="_blank" rel="noopener noreferrer" className={styles.iconBtn}>
								<ArrowSquareOutIcon size={14} weight="bold" />
								<span>Open</span>
							</a>
						</div>
					</div>
				) : (
					<>
						<video
							key={`${src}-${reloadKey}`}
							ref={videoRef}
							src={src}
							autoPlay={autoPlay}
							preload="metadata"
							playsInline
							className={`${styles.video} ${fitMode === 'cover' ? styles.videoCover : styles.videoContain}`}
							onClick={togglePlay}
							onDoubleClick={() => void toggleFullscreen()}
							onLoadedMetadata={handleLoadedMetadata}
							onDurationChange={() => {
								const d = videoRef.current?.duration;
								if (typeof d === 'number' && Number.isFinite(d) && d > 0) setDuration(d);
							}}
							onTimeUpdate={() => {
								const el = videoRef.current;
								if (!el) return;
								if (Number.isFinite(el.currentTime) && el.currentTime >= 0) {
									setCurrentTime(el.currentTime);
									setBufferedPct(computeBufferedPercentAtTime(el, el.currentTime));
								}
							}}
							onProgress={handleProgress}
							onPlay={() => {
								ActiveMediaCoordinator.claim(playerId);
								setIsPlaying(true);
								setIsBuffering(false);
								clearStallTimer();
							}}
							onPause={() => {
								setIsPlaying(false);
								clearStallTimer();
								ActiveMediaCoordinator.release(playerId);
							}}
							onEnded={() => {
								setIsPlaying(false);
								clearStallTimer();
								ActiveMediaCoordinator.release(playerId);
							}}
							onWaiting={armStallWatchdog}
							onStalled={armStallWatchdog}
							onCanPlay={() => {
								setIsBuffering(false);
								clearStallTimer();
							}}
							onError={() => {
								clearStallTimer();
								setIsBuffering(false);
								setIsPlaying(false);
								ActiveMediaCoordinator.release(playerId);
								setErrorMessage(getSafeVideoErrorMessage(videoRef.current, formatLabel, contentType));
							}}
						/>
						{!isPlaying && !isBuffering ? (
							<button
								type="button"
								className={styles.centerPlayBtn}
								onClick={togglePlay}
								aria-label={`Play ${displayTitle}`}
							>
								<PlayIcon size={26} weight="fill" />
							</button>
						) : null}
						{isBuffering && hasLoadedMetadata ? <div className={styles.loadingChip}>Buffering...</div> : null}
					</>
				)}
			</div>

			{!errorMessage ? (
				<div className={styles.controls}>
					<div className={styles.seekTrack}>
						<div className={styles.seekBg}>
							<div className={styles.seekBuffer} style={{width: `${bufferedPct}%`}} />
							<div className={styles.seekFill} style={{width: `${progressPct}%`}} />
						</div>
						<input
							type="range"
							min={0}
							max={duration > 0 ? duration : 0}
							step={0.1}
							value={Math.min(currentTime, duration > 0 ? duration : 0)}
							onChange={handleSeek}
							aria-label="Seek video"
							className={styles.seekInput}
						/>
					</div>

					<div className={styles.controlsRow}>
						<div className={styles.controlsGroup}>
							<button
								type="button"
								className={styles.iconBtn}
								onClick={togglePlay}
								aria-label={isPlaying ? 'Pause' : 'Play'}
								title={isPlaying ? 'Pause (Space/K)' : 'Play (Space/K)'}
							>
								{isPlaying ? <PauseIcon size={14} weight="fill" /> : <PlayIcon size={14} weight="fill" />}
							</button>
							<button
								type="button"
								className={styles.iconBtn}
								onClick={toggleMute}
								aria-label={isMuted ? 'Unmute' : 'Mute'}
								title={isMuted ? 'Unmute (M)' : 'Mute (M)'}
							>
								{isMuted || volume === 0 ? <SpeakerXIcon size={14} weight="fill" /> : <SpeakerHighIcon size={14} weight="fill" />}
							</button>
							<input
								type="range"
								min={0}
								max={1}
								step={0.05}
								value={isMuted ? 0 : volume}
								onChange={handleVolumeChange}
								aria-label="Volume"
								className={styles.volumeSlider}
							/>
							<span className={styles.timeText}>
								{formatVideoTime(currentTime)} / {formatVideoTime(duration)}
							</span>
						</div>

						<div className={styles.controlsGroup}>
							<button type="button" className={styles.iconBtn} onClick={cycleSpeed} title="Playback speed">
								{PLAYBACK_RATES[rateIndex]}x
							</button>
							{hasCaptions ? (
								<button
									type="button"
									className={styles.iconBtn}
									onClick={toggleCaptions}
									aria-label="Toggle captions"
									aria-pressed={captionsEnabled}
									title="Captions"
								>
									<ClosedCaptioningIcon size={14} weight={captionsEnabled ? 'fill' : 'bold'} />
								</button>
							) : null}
							{canPip ? (
								<button
									type="button"
									className={styles.iconBtn}
									onClick={() => void togglePip()}
									aria-label="Picture in Picture"
									title="Picture in Picture"
								>
									<PictureInPictureIcon size={14} weight="bold" />
								</button>
							) : null}
							<a href={src} download={displayTitle} className={styles.iconBtn} aria-label="Download video" title="Download video">
								<DownloadSimpleIcon size={14} weight="bold" />
							</a>
							<button
								type="button"
								className={styles.iconBtn}
								onClick={() => void toggleFullscreen()}
								aria-label={isFullscreen ? 'Exit fullscreen' : 'Fullscreen'}
								title={isFullscreen ? 'Exit fullscreen (F)' : 'Fullscreen (F)'}
							>
								{isFullscreen ? <ArrowsInSimpleIcon size={14} weight="bold" /> : <ArrowsOutIcon size={14} weight="bold" />}
							</button>
						</div>
					</div>
				</div>
			) : null}
		</div>
	);
};

export function openSyncSocialVideoModal(info: SocialVideoEmbedInfo): boolean {
	if (!isSafeHttpUrl(info.embedUrl) || !isSafeHttpUrl(info.canonicalUrl)) return false;
	ActiveMediaCoordinator.pauseAll();
	const handleClose = () => {
		ModalCommands.pop();
	};
	ModalCommands.push(
		modal(() => (
			<Modal.Root size="large" centered className="syncMediaModalRoot">
				<div className="syncMediaModalCard">
					<div className="syncMediaModalHeader">
						<div className="syncMediaModalTitle">
							<span className="syncMediaYouTubePill" style={{background: info.accentColor, color: info.accentColor === '#ffffff' ? '#000' : '#fff'}}>
								{info.platformLabel}
							</span>
							<span>SYNC Official Embed</span>
						</div>
						<div className="syncMediaModalActions">
							<a
								href={info.canonicalUrl}
								target="_blank"
								rel="noopener noreferrer"
								className="syncMediaBtn"
								title={`Open on ${info.platformLabel}`}
							>
								<ArrowSquareOutIcon size={16} />
								<span>Open Original</span>
							</a>
							<button type="button" className="syncMediaBtn" onClick={handleClose} aria-label="Close player">
								<XIcon size={16} />
							</button>
						</div>
					</div>
					<div className="syncMediaModalBody">
						<div className="syncMediaAspect16x9" style={{aspectRatio: info.aspectRatio}}>
							<iframe
								src={info.embedUrl}
								title={`${info.platformLabel} Player`}
								allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
								sandbox="allow-scripts allow-same-origin allow-presentation allow-popups allow-popups-to-escape-sandbox"
								allowFullScreen
								referrerPolicy="strict-origin-when-cross-origin"
								className="syncMediaIframe"
							/>
						</div>
					</div>
				</div>
			</Modal.Root>
		)),
	);
	return true;
}

export function openSyncYouTubeModal(urlOrInfo: string | YouTubeVideoInfo): boolean {
	const info = typeof urlOrInfo === 'string' ? extractYouTubeVideoInfo(urlOrInfo) : urlOrInfo;
	if (!info) return false;
	return openSyncSocialVideoModal({
		platform: 'youtube',
		platformLabel: 'YouTube',
		accentColor: '#ff0033',
		id: info.videoId,
		canonicalUrl: info.canonicalUrl,
		embedUrl: info.embedUrl,
		thumbnailUrl: info.thumbnailUrl,
		aspectRatio: '16 / 9',
	});
}

export function openSyncVideoModal(
	src: string,
	title?: string,
	filename?: string,
	contentType?: string,
	initialWidth?: number,
	initialHeight?: number,
): void {
	if (!src || !isSafeHttpUrl(src)) return;
	ActiveMediaCoordinator.pauseAll();
	const handleClose = () => {
		ModalCommands.pop();
	};
	ModalCommands.push(
		modal(() => (
			<Modal.Root size="large" centered className="syncMediaModalRoot">
				<VideoPlayerErrorBoundary src={src} title={safeFilenameFromSrc(src, title || filename)}>
					<AdaptiveVideoCore
						src={src}
						title={title}
						filename={filename}
						contentType={contentType}
						initialWidth={initialWidth}
						initialHeight={initialHeight}
						autoPlay={true}
						isModal={true}
						onClose={handleClose}
					/>
				</VideoPlayerErrorBoundary>
			</Modal.Root>
		)),
	);
}

export const SyncSocialVideoEmbed: React.FC<{info: SocialVideoEmbedInfo}> = ({info}) => {
	const embedId = useId();
	const [playingInline, setPlayingInline] = useState(false);

	useEffect(() => {
		return ActiveMediaCoordinator.register(embedId, () => {
			setPlayingInline(false);
		});
	}, [embedId]);

	const handlePlayInline = () => {
		ActiveMediaCoordinator.claim(embedId);
		setPlayingInline(true);
	};

	if (!isSafeHttpUrl(info.embedUrl) || !isSafeHttpUrl(info.canonicalUrl)) return null;

	return (
		<div className="syncInlineMediaCard" data-flx={`channel.embeds.sync-${info.platform}-player`}>
			<div className="syncInlineMediaTopBar">
				<div className="syncMediaModalTitle">
					<span
						className="syncMediaYouTubePill"
						style={{background: info.accentColor, color: info.accentColor === '#ffffff' ? '#000' : '#fff'}}
					>
						{info.platformLabel}
					</span>
					<span className="syncMediaTitleText">Official Embed</span>
				</div>
				<div className="syncMediaModalActions">
					<button
						type="button"
						className="syncMediaBtn"
						onClick={() => openSyncSocialVideoModal(info)}
						title="Open in SYNC Theater Player"
					>
						<ArrowsOutSimpleIcon size={14} />
						<span>Theater</span>
					</button>
					<a
						href={info.canonicalUrl}
						target="_blank"
						rel="noopener noreferrer"
						className="syncMediaBtn"
						title={`Open original on ${info.platformLabel}`}
					>
						<ArrowSquareOutIcon size={14} />
					</a>
				</div>
			</div>
			<div className="syncMediaAspect16x9" style={{aspectRatio: info.aspectRatio, maxWidth: info.isVertical ? '340px' : undefined}}>
				{playingInline ? (
					<iframe
						src={info.embedUrl}
						title={`${info.platformLabel} Player`}
						loading="lazy"
						allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
						sandbox="allow-scripts allow-same-origin allow-presentation allow-popups allow-popups-to-escape-sandbox"
						allowFullScreen
						referrerPolicy="strict-origin-when-cross-origin"
						className="syncMediaIframe"
					/>
				) : (
					<button
						type="button"
						className="syncMediaPosterBtn"
						onClick={handlePlayInline}
						aria-label={`Load ${info.platformLabel} embed`}
					>
						{info.thumbnailUrl ? (
							<img
								src={info.thumbnailUrl}
								alt={`${info.platformLabel} preview`}
								className="syncMediaPosterImg"
								loading="lazy"
							/>
						) : (
							<div
								style={{
									position: 'absolute',
									inset: 0,
									display: 'flex',
									flexDirection: 'column',
									alignItems: 'center',
									justifyContent: 'center',
									gap: '0.5rem',
									background: 'linear-gradient(135deg, #0b0b0e 0%, #19191f 100%)',
									color: 'rgba(255,255,255,0.82)',
									padding: '1rem',
									textAlign: 'center',
									fontSize: '0.78rem',
								}}
							>
								<strong style={{color: info.accentColor}}>{info.platformLabel}</strong>
								<span>Click to load official embed</span>
							</div>
						)}
						<span className="syncMediaPlayCircle">
							<PlayIcon size={26} weight="fill" />
						</span>
					</button>
				)}
			</div>
			{info.note ? (
				<div style={{padding: '0.35rem 0.65rem', fontSize: '0.68rem', color: 'rgba(255,255,255,0.58)'}}>
					{info.note}{' '}
					<a href={info.canonicalUrl} target="_blank" rel="noopener noreferrer" style={{color: '#ffe600'}}>
						Open original
					</a>
				</div>
			) : null}
		</div>
	);
};

export const SyncInbuiltYouTubeEmbed: React.FC<{info: YouTubeVideoInfo}> = ({info}) => (
	<SyncSocialVideoEmbed
		info={{
			platform: 'youtube',
			platformLabel: 'YouTube',
			accentColor: '#ff0033',
			id: info.videoId,
			canonicalUrl: info.canonicalUrl,
			embedUrl: info.embedUrl,
			thumbnailUrl: info.thumbnailUrl,
			aspectRatio: '16 / 9',
		}}
	/>
);

export interface SyncInbuiltVideoEmbedProps {
	src: string;
	title?: string;
	filename?: string;
	contentType?: string;
	initialWidth?: number;
	initialHeight?: number;
}

export const SyncInbuiltVideoEmbed: React.FC<SyncInbuiltVideoEmbedProps> = ({
	src,
	title,
	filename,
	contentType,
	initialWidth,
	initialHeight,
}) => {
	if (!src || !isSafeHttpUrl(src)) return null;
	return (
		<VideoPlayerErrorBoundary src={src} title={safeFilenameFromSrc(src, title || filename)}>
			<AdaptiveVideoCore
				src={src}
				title={title}
				filename={filename}
				contentType={contentType}
				initialWidth={initialWidth}
				initialHeight={initialHeight}
				autoPlay={false}
				isModal={false}
			/>
		</VideoPlayerErrorBoundary>
	);
};
