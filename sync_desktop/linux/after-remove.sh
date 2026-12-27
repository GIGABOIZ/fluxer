#!/usr/bin/env sh
# SPDX-License-Identifier: AGPL-3.0-or-later
set -e

if [ -L /usr/local/bin/sync ]; then
	TARGET=$(readlink /usr/local/bin/sync || true)
	if [ "$TARGET" = "/opt/SYNC/resources/bin/sync" ]; then
		rm -f /usr/local/bin/sync
	fi
fi

if command -v update-desktop-database >/dev/null 2>&1; then
	update-desktop-database -q /usr/share/applications || true
fi
