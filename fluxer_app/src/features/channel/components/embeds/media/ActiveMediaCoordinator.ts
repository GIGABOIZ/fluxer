// SPDX-License-Identifier: AGPL-3.0-or-later

import ActiveIframeEmbed from '@app/features/messaging/state/ActiveIframeEmbed';

type PauseCallback = () => void;

class ActiveMediaCoordinator {
	private activeId: string | null = null;
	private readonly listeners = new Map<string, PauseCallback>();

	register(id: string, pauseFn: PauseCallback): () => void {
		this.listeners.set(id, pauseFn);
		return () => {
			this.listeners.delete(id);
			if (this.activeId === id) {
				this.activeId = null;
			}
		};
	}

	claim(id: string): void {
		if (this.activeId && this.activeId !== id) {
			const prev = this.listeners.get(this.activeId);
			try {
				prev?.();
			} catch {
				// Ignore pause callback error
			}
		}
		if (ActiveIframeEmbed.activeId && ActiveIframeEmbed.activeId !== id) {
			ActiveIframeEmbed.release(ActiveIframeEmbed.activeId);
		}
		this.activeId = id;
	}

	release(id: string): void {
		if (this.activeId === id) {
			this.activeId = null;
		}
	}

	pauseAll(): void {
		if (this.activeId) {
			const prev = this.listeners.get(this.activeId);
			try {
				prev?.();
			} catch {
				// Ignore
			}
			this.activeId = null;
		}
		if (ActiveIframeEmbed.activeId) {
			ActiveIframeEmbed.release(ActiveIframeEmbed.activeId);
		}
	}
}

export default new ActiveMediaCoordinator();
