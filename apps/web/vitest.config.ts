import { defineConfig } from 'vitest/config';
import { nodeTest } from '@lib/config/vitest/node';

export default defineConfig(nodeTest({ include: ['app/**/*.test.{ts,tsx}', 'test/**/*.test.{ts,tsx}'] }));
