// SPDX-License-Identifier: AGPL-3.0-or-later

import {UraniumIcon} from '@app/features/uranium/components/UraniumIcon';
import UraniumStore from '@app/features/uranium/state/UraniumStore';
import {observer} from 'mobx-react-lite';
import type React from 'react';
import {useEffect} from 'react';

interface UraniumProfileSectionProps {
	userId: string;
}

export const UraniumProfileSection: React.FC<UraniumProfileSectionProps> = observer(({userId}) => {
	useEffect(() => {
		void UraniumStore.fetchProfileUranium(userId);
	}, [userId]);

	const data = UraniumStore.getProfileData(userId);
	if (!data) {
		return null;
	}
	const equippedList = Object.values(data.equipped ?? {});
	const showBalance = typeof data.balance === 'number';
	if (!showBalance && equippedList.length === 0) {
		return null;
	}

	return (
		<div
			style={{
				display: 'flex',
				flexDirection: 'column',
				gap: '0.45rem',
				marginTop: '0.5rem',
				padding: '0.55rem 0.65rem',
				borderRadius: '0.5rem',
				background: 'rgba(255, 230, 0, 0.06)',
				border: '1px solid rgba(255, 230, 0, 0.25)',
			}}
		>
			{showBalance && (
				<div style={{display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.5rem'}}>
					<span
						style={{
							display: 'inline-flex',
							alignItems: 'center',
							gap: '0.35rem',
							fontSize: '0.72rem',
							fontWeight: 700,
							letterSpacing: '0.06em',
							textTransform: 'uppercase',
							color: 'rgba(255, 230, 0, 0.9)',
						}}
					>
						<UraniumIcon size={15} />
						Uranium
					</span>
					<span style={{fontSize: '0.84rem', fontWeight: 800, color: '#ffffff'}}>
						{data.balance!.toLocaleString()} U
					</span>
				</div>
			)}
			{equippedList.length > 0 && (
				<div style={{display: 'flex', flexWrap: 'wrap', gap: '0.35rem'}}>
					{equippedList.map((deco) => (
						<span
							key={deco.id}
							title={deco.name}
							style={{
								display: 'inline-flex',
								alignItems: 'center',
								gap: '0.3rem',
								padding: '0.2rem 0.45rem',
								borderRadius: '0.35rem',
								background: 'rgba(0, 0, 0, 0.45)',
								border: '1px solid rgba(255, 230, 0, 0.35)',
								fontSize: '0.68rem',
								fontWeight: 700,
								color: '#f5f5f5',
							}}
						>
							{deco.assetUrl ? (
								<img
									src={deco.assetUrl}
									alt=""
									width={14}
									height={14}
									style={{borderRadius: '50%', objectFit: 'cover'}}
								/>
							) : (
								<UraniumIcon size={12} />
							)}
							{deco.name}
						</span>
					))}
				</div>
			)}
		</div>
	);
});
