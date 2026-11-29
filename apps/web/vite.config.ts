import { reactRouter } from '@react-router/dev/vite';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [tailwindcss(), reactRouter()],
  // The engine and PDF.js workers are ES modules that import other modules.
  worker: { format: 'es' },
  // PDF.js's worker build is found only after a page using it has loaded; optimizing
  // it then reloads the page mid-session on a cold cache. It ships as ES modules.
  optimizeDeps: { exclude: ['pdfjs-dist'] },
  // 5200 is the organizer's dev server; PORT lets an agent run its own (5202).
  server: { port: Number(process.env['PORT'] ?? 5200), strictPort: true },
  preview: { port: 5201, strictPort: true },
});
