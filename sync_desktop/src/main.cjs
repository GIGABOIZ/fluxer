// SPDX-License-Identifier: AGPL-3.0-or-later

const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
const {
	app,
	BrowserWindow,
	Menu,
	Notification,
	Tray,
	desktopCapturer,
	globalShortcut,
	ipcMain,
	nativeImage,
	screen,
	session,
	shell,
} = require('electron');

// Hardware-accelerated GPU compositing & persistent disk cache (syncs naturally to 60/120/144/165/240Hz VSync)
app.commandLine.appendSwitch('enable-gpu-rasterization');
app.commandLine.appendSwitch('enable-zero-copy');
app.commandLine.appendSwitch('enable-smooth-scrolling');
app.commandLine.appendSwitch('enable-features', 'CanvasOopRasterization,HardwareMediaKeyHandling');
app.commandLine.appendSwitch('disk-cache-size', String(256 * 1024 * 1024));

const APP_NAME = 'SYNC';
const DEFAULT_APP_URL = process.env.SYNC_DESKTOP_URL || 'https://app.synchat.cv/channels/@me';

function parseCliArgs(argv) {
	const out = {
		help: false,
		version: false,
		minimized: false,
		devtools: false,
		resetZoom: false,
		clearCache: false,
		bootMode: null,
		openPath: null,
		url: null,
	};
	for (let i = 0; i < argv.length; i++) {
		const raw = String(argv[i] || '');
		if (raw === '--help' || raw === '-h') out.help = true;
		else if (raw === '--version' || raw === '-v') out.version = true;
		else if (raw === '--minimized' || raw === '--hidden' || raw === '-m') out.minimized = true;
		else if (raw === '--devtools') out.devtools = true;
		else if (raw === '--reset-zoom') out.resetZoom = true;
		else if (raw === '--clear-cache') out.clearCache = true;
		else if (raw === '--boot-mode' && argv[i + 1]) out.bootMode = String(argv[++i]);
		else if (raw.startsWith('--boot-mode=')) out.bootMode = raw.slice('--boot-mode='.length);
		else if (raw === '--open' && argv[i + 1]) out.openPath = String(argv[++i]);
		else if (raw.startsWith('--open=')) out.openPath = raw.slice('--open='.length);
		else if (raw === '--url' && argv[i + 1]) out.url = String(argv[++i]);
		else if (raw.startsWith('--url=')) out.url = raw.slice('--url='.length);
		else if (raw.startsWith('sync://')) out.url = raw;
	}
	return out;
}

const cliArgs = parseCliArgs(process.argv.slice(app.isPackaged ? 1 : 2));
if (cliArgs.help) {
	process.stdout.write(
		[
			'SYNC Desktop CLI',
			'',
			'Usage: sync [options] [sync://path]',
			'',
			'Options:',
			'  -h, --help         Show this help message and exit',
			'  -v, --version      Show SYNC Desktop version and exit',
			'  -m, --minimized    Start minimized in the system tray',
			'  --open <path>      Open a SYNC route (e.g. /channels/@me)',
			'  --url <url>        Open an allowed SYNC URL or sync:// deep link',
			'  --reset-zoom       Reset window zoom to 100%',
			'  --clear-cache      Clear cached HTTP assets on launch',
			'  --boot-mode <m>    Boot UI mode: client-shell (default) or app-skeleton',
			'  --devtools         Open Developer Tools on launch',
			'',
		].join('\n'),
	);
	process.exit(0);
}
if (cliArgs.version) {
	process.stdout.write(`SYNC Desktop v${app.getVersion()}\n`);
	process.exit(0);
}

