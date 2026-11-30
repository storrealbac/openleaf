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
  build: {
    rolldownOptions: {
      treeshake: {
        // The history's merge view reaches the editor's chunk through @lib/editor's index, which
        // re-exports DiffView beside LatexEditor: its modules build CodeMirror themes and markers
        // at the top level, so the bundler would keep them (and their imports) wherever the index
        // is imported. They change nothing when evaluated, so they are marked side-effect free:
        // they then land in the history's own chunk (apps/web/CODE-SPLITTING.md). No module is
        // split or copied by this; a module still exists once, in one chunk. Unmatched modules
        // keep the default.
        moduleSideEffects: [
          { test: /libs[\\/]editor[\\/]src[\\/](DiffView\.tsx|diff-view[\\/])/, sideEffects: false },
          // The component kit is imported through its index (`import { Button } from '@lib/ui'`).
          // Its modules only define components, so they are marked side-effect free: a page then
          // carries the components it uses, not the whole kit (measured on the landing page: the
          // command palette's and the toasts' libraries were in its first load). Its style sheet
          // is a .css file and is not matched.
          { test: /libs[\\/]ui[\\/]src[\\/].*\.tsx?$/, sideEffects: false },
        ],
      },
    },
  },
  // 5200 is the organizer's dev server; PORT lets an agent run its own (5202).
  server: { port: Number(process.env['PORT'] ?? 5200), strictPort: true },
  preview: { port: 5201, strictPort: true },
});
