import { defineConfig } from 'vitest/config';
import { browserTest } from '@lib/config/vitest/browser';

export default defineConfig({
  ...browserTest(),
  optimizeDeps: {
    include: ['yjs', 'y-codemirror.next', 'y-protocols/awareness', '@codemirror/state', '@codemirror/view'],
  },
});
