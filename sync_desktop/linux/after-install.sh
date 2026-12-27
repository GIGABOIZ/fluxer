#!/usr/bin/env sh
# SPDX-License-Identifier: AGPL-3.0-or-later
set -e

if [ -f "/opt/SYNC/resources/bin/sync" ]; then
	chmod 755 "/opt/SYNC/resources/bin/sync"
	ln -sf "/opt/SYNC/resources/bin/sync" /usr/local/bin/sync
fi

if command -v update-desktop-database >/dev/null 2>&1; then
	update-desktop-database -q /usr/share/applications || true
fi
