import { createHash } from 'node:crypto';
import { copyFileSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

let out = 'dist';
const whereTo = { name: 'where-to', configResolved(c) { out = c.build.outDir; } };

// GitHub Pages has no server-side routing: a copy of index.html as 404.html makes /admin work there.
const spaFallback = {
  name: 'spa-404',
  closeBundle() {
    copyFileSync(resolve(out, 'index.html'), resolve(out, '404.html'));
  },
};

// sw.js opens the site without a connection. It lists the files of this very build, so it is written after it.
const serviceWorker = {
  name: 'service-worker',
  closeBundle() {
    const code = readdirSync(resolve(out, 'assets')).filter((f) => /\.(js|css)$/.test(f)).map((f) => `assets/${f}`);
    const files = ['./', 'data/counts.json', 'manifest.webmanifest', 'icon-192.png', ...code];
    const template = readFileSync(resolve('sw.template.js'), 'utf8');
    const version = createHash('sha256').update(template).update(readFileSync(resolve(out, 'index.html')))
      .update(readFileSync(resolve(out, 'data/counts.json'))).digest('hex').slice(0, 12);
    writeFileSync(resolve(out, 'sw.js'), template.replace('__VERSION__', version).replace('__FILES__', JSON.stringify(files)));
  },
};

// On GitHub Pages the site lives at /PolitDS_map/. Locally (npm run dev) it is served from /.
export default defineConfig(({ command, isPreview }) => ({
  plugins: [react(), whereTo, spaFallback, serviceWorker],
  base: command === 'build' || isPreview ? (process.env.VITE_BASE ?? '/PolitDS_map/') : '/',
  build: { chunkSizeWarningLimit: 1500 },
}));