const APP_ORIGIN = (() => {
	try {
		return new URL(DEFAULT_APP_URL).origin;
	} catch {
		return 'https://app.synchat.cv';
	}
})();
const ALLOWED_HOSTS = new Set(['app.synchat.cv', 'synchat.cv', 'localhost', '127.0.0.1']);
const PROTOCOL = 'sync';
const SETTINGS_FILE = () => path.join(app.getPath('userData'), 'sync-desktop-settings.json');
const ICON_ICO_PATH = path.join(__dirname, '..', 'build', 'icon.ico');
const ICON_PNG_PATH = path.join(__dirname, '..', 'build', 'icon.png');
const ICON_PATH = process.platform === 'win32' && fs.existsSync(ICON_ICO_PATH) ? ICON_ICO_PATH : ICON_PNG_PATH;
const TRAY_ICON_PATH = path.join(__dirname, '..', 'build', 'tray.png');
const LINUX_AUTOSTART_FILE = () =>
	path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'autostart', 'sync.desktop');

function setAutostartEnabled(enabled) {
	if (process.platform === 'linux') {
		try {
			const file = LINUX_AUTOSTART_FILE();
			if (enabled) {
				fs.mkdirSync(path.dirname(file), {recursive: true});
				const execPath = process.execPath.replace(/"/g, '\\"');
				const desktopEntry = [
					'[Desktop Entry]',
					'Type=Application',
					'Name=SYNC',
					`Exec="${execPath}" --minimized`,
					'Terminal=false',
					'Hidden=false',
					'X-GNOME-Autostart-enabled=true',
					'',
				].join('\n');
				fs.writeFileSync(file, desktopEntry, 'utf8');
			} else if (fs.existsSync(file)) {
				fs.unlinkSync(file);
			}
		} catch {
			// Best-effort Linux autostart toggle
		}
		return;
	}
	try {
		app.setLoginItemSettings({openAtLogin: Boolean(enabled)});
	} catch {
		// Ignore unsupported OS login item errors
	}
}

function getSafeWindowBounds(saved) {
	const fallback = {width: 1280, height: 800};
	const w = Math.max(800, Number(saved?.width) || fallback.width);
	const h = Math.max(600, Number(saved?.height) || fallback.height);
	const x = Number.isFinite(saved?.x) ? Number(saved.x) : undefined;
	const y = Number.isFinite(saved?.y) ? Number(saved.y) : undefined;
	if (x === undefined || y === undefined) {
		return {width: w, height: h};
	}
	try {
		const visible = screen.getAllDisplays().some((d) => {
			const area = d.workArea;
			return x + 120 > area.x && x < area.x + area.width - 80 && y + 60 > area.y && y < area.y + area.height - 60;
		});
		if (visible) return {x, y, width: w, height: h};
	} catch {
		// Fallback to centered bounds
	}
	return {width: w, height: h};
}

const DEFAULT_SETTINGS = {
	minimizeToTray: true,
	launchOnStartup: false,
	notificationsEnabled: true,
	soundEnabled: true,
	bootMode: 'client-shell',
	zoomFactor: 1.0,
	windowBounds: {width: 1280, height: 800},
	maximized: false,
};

function normalizeBootMode(raw) {
	return raw === 'app-skeleton' ? 'app-skeleton' : 'client-shell';
}

function resolveBootMode() {
	if (cliArgs.bootMode) return normalizeBootMode(cliArgs.bootMode.trim().toLowerCase());
	if (process.env.SYNC_BOOT_MODE) return normalizeBootMode(process.env.SYNC_BOOT_MODE.trim().toLowerCase());
	return normalizeBootMode(settings.bootMode);
}

function clampZoom(value) {
	const n = Number(value);
	if (!Number.isFinite(n)) return 1.0;
	return Math.round(Math.max(0.5, Math.min(2.5, n)) * 100) / 100;
}

function applyZoom(nextFactor) {
	const clamped = clampZoom(nextFactor);
	settings.zoomFactor = clamped;
	saveSettings();
	if (mainWindow && !mainWindow.isDestroyed()) {
		try {
			mainWindow.webContents.setZoomFactor(clamped);
		} catch {
			// Ignore transient load error
		}
	}
	return clamped;
}

let mainWindow = null;
let splashWindow = null;
let incomingCallWindow = null;
let pendingIncomingCall = null;
let tray = null;
let isQuitting = false;
let isInActiveCall = false;
let splashSlowTimer = null;
let splashSafetyTimer = null;
let didRevealMain = false;
let didAttemptRenderRecovery = false;
let activeStartUrl = DEFAULT_APP_URL;
let settings = {...DEFAULT_SETTINGS};
let bootState = {
	mode: 'client-shell',
	version: app.getVersion(),
	stage: 'init-window',
	state: 'running',
	telemetry: false,
	endpoint: 'LOCAL',
	message: 'Initializing window shell…',
};
const recentNotificationIds = new Map();

function extractDeepLinkPath(rawUrl) {
	if (!rawUrl || typeof rawUrl !== 'string') return null;
	if (!rawUrl.startsWith(`${PROTOCOL}://`)) return null;
	try {
		const u = new URL(rawUrl);
		const host = u.hostname && u.hostname !== '-' ? `/${u.hostname}` : '';
		const pathname = u.pathname && u.pathname !== '/' ? u.pathname : '';
		const full = `${host}${pathname}${u.search}` || '/channels/@me';
		return full.startsWith('/') ? full : `/${full}`;
	} catch {
		return null;
	}
}

function getRealDisplayInfo() {
	try {
		const primary = screen.getPrimaryDisplay();
		const all = screen.getAllDisplays().map((d) => ({
			id: d.id,
			width: d.bounds.width,
			height: d.bounds.height,
			scaleFactor: d.scaleFactor,
			displayFrequency: Math.round((d.displayFrequency || 60) * 100) / 100,
		}));
		return {
			primaryRefreshRate: Math.round((primary.displayFrequency || 60) * 100) / 100,
			scaleFactor: primary.scaleFactor,
			width: primary.bounds.width,
			height: primary.bounds.height,
			displays: all,
		};
	} catch {
		return {primaryRefreshRate: 60, scaleFactor: 1, width: 1280, height: 800, displays: []};
	}
}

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
		return (
			(parsed.protocol === 'https:' || parsed.protocol === 'http:') &&
			ALLOWED_HOSTS.has(parsed.hostname.toLowerCase())
		);
	} catch {
		return false;
	}
}

