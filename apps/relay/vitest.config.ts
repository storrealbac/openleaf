// Tests run inside the Workers runtime (workerd, through Miniflare) with the Worker and its
// Durable Object loaded from wrangler.jsonc. Nothing reaches Cloudflare.
// https://developers.cloudflare.com/workers/testing/vitest-integration/write-your-first-test/
// "Using WebSockets with Durable Objects is not supported with per-file storage isolation",
// hence one worker and no isolation:
// https://developers.cloudflare.com/workers/testing/vitest-integration/known-issues/
import { cloudflareTest } from '@cloudflare/vitest-plugin';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [cloudflareTest({ wrangler: { configPath: './wrangler.jsonc' } })],
  test: {
    include: ['test/**/*.test.ts'],
    maxWorkers: 1,
    isolate: false,
  },
});
