// SPDX-License-Identifier: AGPL-3.0-or-later

import * as Modal from '@app/features/app/components/dialogs/Modal';
import {
	extractYouTubeVideoInfo,
	type YouTubeVideoInfo,
} from '@app/features/channel/components/embeds/media/SyncMediaUrlUtils';
import * as ModalCommands from '@app/features/ui/commands/ModalCommands';
import {modal} from '@app/features/ui/commands/ModalCommands';
import {ArrowsOutSimpleIcon, ArrowSquareOutIcon, PlayIcon, XIcon} from '@phosphor-icons/react';
import type React from 'react';
import {useCallback, useRef, useState} from 'react';

const PLAYBACK_RATES = [0.5, 1, 1.25, 1.5, 2] as const;

export function openSyncYouTubeModal(urlOrInfo: string | YouTubeVideoInfo): boolean {
	const info = typeof urlOrInfo === 'string' ? extractYouTubeVideoInfo(urlOrInfo) : urlOrInfo;
	if (!info) return false;
	const handleClose = () => {
		ModalCommands.pop();
	};
	ModalCommands.push(
		modal(() => (
			<Modal.Root size="large" centered className="syncMediaModalRoot">
				<div className="syncMediaModalCard">
					<div className="syncMediaModalHeader">
						<div className="syncMediaModalTitle">
							<span className="syncMediaYouTubePill">YouTube</span>
							<span>SYNC Inbuilt Player</span>
						</div>
						<div className="syncMediaModalActions">
							<a
								href={info.canonicalUrl}
								target="_blank"
								rel="noopener noreferrer"
								className="syncMediaBtn"
								title="Open on YouTube"
							>
								<ArrowSquareOutIcon size={16} />
								<span>Open</span>
							</a>
							<button type="button" className="syncMediaBtn" onClick={handleClose} aria-label="Close player">
								<XIcon size={16} />
							</button>
						</div>
					</div>
					<div className="syncMediaModalBody">
						<div className="syncMediaAspect16x9">
							<iframe
								src={info.embedUrl}
								title="SYNC YouTube Player"
								allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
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

const SyncVideoModalContent: React.FC<{src: string; title?: string; onClose: () => void}> = ({
	src,
	title,
	onClose,
}) => {
	const videoRef = useRef<HTMLVideoElement | null>(null);
	const [rateIndex, setRateIndex] = useState(1);

	const cycleSpeed = useCallback(() => {
		const nextIdx = (rateIndex + 1) % PLAYBACK_RATES.length;
		setRateIndex(nextIdx);
		if (videoRef.current) {
			videoRef.current.playbackRate = PLAYBACK_RATES[nextIdx];
		}
	}, [rateIndex]);

	return (
		<div className="syncMediaModalCard">
			<div className="syncMediaModalHeader">
				<div className="syncMediaModalTitle">
					<span className="syncMediaVideoPill">Video</span>
					<span className="syncMediaTitleText">{title || 'SYNC Video Player'}</span>
				</div>
				<div className="syncMediaModalActions">
					<button type="button" className="syncMediaBtn" onClick={cycleSpeed} title="Playback speed">
						<span>{PLAYBACK_RATES[rateIndex]}x</span>
					</button>
					<a href={src} target="_blank" rel="noopener noreferrer" className="syncMediaBtn" title="Open video URL">
						<ArrowSquareOutIcon size={16} />
					</a>
					<button type="button" className="syncMediaBtn" onClick={onClose} aria-label="Close video player">
						<XIcon size={16} />
					</button>
				</div>
			</div>
			<div className="syncMediaModalBody">
				<video ref={videoRef} src={src} controls autoPlay playsInline className="syncMediaVideoElement" />
			</div>
		</div>
	);
};

export function openSyncVideoModal(src: string, title?: string): void {
	const handleClose = () => {
		ModalCommands.pop();
	};
	ModalCommands.push(
		modal(() => (
			<Modal.Root size="large" centered className="syncMediaModalRoot">
				<SyncVideoModalContent src={src} title={title} onClose={handleClose} />
			</Modal.Root>
		)),
	);
}

export const SyncInbuiltYouTubeEmbed: React.FC<{info: YouTubeVideoInfo}> = ({info}) => {
	const [playingInline, setPlayingInline] = useState(false);

	return (
		<div className="syncInlineMediaCard" data-flx="channel.embeds.sync-youtube-player">
			<div className="syncInlineMediaTopBar">
				<div className="syncMediaModalTitle">
					<span className="syncMediaYouTubePill">YouTube</span>
					<span className="syncMediaTitleText">SYNC Player</span>
				</div>
				<div className="syncMediaModalActions">
					<button
						type="button"
						className="syncMediaBtn"
						onClick={() => openSyncYouTubeModal(info)}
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
						title="Open on YouTube"
					>
						<ArrowSquareOutIcon size={14} />
					</a>
				</div>
			</div>
			<div className="syncMediaAspect16x9">
				{playingInline ? (
					<iframe
						src={info.embedUrl}
						title="SYNC YouTube Player"
						allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
						allowFullScreen
						referrerPolicy="strict-origin-when-cross-origin"
						className="syncMediaIframe"
					/>
				) : (
					<button
						type="button"
						className="syncMediaPosterBtn"
						onClick={() => setPlayingInline(true)}
						aria-label="Play YouTube video in SYNC"
					>
						<img src={info.thumbnailUrl} alt="YouTube thumbnail" className="syncMediaPosterImg" loading="lazy" />
						<span className="syncMediaPlayCircle">
							<PlayIcon size={26} weight="fill" />
						</span>
					</button>
				)}
			</div>
		</div>
	);
};

export const SyncInbuiltVideoEmbed: React.FC<{src: string}> = ({src}) => {
	const videoRef = useRef<HTMLVideoElement | null>(null);
	const [rateIndex, setRateIndex] = useState(1);

	const label = (() => {
		try {
			const u = new URL(src);
			const seg = u.pathname.split('/').filter(Boolean).pop();
			return seg || u.hostname;
		} catch {
			return 'Video';
		}
	})();

	const cycleSpeed = useCallback(() => {
		const nextIdx = (rateIndex + 1) % PLAYBACK_RATES.length;
		setRateIndex(nextIdx);
		if (videoRef.current) {
			videoRef.current.playbackRate = PLAYBACK_RATES[nextIdx];
		}
	}, [rateIndex]);

	return (
		<div className="syncInlineMediaCard" data-flx="channel.embeds.sync-video-player">
			<div className="syncInlineMediaTopBar">
				<div className="syncMediaModalTitle">
					<span className="syncMediaVideoPill">Video</span>
					<span className="syncMediaTitleText">{label}</span>
				</div>
				<div className="syncMediaModalActions">
					<button type="button" className="syncMediaBtn" onClick={cycleSpeed} title="Playback speed">
						<span>{PLAYBACK_RATES[rateIndex]}x</span>
					</button>
					<button
						type="button"
						className="syncMediaBtn"
						onClick={() => openSyncVideoModal(src, label)}
						title="Open in SYNC Theater Player"
					>
						<ArrowsOutSimpleIcon size={14} />
						<span>Theater</span>
					</button>
				</div>
			</div>
			<video ref={videoRef} src={src} controls preload="metadata" playsInline className="syncMediaInlineVideo" />
		</div>
	);
};