function clearSplashTimers() {
	if (splashSlowTimer) {
		clearTimeout(splashSlowTimer);
		splashSlowTimer = null;
	}
	if (splashSafetyTimer) {
		clearTimeout(splashSafetyTimer);
		splashSafetyTimer = null;
	}
}

function scheduleBootTimeouts() {
	clearSplashTimers();
	splashSlowTimer = setTimeout(() => {
		if (!splashWindow || splashWindow.isDestroyed() || didRevealMain) return;
		emitBootStage('connect-gateway', 'Slow gateway — still connecting or Skip to open', {
			state: 'slow',
			telemetry: true,
			endpoint: APP_ORIGIN.replace(/^https?:\/\//, ''),
		});
	}, 4500);
	splashSafetyTimer = setTimeout(() => {
		if (didRevealMain) return;
		closeSplashAndRevealMain();
	}, 8500);
}

function closeSplashAndRevealMain() {
	clearSplashTimers();
	didRevealMain = true;
	if (mainWindow && !mainWindow.isDestroyed()) {
		if (settings.maximized && !mainWindow.isMaximized()) {
			mainWindow.maximize();
		}
		if (!mainWindow.isVisible()) {
			mainWindow.show();
		}
		mainWindow.focus();
	}
	if (splashWindow && !splashWindow.isDestroyed()) {
		splashWindow.destroy();
	}
	splashWindow = null;
}

function emitBootStage(stage, message, extras = {}) {
	bootState = {
		...bootState,
		mode: resolveBootMode(),
		version: app.getVersion(),
		stage,
		message: String(message),
		state: extras.state || 'running',
		telemetry: Boolean(extras.telemetry ?? stage === 'connect-gateway'),
		endpoint: extras.endpoint || (stage === 'connect-gateway' ? APP_ORIGIN.replace(/^https?:\/\//, '') : 'LOCAL'),
	};
	if (splashWindow && !splashWindow.isDestroyed()) {
		try {
			splashWindow.webContents.send('sync:boot-status', bootState);
		} catch {
			// Ignore while splash document initializes
		}
	}
}

function createSplashWindow() {
	if (splashWindow && !splashWindow.isDestroyed()) return;
	didRevealMain = false;
	const mode = resolveBootMode();
	const isSkeleton = mode === 'app-skeleton';
	bootState = {
		mode,
		version: app.getVersion(),
		stage: 'init-window',
		state: 'running',
		telemetry: false,
		endpoint: 'LOCAL',
		message: isSkeleton ? 'Initializing workspace shell…' : 'Initializing window shell…',
	};

	splashWindow = new BrowserWindow({
		width: isSkeleton ? 1040 : 420,
		height: isSkeleton ? 660 : 212,
		frame: false,
		transparent: false,
		hasShadow: false,
		thickFrame: false,
		resizable: false,
		maximizable: false,
		minimizable: false,
		center: true,
		show: false,
		backgroundColor: '#000000',
		icon: ICON_PATH,
		skipTaskbar: false,
		title: 'SYNC',
		webPreferences: {
			preload: path.join(__dirname, 'splash-preload.cjs'),
			contextIsolation: true,
			nodeIntegration: false,
			sandbox: true,
		},
	});

	const splashFile = path.join(__dirname, 'splash.html');
	void splashWindow.loadFile(splashFile, {
		query: {mode, version: app.getVersion()},
	});
	splashWindow.once('ready-to-show', () => {
		if (splashWindow && !splashWindow.isDestroyed() && !didRevealMain) {
			splashWindow.show();
			emitBootStage(bootState.stage, bootState.message, {
				state: bootState.state,
				telemetry: bootState.telemetry,
				endpoint: bootState.endpoint,
			});
		}
	});
	splashWindow.on('closed', () => {
		clearSplashTimers();
		splashWindow = null;
	});

	scheduleBootTimeouts();
}

function showOfflineErrorPage(errorDesc) {
	if (!mainWindow || mainWindow.isDestroyed()) return;
	const safeDesc = String(errorDesc || 'Could not reach app.synchat.cv').replace(
		/[<>&"']/g,
		(c) => ({'<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&#39;'})[c],
	);
	const html = `<!doctype html><html><head><meta charset="utf-8"><style>
*{box-sizing:border-box}
body{margin:0;height:100vh;background:#000000;color:#FFFFFF;font-family:ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif;display:flex;align-items:center;justify-content:center}
.box{max-width:440px;width:calc(100% - 32px);padding:26px 28px;border:2px solid #FFFFFF;border-top:4px solid #FFE600;background:#000000}
.tag{font-family:ui-monospace,Consolas,monospace;font-size:10px;letter-spacing:.1em;color:#FFE600;text-transform:uppercase;margin:0 0 8px}
h1{margin:0 0 10px;font-size:20px;font-weight:900;letter-spacing:.08em;text-transform:uppercase}
p{margin:0 0 20px;color:#A1A1AA;font-size:13px;line-height:1.45;font-family:ui-monospace,Consolas,monospace}
button{appearance:none;border:2px solid #B8FF00;padding:10px 20px;font-size:11px;font-weight:800;letter-spacing:.1em;text-transform:uppercase;background:#B8FF00;color:#000000;cursor:pointer;font-family:ui-monospace,Consolas,monospace}
button:hover{background:#FFE600;border-color:#FFE600}
</style></head><body><div class="box">
<div class="tag">GIGA LLC // SYNC DESKTOP v${app.getVersion()}</div>
<h1>Connection Issue</h1>
<p>${safeDesc}</p>
<button onclick="location.href='${DEFAULT_APP_URL}'">Retry SYNC</button>
</div></body></html>`;
	void mainWindow.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
	closeSplashAndRevealMain();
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

function isMainWindowActive() {
	return Boolean(
		mainWindow &&
			!mainWindow.isDestroyed() &&
			mainWindow.isVisible() &&
			!mainWindow.isMinimized() &&
			mainWindow.isFocused(),
	);
}

function emitWindowVisibility() {
	if (!mainWindow || mainWindow.isDestroyed()) return;
	const active = isMainWindowActive();
	try {
		mainWindow.webContents.send('sync:window-visibility', {active});
	} catch {
		// Ignore while loading
	}
}

function dismissIncomingCallWindow(clearPending = false) {
	if (clearPending) {
		pendingIncomingCall = null;
	}
	if (incomingCallWindow && !incomingCallWindow.isDestroyed()) {
		incomingCallWindow.close();
	}
	incomingCallWindow = null;
}

function openIncomingCallPopupWindow(payload) {
	if (!payload || !payload.channelId) return;
	dismissIncomingCallWindow(false);
	const callerName = String(payload.callerName || 'Incoming call').slice(0, 64);
	const channelId = String(payload.channelId);

	incomingCallWindow = new BrowserWindow({
		width: 348,
		height: 192,
		frame: false,
		transparent: false,
		alwaysOnTop: true,
		resizable: false,
		skipTaskbar: false,
		backgroundColor: '#070709',
		icon: ICON_PATH,
		webPreferences: {
			preload: path.join(__dirname, 'preload.cjs'),
			contextIsolation: true,
			nodeIntegration: false,
			sandbox: true,
		},
	});

	// Load real local HTML file so Electron preload attaches window.syncDesktop reliably (data: URLs break preload IPC)
	const popupFile = path.join(__dirname, 'incoming-call.html');
	void incomingCallWindow.loadFile(popupFile, {
		query: {channelId, callerName},
	});
	incomingCallWindow.setAlwaysOnTop(true, 'screen-saver');
	incomingCallWindow.on('closed', () => {
		incomingCallWindow = null;
	});
}

function showIncomingCallAlert(payload) {
	if (!payload || !payload.channelId) return;
	pendingIncomingCall = {
		channelId: String(payload.channelId),
		callerName: String(payload.callerName || 'Incoming call').slice(0, 64),
	};

	// Never stack the yellow native popup over the focused frosted-glass in-app call card
	if (isMainWindowActive()) {
		dismissIncomingCallWindow(false);
		return;
	}

	if (Notification.isSupported() && settings.notificationsEnabled) {
		const n = new Notification({
			title: `${pendingIncomingCall.callerName} — Incoming SYNC Call`,
			body: 'Click to answer or decline.',
			icon: ICON_PATH,
			urgency: 'critical',
			silent: !settings.soundEnabled,
		});
		n.on('click', () => {
			dismissIncomingCallWindow(false);
			focusMainWindow();
		});
		n.show();
	}

	openIncomingCallPopupWindow(pendingIncomingCall);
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
			label: 'Launch on startup',
			type: 'checkbox',
			checked: settings.launchOnStartup,
			click: (item) => {
				settings.launchOnStartup = item.checked;
				setAutostartEnabled(item.checked);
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
			label: 'Zoom In (Ctrl++)',
			click: () => applyZoom(clampZoom(settings.zoomFactor) + 0.1),
		},
		{
			label: 'Zoom Out (Ctrl+-)',
			click: () => applyZoom(clampZoom(settings.zoomFactor) - 0.1),
		},
		{
			label: 'Reset Zoom (Ctrl+0)',
			click: () => applyZoom(1.0),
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

	// Strip "Electron/x.y.z" from User-Agent so upstream web checks expecting window.electron
	// do not falsely show "Your installation is corrupted" inside standalone SYNC Desktop.
	try {
		const cleanUa = syncSession
			.getUserAgent()
			.replace(/\s*Electron\/[^\s]+/gi, '')
			.replace(/\s*SYNC\/[^\s]+/gi, '');
		syncSession.setUserAgent(`${cleanUa.trim()} SYNCDesktop/${app.getVersion()}`);
	} catch {
		// Best-effort UA cleanup
	}

	// Preconnect TLS sockets so app.synchat.cv starts streaming without wasting idle sockets
	try {
		syncSession.preconnect({url: APP_ORIGIN, numSockets: 3});
	} catch {
		// Older Electron versions may ignore
	}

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

	// Wire screen capture source selection for Windows desktop screen sharing
	if (typeof syncSession.setDisplayMediaRequestHandler === 'function') {
		syncSession.setDisplayMediaRequestHandler(async (_request, callback) => {
			try {
				const sources = await desktopCapturer.getSources({types: ['screen', 'window']});
				if (sources.length === 0) {
					callback({});
					return;
				}
				callback({video: sources[0]});
			} catch {
				callback({});
			}
		});
	}

	const bounds = getSafeWindowBounds(settings.windowBounds);
	mainWindow = new BrowserWindow({
		title: APP_NAME,
		...bounds,
		minWidth: 800,
		minHeight: 600,
		backgroundColor: '#000000',
		icon: ICON_PATH,
		autoHideMenuBar: true,
		show: false,
		titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
		webPreferences: {
			partition: 'persist:sync',
			preload: path.join(__dirname, 'preload.cjs'),
			contextIsolation: true,
			nodeIntegration: false,
			sandbox: true,
			spellcheck: true,
			backgroundThrottling: true,
		},
	});

	if (cliArgs.devtools) {
		mainWindow.webContents.openDevTools({mode: 'detach'});
	}

	mainWindow.webContents.on('did-finish-load', () => {
		try {
			mainWindow.webContents.setZoomFactor(clampZoom(settings.zoomFactor));
		} catch {
			// Ignore
		}
	});

	// Keyboard zoom shortcuts: Ctrl + (+ / =), Ctrl + -, Ctrl + 0 (also numpad)
	mainWindow.webContents.on('before-input-event', (event, input) => {
		if (input.type !== 'keyDown' || !(input.control || input.meta) || input.alt) return;
		const k = input.key;
		if (k === '+' || k === '=' || k === 'Add') {
			event.preventDefault();
			applyZoom(clampZoom(settings.zoomFactor) + 0.1);
		} else if (k === '-' || k === '_' || k === 'Subtract') {
			event.preventDefault();
			applyZoom(clampZoom(settings.zoomFactor) - 0.1);
		} else if (k === '0') {
			event.preventDefault();
			applyZoom(1.0);
		}
	});

	// Enable pinch / Ctrl+wheel zoom range cleanly
	mainWindow.webContents.setVisualZoomLevelLimits(1, 3).catch(() => {});

	mainWindow.webContents.on('dom-ready', () => {
		emitBootStage('mount-ui', 'Mounting interface…', {telemetry: false});
	});

	mainWindow.webContents.once('did-finish-load', () => {
		didAttemptRenderRecovery = false;
		emitBootStage('mount-ui', 'Ready', {state: 'ready', telemetry: false});
		closeSplashAndRevealMain();
	});

	mainWindow.once('ready-to-show', () => {
		emitBootStage('mount-ui', 'Opening SYNC…', {telemetry: false});
		closeSplashAndRevealMain();
	});

	mainWindow.webContents.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
		if (!isMainFrame || errorCode === -3) return;
		if (validatedURL && validatedURL.startsWith('data:')) return;
		emitBootStage('connect-gateway', `Offline / unreachable (${errorCode})`, {
			state: 'error',
			telemetry: false,
		});
		showOfflineErrorPage(`${errorDescription} (code ${errorCode})`);
	});

	mainWindow.webContents.on('render-process-gone', (_event, details) => {
		if (details.reason === 'clean-exit' || isQuitting) return;
		if (!didAttemptRenderRecovery && mainWindow && !mainWindow.isDestroyed()) {
			didAttemptRenderRecovery = true;
			void mainWindow.loadURL(DEFAULT_APP_URL);
		} else {
			showOfflineErrorPage(`Renderer stopped (${details.reason}). Click Retry to restart SYNC.`);
		}
	});

	mainWindow.on('focus', () => {
		dismissIncomingCallWindow(false);
		emitWindowVisibility();
	});
	mainWindow.on('restore', () => {
		dismissIncomingCallWindow(false);
		emitWindowVisibility();
	});
	mainWindow.on('show', () => {
		dismissIncomingCallWindow(false);
		emitWindowVisibility();
	});
	mainWindow.on('blur', () => {
		emitWindowVisibility();
		if (pendingIncomingCall && !isMainWindowActive()) {
			openIncomingCallPopupWindow(pendingIncomingCall);
		}
	});
	mainWindow.on('minimize', () => {
		emitWindowVisibility();
		if (pendingIncomingCall) {
			openIncomingCallPopupWindow(pendingIncomingCall);
		}
	});
	mainWindow.on('hide', () => {
		emitWindowVisibility();
		if (pendingIncomingCall) {
			openIncomingCallPopupWindow(pendingIncomingCall);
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
				settings.windowBounds = {x: b.x, y: b.y, width: b.width, height: b.height};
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

	let startUrl = DEFAULT_APP_URL;
	if (cliArgs.openPath && cliArgs.openPath.startsWith('/')) {
		const candidate = new URL(cliArgs.openPath, DEFAULT_APP_URL).href;
		if (isAllowedAppUrl(candidate)) startUrl = candidate;
	} else if (cliArgs.url) {
		const linkPath = extractDeepLinkPath(cliArgs.url);
		if (linkPath) {
			const candidate = new URL(linkPath, DEFAULT_APP_URL).href;
			if (isAllowedAppUrl(candidate)) startUrl = candidate;
		} else if (isAllowedAppUrl(cliArgs.url)) {
			startUrl = cliArgs.url;
		}
	}

	activeStartUrl = startUrl;

	void (async () => {
		emitBootStage('load-cache', cliArgs.clearCache ? 'Clearing HTTP cache…' : 'Checking local cache…', {
			telemetry: false,
		});
		if (cliArgs.clearCache) {
			try {
				await syncSession.clearCache();
			} catch {
				// Best-effort HTTP cache clear; never wipes auth cookies/storage
			}
		}

		emitBootStage('verify-session', 'Checking local session state…', {telemetry: false});
		try {
			const cookies = await syncSession.cookies.get({url: APP_ORIGIN});
			emitBootStage(
				'verify-session',
				cookies.length > 0 ? 'Session intact — restoring account…' : 'Ready to connect…',
				{telemetry: false},
			);
		} catch {
			// Proceed without modifying session state
		}

		emitBootStage('connect-gateway', 'Connecting to SYNC gateway…', {
			telemetry: true,
			endpoint: APP_ORIGIN.replace(/^https?:\/\//, ''),
		});
		if (mainWindow && !mainWindow.isDestroyed()) {
			void mainWindow.loadURL(startUrl);
		}
	})();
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
		const linkPath = extractDeepLinkPath(deepLink);
		if (linkPath) {
			focusMainWindow(linkPath);
			return;
		}
		focusMainWindow();
	});

	app.whenReady().then(() => {
		loadSettings();
		if (cliArgs.resetZoom) {
			settings.zoomFactor = 1.0;
			saveSettings();
		}
		setAutostartEnabled(settings.launchOnStartup);
		if (!cliArgs.minimized) {
			createSplashWindow();
		}
		createMainWindow();
		createTray();

		if (cliArgs.minimized && mainWindow && !mainWindow.isDestroyed()) {
			mainWindow.hide();
		}

		const coldDeepLink = process.argv.find((arg) => arg.startsWith(`${PROTOCOL}://`));
		const coldPath = extractDeepLinkPath(coldDeepLink);
		if (coldPath && !cliArgs.url && mainWindow && !mainWindow.isDestroyed()) {
			mainWindow.webContents.once('did-finish-load', () => {
				focusMainWindow(coldPath);
			});
		}

		try {
			globalShortcut.register('F11', () => {
				if (mainWindow && mainWindow.isFocused()) {
					mainWindow.setFullScreen(!mainWindow.isFullScreen());
				}
			});
		} catch {
			// Ignore global shortcut conflict
		}

		ipcMain.handle('sync:boot-get-snapshot', () => ({...bootState}));
		ipcMain.on('sync:boot-action', (_e, payload) => {
			const action = payload && typeof payload.action === 'string' ? payload.action : '';
			if (action === 'skip') {
				closeSplashAndRevealMain();
				return;
			}
			if (action === 'cancel') {
				isQuitting = true;
				clearSplashTimers();
				app.quit();
				return;
			}
			if (action === 'retry') {
				scheduleBootTimeouts();
				emitBootStage('connect-gateway', 'Retrying SYNC gateway…', {
					state: 'running',
					telemetry: true,
					endpoint: APP_ORIGIN.replace(/^https?:\/\//, ''),
				});
				if (mainWindow && !mainWindow.isDestroyed()) {
					void mainWindow.loadURL(activeStartUrl);
				}
				return;
			}
			if (action === 'safe-mode') {
				scheduleBootTimeouts();
				emitBootStage('load-cache', 'Safe mode: clearing HTTP cache (session kept)…', {
					state: 'running',
					telemetry: false,
				});
				const syncSession = session.fromPartition('persist:sync');
				void syncSession
					.clearCache()
					.catch(() => {})
					.finally(() => {
						emitBootStage('connect-gateway', 'Reconnecting in safe mode…', {
							state: 'running',
							telemetry: true,
							endpoint: APP_ORIGIN.replace(/^https?:\/\//, ''),
						});
						if (mainWindow && !mainWindow.isDestroyed()) {
							void mainWindow.loadURL(activeStartUrl);
						}
					});
			}
		});
		ipcMain.handle('sync:get-settings', () => ({...settings}));
		ipcMain.handle('sync:get-display-info', () => getRealDisplayInfo());
		ipcMain.handle('sync:step-zoom', (_e, delta) => applyZoom(clampZoom(settings.zoomFactor) + (Number(delta) || 0)));
		ipcMain.handle('sync:set-zoom', (_e, factor) => applyZoom(factor));
		ipcMain.handle('sync:get-zoom', () => clampZoom(settings.zoomFactor));
		ipcMain.handle('sync:is-window-active', () => isMainWindowActive());
		ipcMain.on('sync:call-state', (_e, payload) => {
			const active = Boolean(payload && payload.active);
			const muted = Boolean(payload && payload.muted);
			const label = payload && payload.label ? String(payload.label).slice(0, 48) : '';
			isInActiveCall = active;
			if (mainWindow && !mainWindow.isDestroyed()) {
				// Never throttle audio/realtime loops while a voice call is active
				mainWindow.webContents.setBackgroundThrottling(!isInActiveCall);
			}
			if (tray) {
				tray.setToolTip(
					active ? `SYNC — In Call${label ? ` (${label})` : ''}${muted ? ' [Muted]' : ''}` : 'SYNC',
				);
			}
			dismissIncomingCallWindow(true);
		});
		ipcMain.handle('sync:update-settings', (_e, patch) => {
			if (patch && typeof patch === 'object') {
				if (typeof patch.minimizeToTray === 'boolean') settings.minimizeToTray = patch.minimizeToTray;
				if (typeof patch.launchOnStartup === 'boolean') {
					settings.launchOnStartup = patch.launchOnStartup;
					setAutostartEnabled(patch.launchOnStartup);
				}
				if (typeof patch.notificationsEnabled === 'boolean') settings.notificationsEnabled = patch.notificationsEnabled;
				if (typeof patch.soundEnabled === 'boolean') settings.soundEnabled = patch.soundEnabled;
				if (patch.bootMode === 'client-shell' || patch.bootMode === 'app-skeleton') {
					settings.bootMode = patch.bootMode;
				}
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
		ipcMain.on('sync:dismiss-call', () => dismissIncomingCallWindow(true));
		ipcMain.on('sync:call-response', (_e, payload) => {
			dismissIncomingCallWindow(true);
			// Focus WITHOUT reloading the page so the live renderer handles accept/decline immediately
			if (payload && payload.action === 'accept') {
				focusMainWindow();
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
		clearSplashTimers();
		dismissIncomingCallWindow();
	});

	app.on('activate', () => {
		focusMainWindow();
	});

	app.on('window-all-closed', () => {
		if (process.platform !== 'darwin' && !settings.minimizeToTray) {
			app.quit();
		}
	});
}
