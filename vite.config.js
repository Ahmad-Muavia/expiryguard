import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { sqlServerPlugin } from './server/sqlServerPlugin.js';

export default defineConfig({
  plugins: [react(), sqlServerPlugin()],
  server: {
    port: 5173,
    open: true, // opens http://localhost:5173 (camera works on localhost)
  },
});
