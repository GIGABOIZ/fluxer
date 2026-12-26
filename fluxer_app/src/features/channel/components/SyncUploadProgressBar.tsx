// SPDX-License-Identifier: AGPL-3.0-or-later

import styles from '@app/features/channel/components/SyncUploadProgressBar.module.css';
import MessagingMessages from '@app/features/messaging/state/MessagingMessages';
import {MessageStates} from '@fluxer/constants/src/ChannelConstants';
import {observer} from 'mobx-react-lite';

interface SyncUploadProgressBarProps {
	channelId: string;
}

/**
 * Sleek top-of-chat indeterminate bar shown while optimistic messages or uploads in this
 * channel are awaiting server acknowledgement. Never fabricates percentage values.
 */
export const SyncUploadProgressBar = observer(({channelId}: SyncUploadProgressBarProps) => {
	const cached = MessagingMessages.getCachedMessages(channelId);
	const hasPending = Boolean(cached?.toArray().some((m) => m.state === MessageStates.SENDING));
	if (!hasPending) {
		return null;
	}
	return (
		<div className={styles.track} role="progressbar" aria-label="Sending message" data-flx="channel.sync-upload-bar">
			<div className={styles.bar} />
		</div>
	);
});
