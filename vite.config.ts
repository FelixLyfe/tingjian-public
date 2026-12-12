import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { resolve } from 'node:path';

export default defineConfig({
  root: 'src',
  plugins: [react(), tailwindcss()],
  resolve: { alias: { '@': resolve('src') } },
  server: { fs: { strict: true, allow: [resolve('src'), resolve('shared'), resolve('node_modules')] }, proxy: { '^/api/': 'http://127.0.0.1:4174' } },
  build: { outDir: '../dist/web', emptyOutDir: true },
});
