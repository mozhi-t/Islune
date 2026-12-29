import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { iconChunks } from '../../packages/ui/icon-chunks.ts';

export default defineConfig({
  publicDir: fileURLToPath(new URL('../../packages/ui/public', import.meta.url)),
  plugins: [react(), tailwindcss()],
  optimizeDeps: {
    entries: ['index.html', 'src/pages/**/*.tsx'],
    include: ['@islune/ui > qrcode.react', 'jsqr'],
  },
  server: { port: 1590, strictPort: true, watch: { ignored: ['**/src-tauri/**'] } },
  clearScreen: false,
  build: {
    target: 'es2022',
    chunkSizeWarningLimit: 1800,
    rolldownOptions: { output: { codeSplitting: iconChunks } },
  },
});
