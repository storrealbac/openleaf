import { defineConfig } from 'vitest/config';
import { nodeTest } from './vitest/node.js';

export default defineConfig(nodeTest());
