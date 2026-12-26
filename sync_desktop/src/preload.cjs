// SPDX-License-Identifier: AGPL-3.0-or-later

const {contextBridge, ipcRenderer} = require('electron');

// Enable Ctrl + Mouse Wheel Up/Down zoom inside SYNC Desktop (matches browser zoom UX)
if (typeof window !== 'undefined') {
	window.addEventListener(
		'wheel',
		(event) => {
			if (!event.ctrlKey && !event.metaKey) return;
			if (event.deltaY === 0) return;
			event.preventDefault();
			const step = event.deltaY < 0 ? 0.1 : -0.1;
			void ipcRenderer.invoke('sync:step-zoom', step);
		},
		{passive: false},
	);
}

contextBridge.exposeInMainWorld('syncDesktop', {
	isDesktop: true,
	platform: process.platform,
	getSettings: () => ipcRenderer.invoke('sync:get-settings'),
	updateSettings: (patch) => ipcRenderer.invoke('sync:update-settings', patch),
	getDisplayInfo: () => ipcRenderer.invoke('sync:get-display-info'),
	getZoom: () => ipcRenderer.invoke('sync:get-zoom'),
	setZoom: (factor) => ipcRenderer.invoke('sync:set-zoom', factor),
	stepZoom: (delta) => ipcRenderer.invoke('sync:step-zoom', delta),
	isWindowActive: () => ipcRenderer.invoke('sync:is-window-active'),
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
	onWindowVisibility: (cb) => {
		const listener = (_e, payload) => cb(payload);
		ipcRenderer.on('sync:window-visibility', listener);
		return () => ipcRenderer.removeListener('sync:window-visibility', listener);
	},
});
