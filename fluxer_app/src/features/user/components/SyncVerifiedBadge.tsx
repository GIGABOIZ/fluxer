// SPDX-License-Identifier: AGPL-3.0-or-later

import type React from 'react';

interface SyncVerifiedBadgeProps {
	size?: number;
	className?: string;
}

const VERIFIED_CLOUD_PATH =
	'M8.58 3.73 A3.72 3.72 0 0 1 15.42 3.73 A3.72 3.72 0 0 1 20.27 8.58 A3.72 3.72 0 0 1 20.27 15.42 A3.72 3.72 0 0 1 15.42 20.27 A3.72 3.72 0 0 1 8.58 20.27 A3.72 3.72 0 0 1 3.73 15.42 A3.72 3.72 0 0 1 3.73 8.58 A3.72 3.72 0 0 1 8.58 3.73 Z';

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
