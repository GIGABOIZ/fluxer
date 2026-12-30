// SPDX-License-Identifier: AGPL-3.0-or-later

import * as Modal from '@app/features/app/components/dialogs/Modal';
import {AdaptiveVideoCore} from '@app/features/channel/components/embeds/media/SyncInbuiltMediaPlayer';
import * as ModalCommands from '@app/features/ui/commands/ModalCommands';
import {modal} from '@app/features/ui/commands/ModalCommands';
import {FilmStripIcon, FolderOpenIcon, LockIcon, WarningCircleIcon, XIcon} from '@phosphor-icons/react';
import type React from 'react';
import {useCallback, useEffect, useRef, useState} from 'react';

const ACCEPTED_VIDEO_TYPES = 'video/*,.mp4,.webm,.ogv,.ogg,.mov,.m4v,.mkv';

function inferVideoContentType(file: File): string {
	if (file.type && file.type.startsWith('video/')) return file.type;
	const lower = file.name.toLowerCase();
	if (lower.endsWith('.mp4') || lower.endsWith('.m4v')) return 'video/mp4';
	if (lower.endsWith('.webm')) return 'video/webm';
	if (lower.endsWith('.ogv') || lower.endsWith('.ogg')) return 'video/ogg';
	if (lower.endsWith('.mov')) return 'video/quicktime';
	if (lower.endsWith('.mkv')) return 'video/x-matroska';
	return 'video/mp4';
}

interface OfflineVideoPlayerModalProps {
	onClose?: () => void;
}

