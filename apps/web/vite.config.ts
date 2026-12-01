import { reactRouter } from '@react-router/dev/vite';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig, type Plugin, type ResolvedConfig } from 'vite';
import { mathOptimizeDeps } from '@lib/math/optimize-deps';
import { buildConfigErrors } from './app/config.ts';

function configCheck(): Plugin {
  let resolved: ResolvedConfig | null = null;
  return {
    name: 'openleaf:config-check',
    configResolved(config) {
      resolved = config;
    },
    buildStart() {
      if (!resolved) return;
      const errors = buildConfigErrors(resolved.env, resolved.command);
      if (errors.length > 0) throw new Error(`The app's configuration is not valid (apps/web/README.md, infra/release/env.md):\n${errors.map(String).join('\n')}`);
    },
  };
}

export default defineConfig({
  plugins: [configCheck(), tailwindcss(), reactRouter()],
  worker: { format: 'es' },
  optimizeDeps: {
    exclude: ['pdfjs-dist'],
    include: mathOptimizeDeps('@lib/math'),
  },
  build: {
    rolldownOptions: {
      treeshake: {
        moduleSideEffects: [
          { test: /libs[\\/]editor[\\/]src[\\/](DiffView\.tsx|diff-view[\\/])/, sideEffects: false },
          { test: /libs[\\/]ui[\\/]src[\\/].*\.tsx?$/, sideEffects: false },
        ],
      },
    },
  },
  server: { port: Number(process.env['PORT'] ?? 5200), strictPort: true },
  preview: { port: 5201, strictPort: true },
});
