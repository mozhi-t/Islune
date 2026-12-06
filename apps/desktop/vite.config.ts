import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  publicDir: false,
  plugins: [react(), tailwindcss()],
  optimizeDeps: { entries: ['index.html', 'src/pages/**/*.tsx'] },
  server: { port: 1590, strictPort: true, watch: { ignored: ['**/src-tauri/**'] } },
  clearScreen: false,
  build: { target: 'es2022', chunkSizeWarningLimit: 1800 },
});
