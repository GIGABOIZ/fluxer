// SPDX-License-Identifier: AGPL-3.0-or-later

const fs = require('node:fs');
const path = require('node:path');
const {
	app,
	BrowserWindow,
	Menu,
	Notification,
	Tray,
	globalShortcut,
	ipcMain,
	nativeImage,
	session,
	shell,
} = require('electron');

const APP_NAME = 'SYNC';
const DEFAULT_APP_URL = process.env.SYNC_DESKTOP_URL || 'https://app.synchat.cv/channels/@me';
const ALLOWED_HOSTS = new Set(['app.synchat.cv', 'synchat.cv', 'localhost', '127.0.0.1']);
const PROTOCOL = 'sync';
const SETTINGS_FILE = () => path.join(app.getPath('userData'), 'sync-desktop-settings.json');
const ICON_PATH = path.join(__dirname, '..', 'build', 'icon.ico');
const TRAY_ICON_PATH = path.join(__dirname, '..', 'build', 'tray.png');

const DEFAULT_SETTINGS = {
	minimizeToTray: true,
	launchOnStartup: false,
	notificationsEnabled: true,
	soundEnabled: true,
	windowBounds: {width: 1280, height: 800},
	maximized: false,
};

let mainWindow = null;
let incomingCallWindow = null;
let tray = null;
let isQuitting = false;
let settings = {...DEFAULT_SETTINGS};
const recentNotificationIds = new Map();

function loadSettings() {
	try {
		const raw = JSON.parse(fs.readFileSync(SETTINGS_FILE(), 'utf8'));
		settings = {
			...DEFAULT_SETTINGS,
			...raw,
			windowBounds: {
				...DEFAULT_SETTINGS.windowBounds,
				...(raw && typeof raw.windowBounds === 'object' ? raw.windowBounds : {}),
			},
		};
	} catch {
		settings = {...DEFAULT_SETTINGS};
	}
}

function saveSettings() {
	try {
		fs.mkdirSync(path.dirname(SETTINGS_FILE()), {recursive: true});
		fs.writeFileSync(SETTINGS_FILE(), JSON.stringify(settings, null, 2), 'utf8');
	} catch {
		// Best-effort settings save
	}
}

function isAllowedAppUrl(rawUrl) {
	try {
		const parsed = new URL(rawUrl);
		return (parsed.protocol === 'https:' || parsed.protocol === 'http:') && ALLOWED_HOSTS.has(parsed.hostname.toLowerCase());
	} catch {
		return false;
	}
}

function focusMainWindow(navigatePath) {
	if (!mainWindow || mainWindow.isDestroyed()) {
		createMainWindow();
	}
	if (mainWindow.isMinimized()) mainWindow.restore();
	if (!mainWindow.isVisible()) mainWindow.show();
	mainWindow.focus();
	if (navigatePath && typeof navigatePath === 'string' && navigatePath.startsWith('/')) {
		const target = new URL(navigatePath, DEFAULT_APP_URL).href;
		if (isAllowedAppUrl(target)) {
			void mainWindow.loadURL(target);
		}
	}
}

function dismissIncomingCallWindow() {
	if (incomingCallWindow && !incomingCallWindow.isDestroyed()) {
		incomingCallWindow.close();
	}
	incomingCallWindow = null;
}

