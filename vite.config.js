import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import { platformPlugin } from './server/vitePlugin.js';

export default defineConfig(({ mode }) => ({
  plugins: [react(), platformPlugin()],
  server: {
    port: 5173,
    open: true, // opens http://localhost:5173 (camera works on localhost)
    host: loadEnv(mode, process.cwd(), 'EXPIRYGUARD_').EXPIRYGUARD_LAN === '1',
  },
}));
