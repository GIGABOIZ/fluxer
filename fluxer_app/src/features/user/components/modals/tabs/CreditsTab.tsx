// SPDX-License-Identifier: AGPL-3.0-or-later

import {SettingsTabContainer, SettingsTabContent} from '@app/features/app/components/dialogs/shared/SettingsTabLayout';
import styles from '@app/features/user/components/modals/tabs/CreditsTab.module.css';
import {CrownIcon, EnvelopeSimpleIcon, LightningIcon, PaletteIcon, ShieldCheckIcon, SparkleIcon} from '@phosphor-icons/react';
import type React from 'react';

interface CreditEntry {
	id: string;
	handle: string;
	realName?: string;
	initials: string;
	role: string;
	note: string;
	accent: string;
	accentSoft: string;
	icon: React.ComponentType<{size?: number; weight?: 'fill' | 'bold' | 'duotone' | 'regular'}>;
	featured?: boolean;
}

const CREDIT_MEMBERS: ReadonlyArray<CreditEntry> = [
	{
		id: 'gigaboiz',
		handle: 'GIGABOIZ',
		realName: 'Isharth Rastogi',
		initials: 'GB',
		role: 'Founder & Architect',
		note: 'Created SYNC, led product direction, real-time calling, admin systems, and visual identity.',
		accent: '#facc15',
		accentSoft: 'rgba(250, 204, 21, 0.14)',
		icon: CrownIcon,
		featured: true,
	},
	{
		id: 'mentalist',
		handle: 'Mentalist',
		realName: 'Aariz Khan',
		initials: 'MK',
		role: 'Core Team',
		note: 'Core contributor keeping SYNC sharp, tested, and ready for the community.',
		accent: '#38bdf8',
		accentSoft: 'rgba(56, 189, 248, 0.14)',
		icon: ShieldCheckIcon,
	},
	{
		id: 'indresh',
		handle: 'Indresh Maurya',
		initials: 'IM',
		role: 'Core Team',
		note: 'Essential voice and builder behind the experience that brings friends together on SYNC.',
		accent: '#4ade80',
		accentSoft: 'rgba(74, 222, 128, 0.14)',
		icon: LightningIcon,
	},
	{
		id: 'denji',
		handle: 'Denji',
		realName: 'Ishika Swarnakar',
		initials: 'DS',
		role: 'Core Team',
		note: 'Creative energy and community spark shaping the feel and personality of SYNC.',
		accent: '#f472b6',
		accentSoft: 'rgba(244, 114, 182, 0.14)',
		icon: PaletteIcon,
	},
];

const CreditsTab: React.FC = () => {
	return (
		<SettingsTabContainer data-flx="user.credits-tab.container">
			<SettingsTabContent data-flx="user.credits-tab.content">
				<div className={styles.wrapper}>
					<header className={styles.hero}>
						<div className={styles.heroGlow} aria-hidden="true" />
						<div className={styles.heroContent}>
							<div className={styles.heroEyebrow}>
								<SparkleIcon size={14} weight="fill" />
								<span>GIGABOIZ / GIGA LLC</span>
							</div>
							<h2 className={styles.heroTitle}>The Crew Behind SYNC</h2>
							<p className={styles.heroSubtitle}>
								Built independently for fast, fearless conversations, voice calls, stickers, and real community.
							</p>
							<div className={styles.heroBadges}>
								<span className={styles.pill}>app.synchat.cv</span>
								<span className={styles.pillAlt}>SYNC V2</span>
								<span className={styles.pillOutline}>4 Creators</span>
							</div>
						</div>
						<div className={styles.heroStickerWrap} aria-hidden="true">
							<img
								src="/static/stickers/syncia-yay.png"
								alt=""
								className={styles.heroSticker}
								draggable={false}
							/>
						</div>
					</header>

					<section className={styles.grid} aria-label="SYNC credits">
						{CREDIT_MEMBERS.map((member, index) => {
							const RoleIcon = member.icon;
							return (
								<article
									key={member.id}
									className={`${styles.card} ${member.featured ? styles.cardFeatured : ''}`}
									style={
										{
											'--credit-accent': member.accent,
											'--credit-accent-soft': member.accentSoft,
											'--credit-index': index,
										} as React.CSSProperties
									}
								>
									<div className={styles.cardAccentBar} aria-hidden="true" />
									<div className={styles.cardTop}>
										<div className={styles.monogram} aria-hidden="true">
											<span>{member.initials}</span>
										</div>
										<div className={styles.roleTag}>
											<RoleIcon size={13} weight="fill" />
											<span>{member.role}</span>
										</div>
									</div>
									<div className={styles.identity}>
										<h3 className={styles.handle}>{member.handle}</h3>
										{member.realName ? <span className={styles.realName}>({member.realName})</span> : null}
									</div>
									<p className={styles.note}>{member.note}</p>
									<div className={styles.cardFooter}>
										<span className={styles.indexStamp}>0{index + 1}</span>
										<span className={styles.signatureLine} aria-hidden="true" />
									</div>
								</article>
							);
						})}
					</section>

					<footer className={styles.footer}>
						<div className={styles.footerLeft}>
							<img
								src="/static/stickers/syncia-wave.png"
								alt=""
								className={styles.footerSticker}
								draggable={false}
							/>
							<div>
								<div className={styles.footerTitle}>Thank you for using SYNC</div>
								<div className={styles.footerMeta}>
									Crafted by GIGABOIZ (Isharth Rastogi) and team. Every message, call, and sticker counts.
								</div>
							</div>
						</div>
						<a href="mailto:teamgigaboiz@gmail.com" className={styles.contactBtn}>
							<EnvelopeSimpleIcon size={16} weight="bold" />
							<span>teamgigaboiz@gmail.com</span>
						</a>
					</footer>
				</div>
			</SettingsTabContent>
		</SettingsTabContainer>
	);
};

export default CreditsTab;
