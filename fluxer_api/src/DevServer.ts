// SPDX-License-Identifier: AGPL-3.0-or-later

import './SyncEnvSetup';
import http from 'node:http';
import {getRequestListener} from '@hono/node-server';
import {Logger} from '@app/api/Logger';
import {attachSyncGatewayServer} from '@app/SyncGatewayServer';
import {getSyncRuntime} from '@app/SyncRuntime';

async function startDevServer(): Promise<void> {
	const runtime = getSyncRuntime();
	await runtime.ensureReady();

	const requestListener = getRequestListener((request, env) => runtime.handleHttpRequest(request, env));
	const server = http.createServer((req, res) => {
		void requestListener(req, res);
	});

	attachSyncGatewayServer({server, runtime});

	const port = Number(process.env.PORT) || 3000;
	server.listen(port, '0.0.0.0', () => {
		const msg = `[SYNC] Fluxer API listening on http://0.0.0.0:${port}`;
		console.log(msg);
		Logger.info({port}, msg);
	});

	const handleShutdown = () => {
		void runtime
			.shutdown()
			.catch(() => {})
			.finally(() => {
				server.close(() => process.exit(0));
			});
	};
	process.once('SIGINT', handleShutdown);
	process.once('SIGTERM', handleShutdown);
}

void startDevServer().catch((error) => {
	Logger.error({error}, 'Failed to start SYNC development server');
	process.exit(1);
});