function showIncomingCallAlert(payload) {
	if (!payload || !payload.channelId) return;
	dismissIncomingCallWindow();
	const callerName = String(payload.callerName || 'Incoming call').slice(0, 64);
	const channelId = String(payload.channelId);

	if (Notification.isSupported() && settings.notificationsEnabled) {
		const n = new Notification({
			title: `${callerName} — Incoming SYNC Call`,
			body: 'Click to answer or decline.',
			icon: ICON_PATH,
			urgency: 'critical',
			silent: !settings.soundEnabled,
		});
		n.on('click', () => {
			dismissIncomingCallWindow();
			focusMainWindow(`/channels/@me/${encodeURIComponent(channelId)}`);
		});
		n.show();
	}

	incomingCallWindow = new BrowserWindow({
		width: 340,
		height: 185,
		frame: false,
		alwaysOnTop: true,
		resizable: false,
		skipTaskbar: false,
		backgroundColor: '#050507',
		icon: ICON_PATH,
		webPreferences: {
			preload: path.join(__dirname, 'preload.cjs'),
			contextIsolation: true,
			nodeIntegration: false,
			sandbox: true,
		},
	});

	const safeName = callerName.replace(/[<>&"']/g, (c) => ({'<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&#39;'})[c]);
	const html = `<!doctype html><html><head><meta charset="utf-8"><style>
body{margin:0;background:#050507;color:#fff;font-family:'Segoe UI',system-ui,sans-serif;border:2px solid #FFE600;border-radius:12px;height:100vh;box-sizing:border-box;display:flex;flex-direction:column;justify-content:space-between;padding:16px;-webkit-app-region:drag;user-select:none}
.top{display:flex;align-items:center;gap:12px}.tag{font-size:10px;font-weight:800;letter-spacing:.1em;color:#FFE600;text-transform:uppercase}.name{font-size:18px;font-weight:800;margin-top:2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:260px}
.btns{display:grid;grid-template-columns:1fr 1fr;gap:10px;-webkit-app-region:no-drag}
button{border:none;border-radius:8px;padding:10px;font-size:13px;font-weight:800;cursor:pointer}
.accept{background:#FFE600;color:#000}.decline{background:#2a1518;color:#ff8f99;border:1px solid #ff4d5a}
</style></head><body>
<div class="top"><div><div class="tag">Incoming SYNC Call</div><div class="name">${safeName}</div></div></div>
<div class="btns"><button class="decline" onclick="window.syncDesktop.respondCall('${channelId}','decline')">Decline</button><button class="accept" onclick="window.syncDesktop.respondCall('${channelId}','accept')">Accept</button></div>
</body></html>`;
	void incomingCallWindow.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
	incomingCallWindow.on('closed', () => {
		incomingCallWindow = null;
	});
}

function buildTrayMenu() {
	if (!tray) return;
	const menu = Menu.buildFromTemplate([
		{label: 'Open SYNC', click: () => focusMainWindow()},
		{type: 'separator'},
		{
			label: 'Minimize to tray on close',
			type: 'checkbox',
			checked: settings.minimizeToTray,
			click: (item) => {
				settings.minimizeToTray = item.checked;
				saveSettings();
			},
		},
		{
			label: 'Launch on Windows startup',
			type: 'checkbox',
			checked: settings.launchOnStartup,
			click: (item) => {
				settings.launchOnStartup = item.checked;
				app.setLoginItemSettings({openAtLogin: item.checked});
				saveSettings();
			},
		},
		{
			label: 'Desktop notifications',
			type: 'checkbox',
			checked: settings.notificationsEnabled,
			click: (item) => {
				settings.notificationsEnabled = item.checked;
				saveSettings();
			},
		},
		{type: 'separator'},
		{
			label: 'Quit SYNC',
			click: () => {
				isQuitting = true;
				dismissIncomingCallWindow();
				app.quit();
			},
		},
	]);
	tray.setContextMenu(menu);
}

function createTray() {
	if (tray) return;
	const icon = fs.existsSync(TRAY_ICON_PATH)
		? nativeImage.createFromPath(TRAY_ICON_PATH).resize({width: 16, height: 16})
		: nativeImage.createFromPath(ICON_PATH);
	tray = new Tray(icon);
	tray.setToolTip('SYNC');
	tray.on('click', () => focusMainWindow());
	tray.on('double-click', () => focusMainWindow());
	buildTrayMenu();
}

function createMainWindow() {
	const syncSession = session.fromPartition('persist:sync');

	// Scoped permission handling for mic, camera, screen share, and notifications on SYNC origins only
	syncSession.setPermissionRequestHandler((webContents, permission, callback) => {
		const url = webContents.getURL();
		const allowed =
			isAllowedAppUrl(url) &&
			(permission === 'media' ||
				permission === 'notifications' ||
				permission === 'fullscreen' ||
				permission === 'clipboard-read' ||
				permission === 'clipboard-sanitized-write' ||
				permission === 'display-capture');
		callback(allowed);
	});

	mainWindow = new BrowserWindow({
		title: APP_NAME,
		width: Math.max(800, settings.windowBounds.width || 1280),
		height: Math.max(600, settings.windowBounds.height || 800),
		minWidth: 800,
		minHeight: 600,
		backgroundColor: '#000000',
		icon: ICON_PATH,
		autoHideMenuBar: true,
		show: false,
		titleBarStyle: 'default',
		webPreferences: {
			partition: 'persist:sync',
			preload: path.join(__dirname, 'preload.cjs'),
			contextIsolation: true,
			nodeIntegration: false,
			sandbox: true,
			spellcheck: true,
		},
	});

	if (settings.maximized) {
		mainWindow.maximize();
	}

	mainWindow.once('ready-to-show', () => {
		if (mainWindow && !mainWindow.isDestroyed()) {
			mainWindow.show();
		}
	});

	mainWindow.on('close', (event) => {
		if (!isQuitting && settings.minimizeToTray) {
			event.preventDefault();
			mainWindow.hide();
			return;
		}
		if (mainWindow && !mainWindow.isDestroyed()) {
			settings.maximized = mainWindow.isMaximized();
			if (!settings.maximized) {
				const b = mainWindow.getBounds();
				settings.windowBounds = {width: b.width, height: b.height};
			}
			saveSettings();
		}
	});

	mainWindow.on('closed', () => {
		mainWindow = null;
	});

	mainWindow.webContents.setWindowOpenHandler(({url}) => {
		if (isAllowedAppUrl(url)) {
			return {action: 'allow'};
		}
		if (/^https?:\/\//i.test(url)) {
			void shell.openExternal(url);
		}
		return {action: 'deny'};
	});

	mainWindow.webContents.on('will-navigate', (event, url) => {
		if (!isAllowedAppUrl(url) && /^https?:\/\//i.test(url)) {
			event.preventDefault();
			void shell.openExternal(url);
		}
	});

	void mainWindow.loadURL(DEFAULT_APP_URL);
}

// Single-instance lock
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
	app.quit();
} else {
	app.setAppUserModelId('cv.synchat.desktop');
	if (!app.isDefaultProtocolClient(PROTOCOL)) {
		app.setAsDefaultProtocolClient(PROTOCOL);
	}

	app.on('second-instance', (_event, argv) => {
		const deepLink = argv.find((arg) => arg.startsWith(`${PROTOCOL}://`));
		if (deepLink) {
			try {
				const u = new URL(deepLink);
				focusMainWindow(`${u.pathname}${u.search}`);
				return;
			} catch {
				// Ignore invalid deep link
			}
		}
		focusMainWindow();
	});

	app.whenReady().then(() => {
		loadSettings();
		app.setLoginItemSettings({openAtLogin: settings.launchOnStartup});
		createMainWindow();
		createTray();

		globalShortcut.register('F11', () => {
			if (mainWindow && mainWindow.isFocused()) {
				mainWindow.setFullScreen(!mainWindow.isFullScreen());
			}
		});

		ipcMain.handle('sync:get-settings', () => ({...settings}));
		ipcMain.handle('sync:update-settings', (_e, patch) => {
			if (patch && typeof patch === 'object') {
				if (typeof patch.minimizeToTray === 'boolean') settings.minimizeToTray = patch.minimizeToTray;
				if (typeof patch.launchOnStartup === 'boolean') {
					settings.launchOnStartup = patch.launchOnStartup;
					app.setLoginItemSettings({openAtLogin: patch.launchOnStartup});
				}
				if (typeof patch.notificationsEnabled === 'boolean') settings.notificationsEnabled = patch.notificationsEnabled;
				if (typeof patch.soundEnabled === 'boolean') settings.soundEnabled = patch.soundEnabled;
				saveSettings();
				buildTrayMenu();
			}
			return {...settings};
		});

		ipcMain.on('sync:notify', (_e, payload) => {
			if (!settings.notificationsEnabled || !Notification.isSupported() || !payload) return;
			const dedupeId = payload.id ? String(payload.id) : null;
			const now = Date.now();
			if (dedupeId) {
				const prev = recentNotificationIds.get(dedupeId);
				if (prev && now - prev < 10_000) return;
				recentNotificationIds.set(dedupeId, now);
				if (recentNotificationIds.size > 200) {
					const oldest = recentNotificationIds.keys().next();
					if (!oldest.done) recentNotificationIds.delete(oldest.value);
				}
			}
			const n = new Notification({
				title: String(payload.title || 'SYNC').slice(0, 100),
				body: String(payload.body || '').slice(0, 240),
				icon: ICON_PATH,
				silent: !settings.soundEnabled || Boolean(payload.silent),
			});
			n.on('click', () => focusMainWindow(payload.path));
			n.show();
		});

		ipcMain.on('sync:incoming-call', (_e, payload) => showIncomingCallAlert(payload));
		ipcMain.on('sync:dismiss-call', () => dismissIncomingCallWindow());
		ipcMain.on('sync:call-response', (_e, payload) => {
			dismissIncomingCallWindow();
			if (payload && payload.action === 'accept' && payload.channelId) {
				focusMainWindow(`/channels/@me/${encodeURIComponent(String(payload.channelId))}`);
			}
			if (mainWindow && !mainWindow.isDestroyed()) {
				mainWindow.webContents.send('sync:call-action', payload);
			}
		});
		ipcMain.on('sync:window-control', (_e, action) => {
			if (!mainWindow || mainWindow.isDestroyed()) return;
			if (action === 'minimize') mainWindow.minimize();
			else if (action === 'maximize') mainWindow.isMaximized() ? mainWindow.unmaximize() : mainWindow.maximize();
			else if (action === 'close') mainWindow.close();
		});
	});

	app.on('before-quit', () => {
		isQuitting = true;
		globalShortcut.unregisterAll();
		dismissIncomingCallWindow();
	});

	app.on('window-all-closed', () => {
		if (process.platform !== 'darwin' && !settings.minimizeToTray) {
			app.quit();
		}
	});
}
