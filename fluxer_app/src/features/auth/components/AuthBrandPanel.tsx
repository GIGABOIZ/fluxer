// SPDX-License-Identifier: AGPL-3.0-or-later

import styles from '@app/features/auth/components/AuthBrandPanel.module.css';
import type {AuthBrand} from '@app/features/auth/InstanceBranding';
import {flxElementClassName} from '@app/lib/react';
import type React from 'react';
import {useCallback, useMemo, useState} from 'react';

const PRIMARY_MASCOT_URL =
	'https://user81911.na.imgto.link/public/20261222/db87e5cc3e8dbac501777eb6-whatsapp-image-2026-12-20-at-9-49-50-am.avif';

const SUPPORTING_ART_PRIMARY_URL = 'https://i.ibb.co/svSKnWMd/Syncia-Natural-Variation.jpg';
const SUPPORTING_ART_SECONDARY_URL = 'https://i.ibb.co/pvxMc5ft/Syncia-Favicon.jpg';

type AuthBrandLogo = {readonly kind: 'image'; readonly url: string} | {readonly kind: 'bundled'};

export const AuthBrandLayout = Object.freeze({
	CARD: 'card',
	MOBILE: 'mobile',
} as const);

export type AuthBrandLayout = (typeof AuthBrandLayout)[keyof typeof AuthBrandLayout];

interface AuthBrandLogoState {
	readonly logo: AuthBrandLogo | null;
	readonly onLogoError: () => void;
}

function resolveAuthBrandLogo(brand: AuthBrand | null, failedUrls: ReadonlySet<string>): AuthBrandLogo | null {
	if (brand == null) {
		return null;
	}
	for (const url of brand.logoCandidates) {
		if (!failedUrls.has(url)) {
			return {kind: 'image', url};
		}
	}
	return brand.usesDefaultName ? {kind: 'bundled'} : null;
}

export function useAuthBrandLogo(brand: AuthBrand | null): AuthBrandLogoState {
	const [failedUrls, setFailedUrls] = useState<ReadonlySet<string>>(() => new Set());
	const logo = useMemo(() => resolveAuthBrandLogo(brand, failedUrls), [brand, failedUrls]);
	const failingUrl = logo?.kind === 'image' ? logo.url : null;
	const onLogoError = useCallback(() => {
		if (failingUrl == null) {
			return;
		}
		setFailedUrls((current) => new Set(current).add(failingUrl));
	}, [failingUrl]);
	return {logo, onLogoError};
}

interface AuthBrandPanelProps {
	readonly brand: AuthBrand;
	readonly logo: AuthBrandLogo | null;
	readonly onLogoError: () => void;
	readonly layout: AuthBrandLayout;
}

export function AuthBrandPanel({brand, layout}: AuthBrandPanelProps): React.ReactElement {
	const [hideMascot, setHideMascot] = useState(false);
	const [hideSupportOne, setHideSupportOne] = useState(false);
	const [hideSupportTwo, setHideSupportTwo] = useState(false);

	const hostLabel = brand.host || 'app.synchat.cv';

	if (layout === AuthBrandLayout.MOBILE) {
		return (
			<flx-auth-card-brand
				className={flxElementClassName(styles.mobileBanner)}
				data-flx="auth.components.auth-brand-panel.brand"
			>
				<div className={styles.mobileTopRow}>
					{!hideMascot ? (
						<img
							src={PRIMARY_MASCOT_URL}
							alt="SYNC mascot"
							className={styles.mobileMascot}
							draggable={false}
							onError={() => setHideMascot(true)}
						/>
					) : null}
					<div className={styles.mobileTextCol}>
						<div className={styles.mobilePillRow}>
							<span className={styles.stickerDark}>SYNC</span>
							<span className={styles.stickerLime}>GIGABOIZ</span>
						</div>
						<div className={styles.mobileHeadline}>Talk fast. Stay synced.</div>
					</div>
				</div>
			</flx-auth-card-brand>
		);
	}

	return (
		<flx-auth-card-brand
			className={flxElementClassName(styles.showcase)}
			data-flx="auth.components.auth-brand-panel.brand"
		>
			{/* Ambient Glow Blobs (strictly clipped inside showcase) */}
			<div className={styles.glowCyan} aria-hidden="true" />
			<div className={styles.glowLime} aria-hidden="true" />
			<div className={styles.glowYellow} aria-hidden="true" />

			<div className={styles.showcaseInner}>
				{/* Top Sticker Bar */}
				<div className={styles.stickerBar}>
					<div className={styles.stickerGroup}>
						<span className={styles.stickerDark}>SYNC</span>
						<span className={styles.stickerLime}>GIGABOIZ</span>
					</div>
					<span className={styles.stickerCyan} dir="ltr">
						{hostLabel}
					</span>
				</div>

				{/* Central Neo-Brutalist Visual Stage */}
				<div className={styles.stageWrap}>
					<div className={styles.windowFrame}>
						<div className={styles.windowChrome}>
							<span className={styles.chromeDotRed} aria-hidden="true" />
							<span className={styles.chromeDotYellow} aria-hidden="true" />
							<span className={styles.chromeDotLime} aria-hidden="true" />
							<span className={styles.windowTitle}>SYNC // CREATOR STAGE</span>
						</div>
						<div className={styles.windowBody}>
							<div className={styles.mascotFrame}>
								{!hideMascot ? (
									<img
										src={PRIMARY_MASCOT_URL}
										alt="SYNC official mascot"
										className={styles.mascotImg}
										draggable={false}
										decoding="async"
										onError={() => setHideMascot(true)}
									/>
								) : (
									<div className={styles.mascotFallback}>SYNC</div>
								)}
							</div>

							{!hideSupportOne || !hideSupportTwo ? (
								<div className={styles.supportStack}>
									{!hideSupportOne ? (
										<div className={styles.supportCardOne}>
											<img
												src={SUPPORTING_ART_PRIMARY_URL}
												alt="SYNC visual artwork"
												className={styles.supportImg}
												draggable={false}
												decoding="async"
												referrerPolicy="no-referrer"
												onError={() => setHideSupportOne(true)}
											/>
											<span className={styles.supportCaptionYellow}>SQUAD HQ</span>
										</div>
									) : null}
									{!hideSupportTwo ? (
										<div className={styles.supportCardTwo}>
											<img
												src={SUPPORTING_ART_SECONDARY_URL}
												alt="SYNC brand artwork"
												className={styles.supportImg}
												draggable={false}
												decoding="async"
												referrerPolicy="no-referrer"
												onError={() => setHideSupportTwo(true)}
											/>
											<span className={styles.supportCaptionLime}>GIGA LLC</span>
										</div>
									) : null}
								</div>
							) : null}
						</div>
					</div>
				</div>

				{/* Headline & Concise Subcopy */}
				<div className={styles.copyBlock}>
					<h2 className={styles.headline}>
						Talk fast.
						<br />
						<span className={styles.headlineHighlight}>Stay synced.</span>
					</h2>
					<p className={styles.subcopy}>
						Real-time chat, crystal-clear voice, and zero fluff — built for your squad.
					</p>
				</div>
			</div>
		</flx-auth-card-brand>
	);
}
