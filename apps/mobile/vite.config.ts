import { fileURLToPath } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { iconChunks } from '../../packages/ui/icon-chunks.ts';

const host = process.env.TAURI_DEV_HOST || '127.0.0.1';

export default defineConfig({
  publicDir: fileURLToPath(new URL('../../packages/ui/public', import.meta.url)),
  plugins: [react(), tailwindcss()],
  server: {
    host,
    port: 43122,
    strictPort: true,
    hmr: process.env.TAURI_DEV_HOST ? { protocol: 'ws', host, clientPort: 43122 } : undefined,
    watch: { ignored: ['**/src-tauri/**'] },
  },
  build: { target: 'es2022', rolldownOptions: { output: { codeSplitting: iconChunks } } },
  clearScreen: false,
});
