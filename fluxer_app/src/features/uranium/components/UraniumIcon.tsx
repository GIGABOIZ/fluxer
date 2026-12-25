// SPDX-License-Identifier: AGPL-3.0-or-later

import type React from 'react';

interface UraniumIconProps {
	size?: number;
	className?: string;
}

export const UraniumIcon: React.FC<UraniumIconProps> = ({size = 18, className}) => (
	<svg
		width={size}
		height={size}
		viewBox="0 0 32 32"
		fill="none"
		xmlns="http://www.w3.org/2000/svg"
		className={className}
		aria-hidden="true"
	>
		<circle cx="16" cy="16" r="14.5" fill="#0B0B0D" stroke="#FFE600" strokeWidth="2.2" />
		<ellipse cx="16" cy="16" rx="10.5" ry="4.4" stroke="#FFE600" strokeOpacity="0.45" strokeWidth="1.2" transform="rotate(-30 16 16)" />
		<ellipse cx="16" cy="16" rx="10.5" ry="4.4" stroke="#FFFFFF" strokeOpacity="0.35" strokeWidth="1.2" transform="rotate(30 16 16)" />
		<path
			d="M11.6 10.2V17.4C11.6 19.9 13.5 21.8 16 21.8C18.5 21.8 20.4 19.9 20.4 17.4V10.2H17.8V17.2C17.8 18.4 17 19.3 16 19.3C15 19.3 14.2 18.4 14.2 17.2V10.2H11.6Z"
			fill="#FFE600"
		/>
	</svg>
);
