// SPDX-License-Identifier: AGPL-3.0-or-later

import {Routes} from '@app/app/Routes';
import {rootRoute} from '@app/app/router/routes/RootRoutes';
import {createNamedLoadableComponent} from '@app/features/platform/components/loadable/LoadableComponent';
import {createRoute} from '@app/features/platform/components/router/RouterBuilder';

const SyncControlPanel = createNamedLoadableComponent<Record<string, unknown>>({
	displayName: 'SyncControlPanel',
	load: async () => (await import('@app/features/admin/SyncControlPanel')).SyncControlPanel,
});

export const adminRoute = createRoute({
	getParentRoute: () => rootRoute,
	id: 'admin',
	path: Routes.ADMIN,
	preload: SyncControlPanel.preload,
	component: () => <SyncControlPanel data-flx="app.router.admin-routes.sync-control-panel" />,
});

