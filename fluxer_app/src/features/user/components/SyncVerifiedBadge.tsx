// SPDX-License-Identifier: AGPL-3.0-or-later

import {useId} from 'react';
import type React from 'react';

interface SyncVerifiedBadgeProps {
	size?: number;
	className?: string;
}

const VERIFIED_CLOUD_PATH =
	'M8.58 3.73 A3.72 3.72 0 0 1 15.42 3.73 A3.72 3.72 0 0 1 20.27 8.58 A3.72 3.72 0 0 1 20.27 15.42 A3.72 3.72 0 0 1 15.42 20.27 A3.72 3.72 0 0 1 8.58 20.27 A3.72 3.72 0 0 1 3.73 15.42 A3.72 3.72 0 0 1 3.73 8.58 A3.72 3.72 0 0 1 8.58 3.73 Z';

const FOUNDER_SEAL_PATH =
	'M12 1.2L15.1 4.1L19.4 3.5L20.3 7.7L23.2 11L21.3 15L22.1 19.3L17.9 20.6L15 23.3L12 21.8L9 23.3L6.1 20.6L1.9 19.3L2.7 15L0.8 11L3.7 7.7L4.6 3.5L8.9 4.1L12 1.2Z';

export const SyncVerifiedBadge: React.FC<SyncVerifiedBadgeProps> = ({size = 16, className}) => (
	<span
		className={className ? `syncVerifiedBadge ${className}` : 'syncVerifiedBadge'}
		title="Verified"
		aria-label="Verified"
	>
		<svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
			<path d={VERIFIED_CLOUD_PATH} fill="#0095F6" />
			<path
				d="M8.1 12.6L10.7 15.2L16.1 9.5"
				stroke="#FFFFFF"
				strokeWidth="2.75"
				strokeLinecap="round"
				strokeLinejoin="round"
			/>
		</svg>
	</span>
);

export const SyncFounderBadge: React.FC<SyncVerifiedBadgeProps> = ({size = 17, className}) => {
	const gradId = useId();
	return (
		<span
			className={className ? `syncFounderBadge ${className}` : 'syncFounderBadge'}
			title="Founder of SYNC"
			aria-label="Founder of SYNC"
		>
			<svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
				<defs>
					<linearGradient id={gradId} x1="0" y1="0" x2="24" y2="24" gradientUnits="userSpaceOnUse">
						<stop offset="0%" stopColor="#FFF066" />
						<stop offset="45%" stopColor="#FFB800" />
						<stop offset="100%" stopColor="#FF4D00" />
					</linearGradient>
				</defs>
				<path d={FOUNDER_SEAL_PATH} fill={`url(#${gradId})`} stroke="#000000" strokeWidth="1" />
				<path
					d="M6.2 16.5L5.2 9.4L9.2 12.2L12 6.8L14.8 12.2L18.8 9.4L17.8 16.5H6.2Z"
					fill="#FFFFFF"
					stroke="#000000"
					strokeWidth="0.9"
					strokeLinejoin="round"
				/>
				<rect x="6.6" y="17.3" width="10.8" height="1.8" rx="0.9" fill="#FFF7A6" stroke="#000000" strokeWidth="0.7" />
			</svg>
		</span>
	);
};
