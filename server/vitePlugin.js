// `npm run dev` and `npm run preview` serve the API of server/api.js next to the pages. Without
// SQLSERVER_HOST in .env.local there is no API, and the app runs in browser-only mode.
import { loadEnv } from 'vite';
import { createPlatform } from './platform.js';

export function platformPlugin() {
  let platform = null;
  const install = (server) => {
    if (!platform) return;
    server.middlewares.use(platform.handler);
    platform.start();
    server.httpServer?.on('close', () => platform.stop());
  };
  return {
    name: 'expiryguard-platform',
    configResolved(config) {
      if (config.command === 'build') return;
      const env = loadEnv(config.mode, config.root, ['SQLSERVER_', 'EXPIRYGUARD_']);
      if (env.SQLSERVER_HOST) platform = createPlatform(env);
    },
    configureServer: install,
    configurePreviewServer: install,
  };
}
