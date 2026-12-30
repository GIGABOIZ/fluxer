// SPDX-License-Identifier: AGPL-3.0-or-later

import {THEME_DESCRIPTOR} from '@app/features/i18n/utils/CommonMessageDescriptors';
import {isKeyboardActivationKey} from '@app/features/input/utils/KeyboardUtils';
import {remFromPx} from '@app/features/theme/layout/RemFromPx';
import LiquidGlassMode, {type LiquidGlassModePreference} from '@app/features/theme/state/LiquidGlassMode';
import Theme from '@app/features/theme/state/Theme';
import {ThemeButton} from '@app/features/theme_settings/components/ThemeButton';
import styles from '@app/features/theme_settings/components/ThemeSelector.module.css';
import {Tooltip} from '@app/features/ui/tooltip/Tooltip';
import {SYSTEM_THEME_DESCRIPTOR} from '@app/features/user/utils/UserMessageDescriptors';
import syncMarkWhiteUrl from '@app/media/images/sync-mark-white.png';
import type {ThemeType} from '@fluxer/constants/src/UserConstants';
import {ThemeTypes} from '@fluxer/constants/src/UserConstants';
import {msg} from '@lingui/core/macro';
import {useLingui} from '@lingui/react/macro';
import {
	ArrowsCounterClockwiseIcon,
	CheckIcon,
	DesktopIcon,
	EyeIcon,
	MoonIcon,
	StackIcon,
	SunIcon,
} from '@phosphor-icons/react';
import {clsx} from 'clsx';
import {observer} from 'mobx-react-lite';
import type React from 'react';
import {useCallback, useEffect, useMemo, useRef, useState} from 'react';

const DARK_THEME_DESCRIPTOR = msg({
	message: 'Dark theme',
	comment: 'Short label in the theme tab content. Keep it concise.',
});
const USE_DARK_THEME_DESCRIPTOR = msg({
	message: 'Use dark theme',
	comment: 'Short label in the theme tab content. Keep it concise.',
});
const DARK_LEGACY_THEME_DESCRIPTOR = msg({
	message: 'Dark (legacy) theme',
	comment: 'Short label in the theme tab content. Keep it concise.',
});
const USE_LEGACY_DARK_THEME_ORIGINAL_NEUTRAL_GRAY_PALETTE_DESCRIPTOR = msg({
	message: 'Use legacy dark theme (original neutral gray palette)',
	comment: 'Label in the theme tab content.',
});
const COAL_THEME_DESCRIPTOR = msg({
	message: 'Coal theme',
	comment: 'Short label in the theme tab content. Keep it concise.',
});
const USE_COAL_THEME_PITCH_BLACK_SURFACES_DESCRIPTOR = msg({
	message: 'Use coal theme (pitch-black surfaces)',
	comment: 'Label in the theme tab content.',
});
const LIGHT_THEME_DESCRIPTOR = msg({
	message: 'Light theme',
	comment: 'Short label in the theme tab content. Keep it concise.',
});
const USE_LIGHT_THEME_DESCRIPTOR = msg({
	message: 'Use light theme',
	comment: 'Short label in the theme tab content. Keep it concise.',
});
const SYSTEM_DARK_THEME_AUTOMATICALLY_SYNC_WITH_YOUR_SYSTEM_DESCRIPTOR = msg({
	message: "System: dark theme (automatically sync with your system's dark/light preference)",
	comment: 'Description text in the theme tab content.',
});
const SYSTEM_LIGHT_THEME_AUTOMATICALLY_SYNC_WITH_YOUR_SYSTEM_DESCRIPTOR = msg({
	message: "System: light theme (automatically sync with your system's dark/light preference)",
	comment: 'Description text in the theme tab content.',
});

interface ThemeSelectorProps {
	value: ThemeType;
	onChange: (theme: ThemeType) => void;
	className?: string;
	ariaLabel?: string;
}

function applyTemporaryPreviewClasses(
	previewTheme: ThemeType | null,
	liquidGlassDark: boolean,
	restoreTheme: ThemeType,
): void {
	const htmlNode = document.documentElement;
	const target = previewTheme ?? restoreTheme;
	const resolvedTarget =
		target === ThemeTypes.SYSTEM ? (Theme.systemPrefersDark ? ThemeTypes.DARK : ThemeTypes.LIGHT) : target;
	const nextClass = `theme-${resolvedTarget}`;
	for (const cls of Array.from(htmlNode.classList)) {
		if (cls.startsWith('theme-') && cls !== nextClass) {
			htmlNode.classList.remove(cls);
		}
	}
	htmlNode.classList.add(nextClass);
	if (resolvedTarget === ThemeTypes.LIQUID_GLASS) {
		htmlNode.classList.toggle('liquid-glass-dark', liquidGlassDark);
		htmlNode.classList.toggle('liquid-glass-light', !liquidGlassDark);
		htmlNode.style.colorScheme = liquidGlassDark ? 'dark' : 'light';
	} else {
		htmlNode.classList.remove('liquid-glass-dark', 'liquid-glass-light');
		htmlNode.style.colorScheme =
			resolvedTarget === ThemeTypes.LIGHT || resolvedTarget === ThemeTypes.PUNK ? 'light' : 'dark';
	}
}

