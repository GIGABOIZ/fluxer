// SPDX-License-Identifier: AGPL-3.0-or-later

import type {Room} from 'livekit-client';
import {action, makeObservable, observable, observableRef} from 'mobx';

export interface VoiceActiveConnectionSnapshot {
	room: Room | null;
	guildId: string | null;
	channelId: string | null;
	connectionId: string | null;
	connecting: boolean;
	connected: boolean;
	localDisconnectReason: string | null;
}

class VoiceActiveRoomStore {
	room: Room | null = null;
	guildId: string | null = null;
	channelId: string | null = null;
	connectionId: string | null = null;
	connecting = false;
	connected = false;
	localDisconnectReason: string | null = null;

	constructor() {
		makeObservable(this, {
			room: observableRef,
			guildId: observable,
			channelId: observable,
			connectionId: observable,
			connecting: observable,
			connected: observable,
			localDisconnectReason: observable,
			setRoom: action,
			setConnectionState: action,
		});
	}

	setRoom(room: Room | null): void {
		this.room = room;
	}

	setConnectionState(snapshot: VoiceActiveConnectionSnapshot): void {
		this.room = snapshot.room;
		this.guildId = snapshot.guildId;
		this.channelId = snapshot.channelId;
		this.connectionId = snapshot.connectionId;
		this.connecting = snapshot.connecting;
		this.connected = snapshot.connected;
		this.localDisconnectReason = snapshot.localDisconnectReason;
	}
}

export default new VoiceActiveRoomStore();
