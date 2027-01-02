// SPDX-License-Identifier: AGPL-3.0-or-later

import decStyles from '@app/features/rewards/styles/SyncDecorations.module.css';

/**
 * Rspack compiles CSS Modules with `exportsConvention: 'camel-case-only'`,
 * so kebab-case keys like `frame-neon-ring` are exported as `frameNeonRing`.
 */
export function resolveDecorationClass(cssKey: string | null | undefined): string {
	if (!cssKey) return '';
	const camel = cssKey.replace(/-([a-z0-9])/g, (_, ch: string) => ch.toUpperCase());
	return decStyles[camel] ?? decStyles[cssKey] ?? '';
}

export function getDecorationFrameBaseClass(): string {
	return decStyles.frame ?? '';
}

/**
 * Safe base class for already-positioned profile avatar containers (keeps `position: absolute`).
 */
export function getDecorationProfileFrameClass(): string {
	return decStyles.frameOnProfile ?? '';
}

export function getDecorationCompactFrameClass(): string {
	return decStyles.frameCompact ?? '';
}

export function getDecorationCardBgClass(): string {
	return decStyles.cardBgLayer ?? '';
}
