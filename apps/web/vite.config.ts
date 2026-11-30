import { reactRouter } from '@react-router/dev/vite';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'vite';
import { mathOptimizeDeps } from '@lib/math/optimize-deps';

export default defineConfig({
  plugins: [tailwindcss(), reactRouter()],
  // The engine and PDF.js workers are ES modules that import other modules.
  worker: { format: 'es' },
  // PDF.js's worker build is found only after a page using it has loaded; optimizing
  // it then reloads the page mid-session on a cold cache. It ships as ES modules.
  optimizeDeps: {
    exclude: ['pdfjs-dist'],
    // MathJax (@lib/math) is imported only when a formula is first drawn, and its font ranges later
    // still. Found up front instead, its modules are bundled in one run: one copy of the font class
    // that the dynamic font files register on, and no page reload when the first formula appears.
    include: mathOptimizeDeps('@lib/math'),
  },
  // 5200 is the organizer's dev server; PORT lets an agent run its own (5202).
  server: { port: Number(process.env['PORT'] ?? 5200), strictPort: true },
  preview: { port: 5201, strictPort: true },
});
