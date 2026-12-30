// SPDX-License-Identifier: AGPL-3.0-or-later

const {contextBridge, ipcRenderer} = require('electron');

contextBridge.exposeInMainWorld('syncBoot', {
	getSnapshot: () => ipcRenderer.invoke('sync:boot-get-snapshot'),
	onStatus: (callback) => {
		if (typeof callback !== 'function') return () => {};
		const listener = (_event, payload) => callback(payload);
		ipcRenderer.on('sync:boot-status', listener);
		return () => ipcRenderer.removeListener('sync:boot-status', listener);
	},
	skip: () => ipcRenderer.send('sync:boot-action', {action: 'skip'}),
	safeMode: () => ipcRenderer.send('sync:boot-action', {action: 'safe-mode'}),
	retry: () => ipcRenderer.send('sync:boot-action', {action: 'retry'}),
	cancel: () => ipcRenderer.send('sync:boot-action', {action: 'cancel'}),
});
