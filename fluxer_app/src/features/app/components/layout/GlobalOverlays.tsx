// SPDX-License-Identifier: AGPL-3.0-or-later

import {Modals} from '@app/features/app/components/dialogs/Modals';
import styles from '@app/features/app/components/layout/GlobalOverlays.module.css';
import {SyncAccountBindingBanner} from '@app/features/app/components/layout/SyncAccountBindingBanner';
import {useSyncMobileEnhancements} from '@app/features/app/hooks/useSyncMobileEnhancements';
import {SyncFloatingCallPill} from '@app/features/voice/components/SyncFloatingCallPill';
import {MEDIA_VIEWER_PORTAL_ROOT_ID} from '@app/features/messaging/components/modals/MediaViewerPortal';
import {createNamedLoadableComponent} from '@app/features/platform/components/loadable/LoadableComponent';
import {useAppStorageDegradedNotice} from '@app/features/platform/hooks/useAppStorageDegradedNotice';
import QuickSwitcher from '@app/features/search/state/QuickSwitcher';
import {ContextMenu} from '@app/features/ui/action_menu/ContextMenu';
import {Popouts} from '@app/features/ui/popover/PopoverPopouts';
import LayerManager from '@app/features/ui/state/LayerManager';
import MobileLayout from '@app/features/ui/state/MobileLayout';
import PiP from '@app/features/ui/state/PiP';
import {Toasts} from '@app/features/ui/toast/Toasts';
import Users from '@app/features/user/state/Users';
import PopoutWindowManager from '@app/features/voice/state/PopoutWindowManager';
import {observer} from 'mobx-react-lite';
import type React from 'react';
import {useEffect, useState} from 'react';

function hasUserContextTarget(target: HTMLElement): boolean {
	let current: HTMLElement | null = target;
	while (current) {
		const userId = current.dataset.userId || current.getAttribute('data-user-id');
		if (userId) return Users.getUser(userId) !== undefined;
		current = current.parentElement;
	}
	return false;
}

function isEditableContextTarget(target: HTMLElement): boolean {
	let current: HTMLElement | null = target;
	while (current != null) {
		const contentEditable = current.getAttribute('contenteditable')?.toLowerCase();
		if (contentEditable === '' || contentEditable === 'true' || contentEditable === 'plaintext-only' || current.isContentEditable) {
			return true;
		}
		current = current.parentElement;
	}
	return false;
}

function handleDocumentContextMenu(event: MouseEvent): void {
	const target = event.target as HTMLElement | null;
	if (!target) return;
	if (hasUserContextTarget(target)) {
		event.preventDefault();
		event.stopPropagation();
		void import('@app/lib/overlay/OverlayContextMenu').then(({handleContextMenu}) => {
			handleContextMenu(event);
		});
		return;
	}
	if (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || isEditableContextTarget(target)) return;
	if (window.getSelection()?.toString()) return;
	let node: HTMLElement | null = target;
	while (node) {
		if (node instanceof HTMLAnchorElement || node instanceof HTMLImageElement) return;
		node = node.parentElement;
	}
	event.preventDefault();
}

const QuickSwitcherBottomSheet = createNamedLoadableComponent<Record<string, unknown>>({
	displayName: 'QuickSwitcherBottomSheet',
	load: async () =>
		(await import('@app/features/search/components/bottomsheets/QuickSwitcherBottomSheet')).QuickSwitcherBottomSheet,
});
const LoadablePiPOverlay = createNamedLoadableComponent<Record<string, never>>({
	displayName: 'PiPOverlay',
	load: async () => (await import('@app/features/voice/components/PiPOverlay')).PiPOverlay,
});
const LoadableVoicePopoutHost = createNamedLoadableComponent<Record<string, never>>({
	displayName: 'VoicePopoutHost',
	load: async () => (await import('@app/features/voice/components/popout/VoicePopoutHost')).VoicePopoutHost,
});
const GlobalOverlays: React.FC = observer(() => {
	const isMobile = MobileLayout.isMobileLayout();
	const quickSwitcherOpen = QuickSwitcher.isOpen;
	const pipActive = PiP.getIsOpen() && PiP.getContent() !== null;
	const voicePopoutsActive = Object.keys(PopoutWindowManager.popouts).length > 0;
	const [quickSwitcherBottomSheetLoaded, setQuickSwitcherBottomSheetLoaded] = useState(false);
	const [pipEverOpened, setPipEverOpened] = useState(pipActive);
	const [voicePopoutEverOpened, setVoicePopoutEverOpened] = useState(voicePopoutsActive);
	useAppStorageDegradedNotice();
	useSyncMobileEnhancements();
	useEffect(() => {
		LayerManager.init();
		document.addEventListener('contextmenu', handleDocumentContextMenu, false);
		return () => {
			document.removeEventListener('contextmenu', handleDocumentContextMenu, false);
		};
	}, []);
	useEffect(() => {
		if (isMobile && quickSwitcherOpen) {
			setQuickSwitcherBottomSheetLoaded(true);
		}
	}, [isMobile, quickSwitcherOpen]);
	useEffect(() => {
		if (pipActive) {
			setPipEverOpened(true);
		}
	}, [pipActive]);
	useEffect(() => {
		if (voicePopoutsActive) {
			setVoicePopoutEverOpened(true);
		}
	}, [voicePopoutsActive]);
	return (
		<>
			<Modals data-flx="app.global-overlays.modals" />
			<Popouts ownerDocument={document} data-flx="app.global-overlays.popouts" />
			<div
				id={MEDIA_VIEWER_PORTAL_ROOT_ID}
				className={styles.mediaViewerPortal}
				data-overlay-pass-through="true"
				data-media-viewer-portal-root="true"
				data-flx="app.global-overlays.media-viewer-portal"
			/>
			<ContextMenu ownerDocument={document} data-flx="app.global-overlays.context-menu" />
			<Toasts data-flx="app.global-overlays.toasts" />
			<SyncFloatingCallPill data-flx="app.global-overlays.sync-call-pill" />
			<SyncAccountBindingBanner />
			{pipEverOpened || pipActive ? <LoadablePiPOverlay data-flx="app.global-overlays.pi-p-overlay" /> : null}
			{voicePopoutEverOpened || voicePopoutsActive ? (
				<LoadableVoicePopoutHost data-flx="app.global-overlays.voice-popout-host" />
			) : null}
			{isMobile && quickSwitcherBottomSheetLoaded && (
				<QuickSwitcherBottomSheet
					isOpen={quickSwitcherOpen}
					onClose={QuickSwitcher.hide}
					data-flx="app.global-overlays.quick-switcher-bottom-sheet"
				/>
			)}
		</>
	);
});

export default GlobalOverlays;
