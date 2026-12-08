// SPDX-License-Identifier: AGPL-3.0-or-later

interface KeybindSuspendHost {
	suspend(): void;
	resume(): void;
}

let pendingManualSuspendCount = 0;
let activeHost: KeybindSuspendHost | null = null;

export function registerKeybindSuspendHost(host: KeybindSuspendHost): void {
	activeHost = host;
	while (pendingManualSuspendCount > 0) {
		pendingManualSuspendCount -= 1;
		host.suspend();
	}
}

export function suspendKeybinds(): void {
	if (activeHost) {
		activeHost.suspend();
		return;
	}
	pendingManualSuspendCount += 1;
}

export function resumeKeybinds(): void {
	if (activeHost) {
		activeHost.resume();
		return;
	}
	pendingManualSuspendCount = Math.max(0, pendingManualSuspendCount - 1);
}
