// SPDX-License-Identifier: AGPL-3.0-or-later

import styles from '@app/features/app/components/dialogs/Modals.module.css';
import {createNamedLoadableComponent} from '@app/features/platform/components/loadable/LoadableComponent';
import MediaViewer from '@app/features/ui/state/MediaViewer';
import Modal from '@app/features/ui/state/Modal';
import UserProfileMobile from '@app/features/user/state/UserProfileMobile';
import {observer} from 'mobx-react-lite';
import {useEffect, useState} from 'react';

const MediaViewerModal = createNamedLoadableComponent<Record<string, never>>({
	displayName: 'MediaViewerModal',
	load: async () => (await import('@app/features/messaging/components/modals/MediaViewerModal')).MediaViewerModal,
});
const UserProfileMobileSheet = createNamedLoadableComponent<Record<string, never>>({
	displayName: 'UserProfileMobileSheet',
	load: async () =>
		(await import('@app/features/user/components/modals/UserProfileMobileSheet')).UserProfileMobileSheet,
});
const ModalStack = createNamedLoadableComponent<{ownerDocument?: Document}>({
	displayName: 'ModalStack',
	load: async () => (await import('@app/features/app/components/dialogs/ModalStack')).ModalStack,
});

export const Modals = observer(() => {
	const mediaViewerOpen = MediaViewer.isOpen;
	const profileMobileOpen = UserProfileMobile.isOpen;
	const hasModals = Modal.getOrderedModals(document).length > 0;
	const [mediaViewerLoaded, setMediaViewerLoaded] = useState(mediaViewerOpen);
	const [profileMobileLoaded, setProfileMobileLoaded] = useState(profileMobileOpen);
	const [modalStackLoaded, setModalStackLoaded] = useState(hasModals);
	useEffect(() => {
		if (mediaViewerOpen) setMediaViewerLoaded(true);
	}, [mediaViewerOpen]);
	useEffect(() => {
		if (profileMobileOpen) setProfileMobileLoaded(true);
	}, [profileMobileOpen]);
	useEffect(() => {
		if (hasModals) setModalStackLoaded(true);
	}, [hasModals]);
	return (
		<div className={styles.modals} data-overlay-pass-through="true" data-flx="app.modals.modals">
			{mediaViewerLoaded || mediaViewerOpen ? <MediaViewerModal data-flx="app.modals.media-viewer-modal" /> : null}
			{profileMobileLoaded || profileMobileOpen ? (
				<UserProfileMobileSheet data-flx="app.modals.user-profile-mobile-sheet" />
			) : null}
			{modalStackLoaded || hasModals ? <ModalStack data-flx="app.modals.modal-stack" /> : null}
		</div>
	);
});
