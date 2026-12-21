// SPDX-License-Identifier: AGPL-3.0-or-later

import type React from 'react';

interface SyncVerifiedBadgeProps {
	size?: number;
	className?: string;
}

export const SyncVerifiedBadge: React.FC<SyncVerifiedBadgeProps> = ({size = 15, className}) => (
	<span
		className={className ? `syncVerifiedBadge ${className}` : 'syncVerifiedBadge'}
		title="Verified"
		aria-label="Verified"
	>
		<svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
			<path
				d="M12 2L14.9 4.2L18.5 3.9L19.6 7.3L22.5 9.5L21.3 12.9L22.5 16.3L19.6 18.5L18.5 21.9L14.9 21.6L12 23.8L9.1 21.6L5.5 21.9L4.4 18.5L1.5 16.3L2.7 12.9L1.5 9.5L4.4 7.3L5.5 3.9L9.1 4.2L12 2Z"
				fill="#5865F2"
			/>
			<path d="M10.3 15.9L6.8 12.4L8.2 11L10.3 13.1L15.8 7.6L17.2 9L10.3 15.9Z" fill="#FFFFFF" />
		</svg>
	</span>
);
