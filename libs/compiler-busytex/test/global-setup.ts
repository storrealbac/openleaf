// Runs in Node before the browser tests: builds vendor/assets/ when it is missing
// (scripts/dev-assets.mjs, from ~/.cache/texwasm-spikes/) and serves it on port
// 5191, a different origin from the test page, as production serves TeX assets
// from a file bucket on another host.
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { DEFAULT_ROOT, startAssetServer } from '../scripts/asset-server.mjs';

let close: (() => Promise<void>) | null = null;

export async function setup(): Promise<void> {
  if (!existsSync(`${DEFAULT_ROOT}/manifest.json`)) {
    execFileSync(process.execPath, [fileURLToPath(new URL('../scripts/dev-assets.mjs', import.meta.url))], { stdio: 'inherit' });
  }
  const server = await startAssetServer({ port: 5191 });
  close = server.close;
}

export async function teardown(): Promise<void> {
  await close?.();
}
