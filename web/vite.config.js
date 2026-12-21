import { copyFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// GitHub Pages has no server-side routing: a copy of index.html as 404.html makes /admin work there.
const spaFallback = {
  name: 'spa-404',
  closeBundle() {
    copyFileSync(resolve('dist/index.html'), resolve('dist/404.html'));
  },
};

// On GitHub Pages the site lives at /PolitDS_map/. Locally (npm run dev) it is served from /.
export default defineConfig(({ command, isPreview }) => ({
  plugins: [react(), spaFallback],
  base: command === 'build' || isPreview ? (process.env.VITE_BASE ?? '/PolitDS_map/') : '/',
  build: { chunkSizeWarningLimit: 1500 },
}));
