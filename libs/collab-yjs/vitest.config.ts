import { defineConfig } from 'vitest/config';
import { browserTest } from '@lib/config/vitest/browser';

export default defineConfig({
  ...browserTest(),
  // Pre-bundle these up front. If Vite discovers them mid-run it reloads the test
  // page and can load two copies of @codemirror/state, which breaks CodeMirror.
  optimizeDeps: {
    include: ['yjs', 'y-codemirror.next', '@codemirror/state', '@codemirror/view'],
  },
});
