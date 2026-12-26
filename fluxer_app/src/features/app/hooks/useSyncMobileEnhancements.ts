// SPDX-License-Identifier: AGPL-3.0-or-later

import {syncHaptic} from '@app/features/platform/SyncNativeBridge';
import * as ModalCommands from '@app/features/ui/commands/ModalCommands';
import MobileLayout from '@app/features/ui/state/MobileLayout';
import {useEffect} from 'react';

/**
 * Keeps mobile keyboard height (--sync-ime-bottom) synced cleanly via visualViewport
 * and enables scroll-safe left-edge swipe navigation on touch devices.
 */
export function useSyncMobileEnhancements(): void {
	useEffect(() => {
		if (typeof window === 'undefined') return;
		const vv = window.visualViewport;
		const updateViewport = () => {
			if (!vv) return;
			const imeHeight = Math.max(0, Math.round(window.innerHeight - vv.height - vv.offsetTop));
			document.documentElement.style.setProperty('--sync-ime-bottom', `${imeHeight}px`);
		};
		updateViewport();
		vv?.addEventListener('resize', updateViewport);
		vv?.addEventListener('scroll', updateViewport);
		return () => {
			vv?.removeEventListener('resize', updateViewport);
			vv?.removeEventListener('scroll', updateViewport);
		};
	}, []);

	useEffect(() => {
		if (typeof window === 'undefined') return;
		let startX = 0;
		let startY = 0;
		let tracking: 'none' | 'left-edge' | 'right-edge' = 'none';

		const onTouchStart = (event: TouchEvent) => {
			if (!MobileLayout.isMobileLayout() || event.touches.length !== 1) return;
			const t = event.touches[0]!;
			startX = t.clientX;
			startY = t.clientY;
			if (startX <= 22) {
				tracking = 'left-edge';
			} else if (startX >= window.innerWidth - 22) {
				tracking = 'right-edge';
			} else {
				tracking = 'none';
			}
		};

		const onTouchEnd = (event: TouchEvent) => {
			if (tracking === 'none' || event.changedTouches.length !== 1) {
				tracking = 'none';
				return;
			}
			const t = event.changedTouches[0]!;
			const dx = t.clientX - startX;
			const dy = Math.abs(t.clientY - startY);
			const edge = tracking;
			tracking = 'none';

			// Require crisp horizontal intent (> 64px and > 2x vertical movement)
			if (Math.abs(dx) < 64 || Math.abs(dx) < dy * 2) return;

			if (edge === 'left-edge' && dx > 64) {
				if (ModalCommands.getTopModalKey() !== null) {
					syncHaptic('light');
					ModalCommands.pop();
					return;
				}
				const backBtn = document.querySelector<HTMLButtonElement>(
					'[data-flx="channel.channel-header.back-button.back-click"], [data-flx="channel.channel-header.back-button-desktop.back-click"]',
				);
				if (backBtn) {
					syncHaptic('light');
					backBtn.click();
				}
			} else if (edge === 'right-edge' && dx < -64) {
				const membersBtn = document.querySelector<HTMLButtonElement>(
					'[data-flx*="channel-header.members"], [data-flx*="channel-header"] [aria-label*="Member"]',
				);
				if (membersBtn) {
					syncHaptic('light');
					membersBtn.click();
				}
			}
		};

		window.addEventListener('touchstart', onTouchStart, {passive: true});
		window.addEventListener('touchend', onTouchEnd, {passive: true});
		return () => {
			window.removeEventListener('touchstart', onTouchStart);
			window.removeEventListener('touchend', onTouchEnd);
		};
	}, []);
}
