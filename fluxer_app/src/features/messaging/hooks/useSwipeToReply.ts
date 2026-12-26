// SPDX-License-Identifier: AGPL-3.0-or-later

import {syncHaptic} from '@app/features/platform/SyncNativeBridge';
import {useCallback, useRef, useState} from 'react';

interface SwipeToReplyOptions {
	onReply: () => void;
	onRevealTimestamp?: () => void;
	thresholdPx?: number;
	disabled?: boolean;
}

/**
 * Scroll-safe horizontal swipe gesture hook for mobile web and Android APK.
 * - Swipe right (>= thresholdPx): triggers Quick Reply with native haptic feedback.
 * - Swipe left (<= -48px): gently slides bubble to reveal exact message timestamp.
 * Vertical scrolling is locked cleanly so accidental replies never fire.
 */
export function useSwipeToReply({onReply, onRevealTimestamp, thresholdPx = 64, disabled = false}: SwipeToReplyOptions) {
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
				if (Math.abs(dx) > 14 && Math.abs(dx) > Math.abs(dy) * 1.5) {
					start.locked = 'horizontal';
				}
			}

			if (start.locked !== 'horizontal') return;
			const clamped = dx >= 0 ? Math.min(thresholdPx + 22, dx) : Math.max(-72, dx);
			setOffsetX(clamped);

			if (!triggeredRef.current && clamped >= thresholdPx) {
				triggeredRef.current = true;
				syncHaptic('light');
			}
			if (clamped <= -48 && onRevealTimestamp) {
				onRevealTimestamp();
			}
		},
		[disabled, thresholdPx, onRevealTimestamp],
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
		isRevealingTimestamp: offsetX <= -16,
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
