// SPDX-License-Identifier: AGPL-3.0-or-later

import syncLogoUrl from '@app/media/images/sync-logo.png';
import {msg} from '@lingui/core/macro';
import type React from 'react';

export const APPLICATION_ICON_DESCRIPTOR = msg({
	message: '{productName} application icon',
	comment: 'Accessible label for the SYNC application icon.',
});

export const FluxerIconMark = ({
	className,
	height,
	style,
	width,
	...props
}: React.SVGProps<SVGSVGElement>) => {
	const ariaLabel = props['aria-label'];
	const ariaHidden = props['aria-hidden'];
	const dataFlx = (props as {'data-flx'?: string})['data-flx'] ?? 'ui.icons.fluxer-icon.img';
	return (
		<img
			src={syncLogoUrl}
			alt={typeof ariaLabel === 'string' ? ariaLabel : ''}
			aria-hidden={ariaHidden === true || ariaHidden === 'true' ? true : undefined}
			className={className}
			width={width as number | string | undefined}
			height={height as number | string | undefined}
			draggable={false}
			decoding="async"
			style={{
				objectFit: 'contain',
				borderRadius: '22%',
				...(style as React.CSSProperties | undefined),
			}}
			data-flx={dataFlx}
		/>
	);
};
