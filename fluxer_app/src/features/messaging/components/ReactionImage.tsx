// SPDX-License-Identifier: AGPL-3.0-or-later

import type React from 'react';
import {useCallback, useState} from 'react';

type ReactionImageProps = Omit<React.ImgHTMLAttributes<HTMLImageElement>, 'alt' | 'src'> & {
	src: string;
	alt: string;
	fallbackText?: string;
};

export const ReactionImage: React.FC<ReactionImageProps> = ({
	src,
	alt,
	fallbackText,
	loading = 'eager',
	onError,
	...props
}) => {
	const [failedSrc, setFailedSrc] = useState<string | null>(null);
	const handleError = useCallback(
		(event: React.SyntheticEvent<HTMLImageElement>) => {
			setFailedSrc(src);
			onError?.(event);
		},
		[src, onError],
	);
	if (!src || failedSrc === src) {
		return (
			<span
				className={props.className}
				role="img"
				aria-label={alt}
				style={{
					display: 'inline-flex',
					alignItems: 'center',
					justifyContent: 'center',
					lineHeight: 1,
					...(props.style ?? {}),
				}}
				data-flx="messaging.reaction-image.fallback"
			>
				{fallbackText ?? alt}
			</span>
		);
	}
	return (
		<img
			src={src}
			alt={alt}
			loading={loading}
			onError={handleError}
			data-flx="messaging.reaction-image.img"
			{...props}
		/>
	);
};
