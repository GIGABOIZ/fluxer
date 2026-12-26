// SPDX-License-Identifier: AGPL-3.0-or-later

const {contextBridge, ipcRenderer} = require('electron');

contextBridge.exposeInMainWorld('syncDesktop', {
	isDesktop: true,
	platform: process.platform,
	getSettings: () => ipcRenderer.invoke('sync:get-settings'),
	updateSettings: (patch) => ipcRenderer.invoke('sync:update-settings', patch),
	getDisplayInfo: () => ipcRenderer.invoke('sync:get-display-info'),
	setCallState: (payload) => ipcRenderer.send('sync:call-state', payload),
	notify: (payload) => ipcRenderer.send('sync:notify', payload),
	showIncomingCall: (payload) => ipcRenderer.send('sync:incoming-call', payload),
	dismissIncomingCall: () => ipcRenderer.send('sync:dismiss-call'),
	respondCall: (channelId, action) => ipcRenderer.send('sync:call-response', {channelId, action}),
	windowControl: (action) => ipcRenderer.send('sync:window-control', action),
	onCallAction: (cb) => {
		const listener = (_e, payload) => cb(payload);
		ipcRenderer.on('sync:call-action', listener);
		return () => ipcRenderer.removeListener('sync:call-action', listener);
	},
});