export const OfflineVideoPlayerModal: React.FC<OfflineVideoPlayerModalProps> = ({onClose}) => {
	const inputRef = useRef<HTMLInputElement | null>(null);
	const [selectedFile, setSelectedFile] = useState<{
		name: string;
		size: number;
		contentType: string;
		objectUrl: string;
	} | null>(null);
	const [fileError, setFileError] = useState<string | null>(null);

	useEffect(() => {
		return () => {
			if (selectedFile?.objectUrl) {
				URL.revokeObjectURL(selectedFile.objectUrl);
			}
		};
	}, [selectedFile]);

	const handleSelectFile = useCallback((event: React.ChangeEvent<HTMLInputElement>) => {
		const file = event.target.files?.[0];
		event.target.value = '';
		if (!file) return;
		const contentType = inferVideoContentType(file);
		if (!contentType.startsWith('video/')) {
			setFileError('Please choose a supported video file (MP4, WebM, OGG/OGV, MOV, M4V, or MKV).');
			return;
		}
		setFileError(null);
		const nextUrl = URL.createObjectURL(file);
		setSelectedFile({
			name: file.name,
			size: file.size,
			contentType,
			objectUrl: nextUrl,
		});
	}, []);

	const formatMb = (bytes: number): string => `${(bytes / (1024 * 1024)).toFixed(1)} MB`;

	return (
		<Modal.Root size="large" data-flx="offline.local-video-player.modal">
			<Modal.Header title="Local Video Player (Offline)" />
			<Modal.Content>
				<div style={{display: 'flex', flexDirection: 'column', gap: '0.9rem'}}>
					<input
						ref={inputRef}
						type="file"
						accept={ACCEPTED_VIDEO_TYPES}
						onChange={handleSelectFile}
						style={{display: 'none'}}
					/>

					<div
						style={{
							display: 'flex',
							alignItems: 'center',
							justifyContent: 'space-between',
							gap: '0.75rem',
							flexWrap: 'wrap',
							padding: '0.75rem 0.9rem',
							borderRadius: '0.75rem',
							border: '1px solid var(--border-color)',
							background: 'var(--background-secondary)',
						}}
					>
						<div style={{display: 'flex', alignItems: 'center', gap: '0.55rem', minWidth: 0, flex: 1}}>
							<LockIcon size={16} weight="bold" style={{color: 'var(--brand-primary)', flexShrink: 0}} />
							<span style={{fontSize: '0.78rem', color: 'var(--text-primary-muted)', lineHeight: 1.35}}>
								Plays directly from your device without internet. Nothing is uploaded or sent to SYNC servers. Choose any
								downloaded video using your device&apos;s file picker.
							</span>
						</div>
						<div style={{display: 'flex', gap: '0.45rem', flexShrink: 0}}>
							<button
								type="button"
								onClick={() => inputRef.current?.click()}
								style={{
									display: 'inline-flex',
									alignItems: 'center',
									gap: '0.4rem',
									padding: '0.48rem 0.85rem',
									borderRadius: '0.55rem',
									border: '1px solid var(--brand-primary)',
									background: 'var(--brand-primary)',
									color: 'var(--brand-primary-fill)',
									fontSize: '0.8rem',
									fontWeight: 700,
									cursor: 'pointer',
								}}
							>
								<FolderOpenIcon size={15} weight="bold" />
								{selectedFile ? 'Choose Another Video' : 'Select Video File'}
							</button>
							{selectedFile && (
								<button
									type="button"
									onClick={() => setSelectedFile(null)}
									aria-label="Clear selected video"
									style={{
										display: 'inline-flex',
										alignItems: 'center',
										justifyContent: 'center',
										padding: '0.48rem 0.65rem',
										borderRadius: '0.55rem',
										border: '1px solid var(--border-color)',
										background: 'var(--background-tertiary)',
										color: 'var(--text-primary)',
										cursor: 'pointer',
									}}
								>
									<XIcon size={15} weight="bold" />
								</button>
							)}
						</div>
					</div>

					{fileError && (
						<div
							role="alert"
							style={{
								display: 'flex',
								alignItems: 'center',
								gap: '0.5rem',
								padding: '0.65rem 0.85rem',
								borderRadius: '0.6rem',
								border: '1px solid rgba(239, 68, 68, 0.4)',
								background: 'rgba(239, 68, 68, 0.12)',
								color: 'var(--text-primary)',
								fontSize: '0.82rem',
							}}
						>
							<WarningCircleIcon size={16} weight="bold" style={{color: '#f87171', flexShrink: 0}} />
							<span>{fileError}</span>
						</div>
					)}

					{selectedFile ? (
						<div style={{display: 'flex', flexDirection: 'column', gap: '0.45rem'}}>
							<div style={{fontSize: '0.78rem', color: 'var(--text-primary-muted)'}}>
								Playing locally: <strong>{selectedFile.name}</strong> ({formatMb(selectedFile.size)})
							</div>
							<AdaptiveVideoCore
								key={selectedFile.objectUrl}
								src={selectedFile.objectUrl}
								title={selectedFile.name}
								filename={selectedFile.name}
								contentType={selectedFile.contentType}
								autoPlay={false}
								isModal={true}
								onClose={onClose}
							/>
						</div>
					) : (
						<button
							type="button"
							onClick={() => inputRef.current?.click()}
							style={{
								display: 'flex',
								flexDirection: 'column',
								alignItems: 'center',
								justifyContent: 'center',
								gap: '0.65rem',
								minHeight: '14rem',
								padding: '2rem 1.25rem',
								borderRadius: '0.9rem',
								border: '2px dashed var(--border-color)',
								background: 'var(--background-secondary)',
								color: 'var(--text-primary)',
								cursor: 'pointer',
								textAlign: 'center',
							}}
						>
							<FilmStripIcon size={36} weight="duotone" style={{color: 'var(--brand-primary)'}} />
							<strong style={{fontSize: '0.95rem'}}>Pick a video from your device</strong>
							<span style={{fontSize: '0.78rem', color: 'var(--text-primary-muted)', maxWidth: '28rem'}}>
								Supports MP4, WebM, OGG/OGV, M4V, and browser-decodable MOV files. Browsers require you to select files
								explicitly rather than auto-scanning your Downloads folder.
							</span>
						</button>
					)}
				</div>
			</Modal.Content>
		</Modal.Root>
	);
};

export function openOfflineVideoPlayerModal(): void {
	ModalCommands.push(modal(({onClose}) => <OfflineVideoPlayerModal onClose={onClose} />, 'offline-local-video-player'));
}