export const ThemeSelector: React.FC<ThemeSelectorProps> = observer(({value, onChange, className, ariaLabel}) => {
	const {i18n} = useLingui();
	const currentSelectedTheme: ThemeType = value;
	const systemPrefersDark = Theme.systemPrefersDark;
	const lgMode = LiquidGlassMode.preference;
	const lgIsDark = LiquidGlassMode.resolveIsDark(systemPrefersDark);
	const buttonRefs = useRef<Record<string, HTMLButtonElement | null>>({});
	const themeToFocusRef = useRef<string | null>(null);
	const [previewTheme, setPreviewTheme] = useState<ThemeType | null>(null);

	useEffect(() => {
		if (previewTheme === null) return;
		applyTemporaryPreviewClasses(previewTheme, lgIsDark, currentSelectedTheme);
		return () => {
			applyTemporaryPreviewClasses(null, lgIsDark, currentSelectedTheme);
		};
	}, [previewTheme, lgIsDark, currentSelectedTheme]);

	const handleThemeChange = useCallback(
		(newTheme: ThemeType) => {
			setPreviewTheme(null);
			if (newTheme === currentSelectedTheme) return;
			themeToFocusRef.current = newTheme;
			onChange(newTheme);
		},
		[currentSelectedTheme, onChange],
	);

	const builtInOptions = useMemo(
		() =>
			[
				{
					type: ThemeTypes.DARK,
					label: i18n._(DARK_THEME_DESCRIPTOR),
					backgroundColor: 'hsl(258, calc(10% * var(--saturation-factor)), 12.04%)',
					isLight: false,
					icon: null,
					tooltip: i18n._(USE_DARK_THEME_DESCRIPTOR),
				},
				{
					type: ThemeTypes.DARK_LEGACY,
					label: i18n._(DARK_LEGACY_THEME_DESCRIPTOR),
					backgroundColor: 'hsl(220, calc(13% * var(--saturation-factor)), 11.18%)',
					isLight: false,
					icon: null,
					tooltip: i18n._(USE_LEGACY_DARK_THEME_ORIGINAL_NEUTRAL_GRAY_PALETTE_DESCRIPTOR),
				},
				{
					type: ThemeTypes.COAL,
					label: i18n._(COAL_THEME_DESCRIPTOR),
					backgroundColor: 'hsl(258, 10%, 2%)',
					isLight: false,
					icon: null,
					tooltip: i18n._(USE_COAL_THEME_PITCH_BLACK_SURFACES_DESCRIPTOR),
				},
				{
					type: ThemeTypes.LIGHT,
					label: i18n._(LIGHT_THEME_DESCRIPTOR),
					backgroundColor: 'hsl(220, 10%, 98.5%)',
					isLight: true,
					icon: null,
					tooltip: i18n._(USE_LIGHT_THEME_DESCRIPTOR),
				},
				{
					type: ThemeTypes.SYSTEM,
					label: i18n._(SYSTEM_THEME_DESCRIPTOR),
					backgroundColor: systemPrefersDark
						? 'hsl(258, calc(10% * var(--saturation-factor)), 5%)'
						: 'hsl(220, 10%, 98.5%)',
					isLight: !systemPrefersDark,
					icon: (
						<ArrowsCounterClockwiseIcon
							size={remFromPx(12)}
							data-flx="user.appearance-tab.theme.theme-tab-content.theme-options.arrows-counter-clockwise-icon"
						/>
					),
					tooltip: systemPrefersDark
						? i18n._(SYSTEM_DARK_THEME_AUTOMATICALLY_SYNC_WITH_YOUR_SYSTEM_DESCRIPTOR)
						: i18n._(SYSTEM_LIGHT_THEME_AUTOMATICALLY_SYNC_WITH_YOUR_SYSTEM_DESCRIPTOR),
				},
			] satisfies ReadonlyArray<{
				type: ThemeType;
				label: string;
				backgroundColor: string;
				isLight: boolean;
				icon: React.ReactNode | null;
				tooltip: string;
			}>,
		[systemPrefersDark, i18n.locale],
	);

	const handleKeyDown = useCallback(
		(event: React.KeyboardEvent, targetTheme: ThemeType) => {
			if (isKeyboardActivationKey(event.key)) {
				event.preventDefault();
				handleThemeChange(targetTheme);
			} else if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
				event.preventDefault();
				const order = builtInOptions.map((option) => option.type);
				const direction = event.key === 'ArrowRight' ? 1 : -1;
				const currentIndex = Math.max(order.indexOf(currentSelectedTheme as (typeof order)[number]), 0);
				const nextIndex = (currentIndex + direction + order.length) % order.length;
				const nextTheme = order[nextIndex];
				if (nextTheme) {
					handleThemeChange(nextTheme);
				}
			}
		},
		[builtInOptions, currentSelectedTheme, handleThemeChange],
	);

	useEffect(() => {
		if (themeToFocusRef.current) {
			const node = buttonRefs.current[themeToFocusRef.current];
			if (node) {
				node.focus();
			}
			themeToFocusRef.current = null;
		}
	}, [currentSelectedTheme]);

	const handleLiquidModeChange = (mode: LiquidGlassModePreference) => {
		LiquidGlassMode.setPreference(mode);
	};

	const isLiquidSelected = currentSelectedTheme === ThemeTypes.LIQUID_GLASS;
	const isPunkSelected = currentSelectedTheme === ThemeTypes.PUNK;

	return (
		<div className={clsx(styles.themeSelectorRoot, className)}>
			<div className={styles.builtInRow}>
				<span className={styles.sectionMicroLabel}>Built-in Themes</span>
				<div
					className={styles.themeButtonGroup}
					role="radiogroup"
					aria-label={ariaLabel ?? i18n._(THEME_DESCRIPTOR)}
					data-flx="user.appearance-tab.theme.theme-tab-content.theme-button-group"
				>
					{builtInOptions.map((option) => (
						<Tooltip
							key={option.type}
							text={option.tooltip}
							position="top"
							delay={200}
							data-flx="user.appearance-tab.theme.theme-tab-content.tooltip"
						>
							<div data-flx="user.appearance-tab.theme.theme-tab-content.div">
								<ThemeButton
									ref={(el) => {
										buttonRefs.current[option.type] = el;
									}}
									themeType={option.type}
									currentTheme={currentSelectedTheme}
									label={option.label}
									backgroundColor={option.backgroundColor}
									isLight={option.isLight}
									icon={option.icon ?? undefined}
									onClick={handleThemeChange}
									onKeyDown={handleKeyDown}
									data-flx="user.appearance-tab.theme.theme-tab-content.theme-button.theme-change"
								/>
							</div>
						</Tooltip>
					))}
				</div>
			</div>

			<div className={styles.builtInRow}>
				<span className={styles.sectionMicroLabel}>SYNC Signature Themes</span>
				{previewTheme && (
					<div className={styles.previewBanner} role="status">
						<span>
							Previewing <strong>{previewTheme === ThemeTypes.LIQUID_GLASS ? 'Liquid Glass' : 'SYNC Punk'}</strong>
						</span>
						<div style={{display: 'flex', gap: '0.45rem'}}>
							<button type="button" className={styles.actionBtn} onClick={() => setPreviewTheme(null)}>
								Exit preview
							</button>
							<button
								type="button"
								className={clsx(styles.actionBtn, styles.actionBtnPrimary)}
								onClick={() => handleThemeChange(previewTheme)}
							>
								Apply theme
							</button>
						</div>
					</div>
				)}
				<div className={styles.featuredGrid}>
					{/* 1. Liquid Glass Card */}
					<div className={clsx(styles.themeCard, isLiquidSelected && styles.themeCardSelected)}>
						<button
							type="button"
							className={clsx(styles.previewThumb, lgIsDark ? styles.thumbLiquidDark : styles.thumbLiquidLight)}
							onClick={() => handleThemeChange(ThemeTypes.LIQUID_GLASS)}
							aria-label={`Apply Liquid Glass (${lgIsDark ? 'Dark' : 'Light'}) theme`}
						>
							<div className={styles.previewRail}>
								<span className={styles.previewDot} />
								<span className={styles.previewBar} />
							</div>
							<div className={styles.previewSidebar}>
								<span className={styles.previewBar} />
								<span className={clsx(styles.previewBar, styles.previewBarShort)} />
								<span className={styles.previewBar} />
							</div>
							<div className={styles.previewChat}>
								<span className={clsx(styles.previewBar, styles.previewBarShort)} />
								<span className={styles.previewBar} />
								<span className={styles.previewComposer} />
							</div>
						</button>

						<div className={styles.cardHeader}>
							<div className={clsx(styles.brandBadge, styles.brandBadgeGlass)} aria-hidden="true">
								<StackIcon size={18} weight="duotone" />
							</div>
							<div className={styles.cardMeta}>
								<div className={styles.cardTitleRow}>
									<span className={styles.cardTitle}>Liquid Glass</span>
									{isLiquidSelected && (
										<span className={styles.selectedPill}>
											<CheckIcon size={10} weight="bold" /> Selected
										</span>
									)}
								</div>
								<p className={styles.cardDescription}>
									Layered frosted optical glass with floating islands &amp; neutral specular highlights in Light and Dark.
								</p>
							</div>
						</div>

						<div className={styles.modeSegment} role="group" aria-label="Liquid Glass mode">
							<button
								type="button"
								className={clsx(styles.modeBtn, lgMode === 'light' && styles.modeBtnActive)}
								onClick={() => handleLiquidModeChange('light')}
								aria-pressed={lgMode === 'light'}
							>
								<SunIcon size={12} weight="bold" /> Light
							</button>
							<button
								type="button"
								className={clsx(styles.modeBtn, lgMode === 'dark' && styles.modeBtnActive)}
								onClick={() => handleLiquidModeChange('dark')}
								aria-pressed={lgMode === 'dark'}
							>
								<MoonIcon size={12} weight="bold" /> Dark
							</button>
							<button
								type="button"
								className={clsx(styles.modeBtn, lgMode === 'system' && styles.modeBtnActive)}
								onClick={() => handleLiquidModeChange('system')}
								aria-pressed={lgMode === 'system'}
							>
								<DesktopIcon size={12} weight="bold" /> Auto
							</button>
						</div>

						<div className={styles.cardActions}>
							<button
								type="button"
								className={styles.actionBtn}
								onClick={() =>
									setPreviewTheme(previewTheme === ThemeTypes.LIQUID_GLASS ? null : ThemeTypes.LIQUID_GLASS)
								}
							>
								<EyeIcon size={13} weight="bold" />
								{previewTheme === ThemeTypes.LIQUID_GLASS ? 'Stop Preview' : 'Preview'}
							</button>
							<button
								type="button"
								className={clsx(styles.actionBtn, !isLiquidSelected && styles.actionBtnPrimary)}
								onClick={() => handleThemeChange(ThemeTypes.LIQUID_GLASS)}
							>
								{isLiquidSelected ? 'Active' : 'Apply'}
							</button>
						</div>
					</div>

					{/* 2. SYNC Punk Card */}
					<div className={clsx(styles.themeCard, isPunkSelected && styles.themeCardSelected)}>
						<button
							type="button"
							className={clsx(styles.previewThumb, styles.thumbPunk)}
							onClick={() => handleThemeChange(ThemeTypes.PUNK)}
							aria-label="Apply SYNC Punk theme"
						>
							<div className={styles.previewRail}>
								<span className={styles.previewDot} />
								<span className={styles.previewBar} />
							</div>
							<div className={styles.previewSidebar}>
								<span className={styles.previewBar} />
								<span className={clsx(styles.previewBar, styles.previewBarShort)} />
								<span className={styles.previewBar} />
							</div>
							<div className={styles.previewChat}>
								<span className={clsx(styles.previewBar, styles.previewBarShort)} />
								<span className={styles.previewBar} />
								<span className={styles.previewComposer} />
							</div>
						</button>

						<div className={styles.cardHeader}>
							<div className={clsx(styles.brandBadge, styles.brandBadgePunk)} aria-hidden="true">
								<img src={syncMarkWhiteUrl} alt="" className={styles.brandLogoImg} draggable={false} />
							</div>
							<div className={styles.cardMeta}>
								<div className={styles.cardTitleRow}>
									<span className={styles.cardTitle}>SYNC Punk</span>
									{isPunkSelected && (
										<span className={styles.selectedPill}>
											<CheckIcon size={10} weight="bold" /> Selected
										</span>
									)}
								</div>
								<p className={styles.cardDescription}>
									Matte charcoal rail, warm stone sidebar, subtle paper dot grid &amp; strategic neon-lime accents.
								</p>
							</div>
						</div>

						<div className={styles.cardActions}>
							<button
								type="button"
								className={styles.actionBtn}
								onClick={() => setPreviewTheme(previewTheme === ThemeTypes.PUNK ? null : ThemeTypes.PUNK)}
							>
								<EyeIcon size={13} weight="bold" />
								{previewTheme === ThemeTypes.PUNK ? 'Stop Preview' : 'Preview'}
							</button>
							<button
								type="button"
								className={clsx(styles.actionBtn, !isPunkSelected && styles.actionBtnPrimary)}
								onClick={() => handleThemeChange(ThemeTypes.PUNK)}
							>
								{isPunkSelected ? 'Active' : 'Apply'}
							</button>
						</div>
					</div>
				</div>
			</div>
		</div>
	);
});
