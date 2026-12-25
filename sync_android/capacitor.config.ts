import type {CapacitorConfig} from '@capacitor/cli';

const config: CapacitorConfig = {
	appId: 'cv.synchat.app',
	appName: 'SYNC',
	webDir: 'web-shell',
	backgroundColor: '#000000',
	server: {
		url: 'https://app.synchat.cv/channels/@me',
		cleartext: false,
		allowNavigation: ['app.synchat.cv', 'synchat.cv', '*.synchat.cv'],
	},
	android: {
		allowMixedContent: false,
		backgroundColor: '#000000',
		webContentsDebuggingEnabled: false,
	},
	plugins: {
		StatusBar: {
			style: 'DARK',
			backgroundColor: '#000000',
			overlaysWebView: false,
		},
		PushNotifications: {
			presentationOptions: ['badge', 'sound', 'alert'],
		},
	},
};

export default config;
