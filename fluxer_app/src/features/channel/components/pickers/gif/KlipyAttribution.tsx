// SPDX-License-Identifier: AGPL-3.0-or-later

import styles from '@app/features/channel/components/pickers/gif/KlipyAttribution.module.css';
import klipyYellowBlackSvg from '@app/media/images/klipy/klipy-powered-horizontal-yellow-black.svg';
import klipyYellowWhiteSvg from '@app/media/images/klipy/klipy-powered-horizontal-yellow-white.svg';
import klipyWatermarkLightSvg from '@app/media/images/klipy/klipy-watermark-light.svg';
import type React from 'react';

export function isKlipyMediaUrl(url: string | null | undefined): boolean {
	if (!url) return false;
	try {
		const host = new URL(url).hostname.toLowerCase();
		return host === 'klipy.com' || host.endsWith('.klipy.com');
	} catch {
		return url.toLowerCase().includes('klipy.com');
	}
}

export const KlipySearchBarAttribution: React.FC<{compact?: boolean}> = ({compact = false}) => {
	if (compact) {
		return (
			<span className={styles.compactWrap} data-flx="klipy.attribution.compact">
				<a
					href="https://klipy.com"
					target="_blank"
					rel="noopener noreferrer"
					className={styles.brandLink}
					aria-label="Powered by KLIPY"
				>
					<img src={klipyYellowWhiteSvg} alt="Powered by KLIPY" className={styles.compactLogoDark} />
					<img src={klipyYellowBlackSvg} alt="Powered by KLIPY" className={styles.compactLogoLight} />
				</a>
			</span>
		);
	}
	return (
		<div className={styles.footerBar} data-flx="klipy.attribution.footer">
			<a
				href="https://klipy.com"
				target="_blank"
				rel="noopener noreferrer"
				className={styles.brandLink}
				aria-label="Powered by KLIPY"
			>
				<img src={klipyYellowWhiteSvg} alt="Powered by KLIPY" className={styles.logoDark} />
				<img src={klipyYellowBlackSvg} alt="Powered by KLIPY" className={styles.logoLight} />
			</a>
		</div>
	);
};

export const KlipyCardWatermark: React.FC = () => (
	<span className={styles.cardWatermark} aria-hidden="true" data-flx="klipy.attribution.watermark">
		<img src={klipyWatermarkLightSvg} alt="" className={styles.watermarkImg} />
	</span>
);
