// SPDX-License-Identifier: AGPL-3.0-or-later

import {useCallback, useRef, useState} from 'react';

interface SwipeToReplyOptions {
	onReply: () => void;
	thresholdPx?: number;
	disabled?: boolean;
}

/**
 * Scroll-safe horizontal swipe-right gesture hook for mobile web and Android APK.
 * Requires horizontal intent to exceed vertical movement so normal scrolling is never hijacked.
 */
export function useSwipeToReply({onReply, thresholdPx = 64, disabled = false}: SwipeToReplyOptions) {
	const startRef = useRef<{x: number; y: number; locked: 'none' | 'horizontal' | 'vertical'} | null>(null);
	const triggeredRef = useRef(false);
	const [offsetX, setOffsetX] = useState(0);

	const onTouchStart = useCallback(
		(event: React.TouchEvent) => {
			if (disabled || event.touches.length !== 1) return;
			const touch = event.touches[0]!;
			startRef.current = {x: touch.clientX, y: touch.clientY, locked: 'none'};
			triggeredRef.current = false;
		},
		[disabled],
	);

	const onTouchMove = useCallback(
		(event: React.TouchEvent) => {
			const start = startRef.current;
			if (!start || disabled || event.touches.length !== 1) return;
			const touch = event.touches[0]!;
			const dx = touch.clientX - start.x;
			const dy = touch.clientY - start.y;

			if (start.locked === 'none') {
				if (Math.abs(dy) > 10 && Math.abs(dy) > Math.abs(dx)) {
					start.locked = 'vertical';
					return;
				}
				if (dx > 12 && Math.abs(dx) > Math.abs(dy) * 1.4) {
					start.locked = 'horizontal';
				}
			}

			if (start.locked !== 'horizontal') return;
			const clamped = Math.max(0, Math.min(thresholdPx + 24, dx));
			setOffsetX(clamped);

			if (!triggeredRef.current && clamped >= thresholdPx) {
				triggeredRef.current = true;
				try {
					navigator.vibrate?.(12);
				} catch {
					// Haptics optional
				}
			}
		},
		[disabled, thresholdPx],
	);

	const reset = useCallback(() => {
		const shouldReply = triggeredRef.current;
		startRef.current = null;
		triggeredRef.current = false;
		setOffsetX(0);
		if (shouldReply && !disabled) {
			onReply();
		}
	}, [disabled, onReply]);

	return {
		offsetX,
		isThresholdReached: offsetX >= thresholdPx,
		handlers: {
			onTouchStart,
			onTouchMove,
			onTouchEnd: reset,
			onTouchCancel: () => {
				startRef.current = null;
				triggeredRef.current = false;
				setOffsetX(0);
			},
		},
	};
}
