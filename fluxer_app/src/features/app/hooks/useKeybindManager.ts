// SPDX-License-Identifier: AGPL-3.0-or-later

import Authentication from '@app/features/auth/state/Authentication';
import type {I18n} from '@lingui/core';
import {reaction} from 'mobx';
import {useEffect} from 'react';

export function useKeybindManager(i18n: I18n): void {
	useEffect(() => {
		let canceled = false;
		let pendingTimer: number | null = null;
		let keybindManager: {destroy(): void} | null = null;
		const startKeybindManager = () => {
			if (canceled || keybindManager !== null || pendingTimer !== null) return;
			pendingTimer = window.setTimeout(() => {
				pendingTimer = null;
				if (canceled || !Authentication.isAuthenticated) return;
				void import('@app/features/app/keybindings/KeybindManager').then(({default: KeybindManager}) => {
					if (canceled || !Authentication.isAuthenticated) return;
					keybindManager = KeybindManager;
					void KeybindManager.init(i18n);
				});
			}, 0);
		};
		const stopAuthReaction = reaction(
			() => Authentication.isAuthenticated,
			(isAuthenticated) => {
				if (isAuthenticated) {
					startKeybindManager();
				} else {
					if (pendingTimer !== null) {
						window.clearTimeout(pendingTimer);
						pendingTimer = null;
					}
					keybindManager?.destroy();
					keybindManager = null;
				}
			},
			{fireImmediately: true},
		);
		return () => {
			canceled = true;
			stopAuthReaction();
			if (pendingTimer !== null) {
				window.clearTimeout(pendingTimer);
				pendingTimer = null;
			}
			keybindManager?.destroy();
		};
	}, [i18n]);
}
