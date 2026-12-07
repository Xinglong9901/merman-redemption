import { defineConfig } from 'vite';
import { sites } from '@openai/sites-vite-plugin';
import { existsSync } from 'node:fs';

export default defineConfig({
  base: './',
  plugins: existsSync(new URL('./.openai/hosting.json', import.meta.url)) ? [sites()] : [],
  server: {
    host: '0.0.0.0',
  },
  preview: {
    host: '0.0.0.0',
  },
  build: {
    target: 'es2022',
  },
});
