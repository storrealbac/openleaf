import { defineConfig } from 'vitest/config';
import { nodeTest } from '@lib/config/vitest/node';

// The app's own unit tests (Node). Screens are tested end to end (tests/e2e). This config does not load the React Router plugin.
export default defineConfig(nodeTest({ include: ['app/**/*.test.{ts,tsx}', 'test/**/*.test.{ts,tsx}'] }));
