import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { copyFileSync, existsSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';

function copyOfflineWorkersPlugin() {
  return {
    name: 'copy-offline-workers',
    closeBundle() {
      const outDir = resolve('dist/webview');
      mkdirSync(outDir, { recursive: true });

      const pdfCandidates = [
        resolve('node_modules/pdfjs-dist/build/pdf.worker.min.mjs'),
        resolve('node_modules/pdfjs-dist/build/pdf.worker.mjs'),
      ];
      const pdfSrc = pdfCandidates.find((p) => existsSync(p));
      if (pdfSrc) {
        copyFileSync(pdfSrc, resolve(outDir, 'pdf.worker.min.mjs'));
      }

      const sqlWasmSrc = resolve('node_modules/sql.js/dist/sql-wasm.wasm');
      if (existsSync(sqlWasmSrc)) {
        copyFileSync(sqlWasmSrc, resolve(outDir, 'sql-wasm.wasm'));
      }
    },
  };
}

export default defineConfig({
  root: resolve(__dirname, 'src/webview'),
  base: './',
  plugins: [react(), copyOfflineWorkersPlugin()],
  build: {
    outDir: resolve(__dirname, 'dist/webview'),
    emptyOutDir: true,
    sourcemap: false,
    rollupOptions: {
      input: resolve(__dirname, 'src/webview/index.html'),
      output: {
        entryFileNames: 'assets/main.js',
        chunkFileNames: 'assets/chunk-[name]-[hash].js',
        assetFileNames: 'assets/[name]-[hash][extname]',
      },
    },
  },
});
