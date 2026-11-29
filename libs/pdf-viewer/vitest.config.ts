import { defineConfig, mergeConfig } from 'vitest/config';
import { browserTest } from '@lib/config/vitest/browser';

export default defineConfig(
  mergeConfig(browserTest(), {
    // Pre-bundle PDF.js and its worker up front, so Vite does not reload the page mid-run when it first meets them.
    optimizeDeps: { include: ['pdfjs-dist', 'pdfjs-dist/build/pdf.worker.min.mjs'] },
  }),
);
