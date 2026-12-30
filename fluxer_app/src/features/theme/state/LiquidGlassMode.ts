// SPDX-License-Identifier: AGPL-3.0-or-later

import AppStorage from '@app/features/platform/state/PersistentStorage';
import {makeAutoObservable} from 'mobx';

export type LiquidGlassModePreference = 'light' | 'dark' | 'system';

export const LIQUID_GLASS_MODE_STORAGE_KEY = 'sync:liquid-glass-mode';

function isLiquidGlassMode(value: unknown): value is LiquidGlassModePreference {
	return value === 'light' || value === 'dark' || value === 'system';
}

function readStoredMode(): LiquidGlassModePreference {
	try {
		const raw = AppStorage.getItem(LIQUID_GLASS_MODE_STORAGE_KEY);
		return isLiquidGlassMode(raw) ? raw : 'dark';
	} catch {
		return 'dark';
	}
}

class LiquidGlassModeStore {
	preference: LiquidGlassModePreference = readStoredMode();

	constructor() {
		makeAutoObservable(this, {}, {autoBind: true});
	}

	setPreference(next: LiquidGlassModePreference): void {
		if (!isLiquidGlassMode(next)) return;
		this.preference = next;
		try {
			AppStorage.setItem(LIQUID_GLASS_MODE_STORAGE_KEY, next);
		} catch {}
	}

	resolveIsDark(systemPrefersDark: boolean): boolean {
		if (this.preference === 'light') return false;
		if (this.preference === 'dark') return true;
		return systemPrefersDark;
	}

	reload(): void {
		this.preference = readStoredMode();
	}
}

export default new LiquidGlassModeStore();
