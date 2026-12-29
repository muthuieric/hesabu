import react from '@vitejs/plugin-react';
import { defineConfig, loadEnv } from 'vite';
import { translate } from './translate';
// In development the web app runs on 5173 and passes /api calls to the API, on the PORT in api/.env (4000 if unset).
const apiPort = loadEnv('', '../api', 'PORT').PORT || '4000';
export default defineConfig({
  plugins: [translate(), react()],
  build: { assetsInlineLimit: 0 }, // nothing is built into the page itself, so the browser may refuse anything that is
  server: { port: 5173, proxy: { '/api': `http://localhost:${apiPort}` } },
});
