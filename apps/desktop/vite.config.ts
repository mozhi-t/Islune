import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { cpSync, existsSync, mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

const require = createRequire(import.meta.url);
export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
    {
      name: 'offline-whiteboard-fonts',
      buildStart() {
        const root = path.dirname(require.resolve('@excalidraw/excalidraw'));
        const fonts = path.join(root, 'fonts');
        if (existsSync(fonts)) {
          mkdirSync('public/excalidraw', { recursive: true });
          cpSync(fonts, 'public/excalidraw/fonts', { recursive: true });
        }
      },
    },
  ],
  optimizeDeps: { entries: ['index.html', 'src/pages/**/*.tsx'] },
  server: { port: 1590, strictPort: true, watch: { ignored: ['**/src-tauri/**'] } },
  clearScreen: false,
  build: { target: 'es2022', chunkSizeWarningLimit: 1800 },
});
