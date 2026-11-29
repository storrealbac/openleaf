// Runs in Node before the browser tests: serves vendor/assets/ on port 5191, a
// different origin from the test page, as production serves TeX assets from a
// file bucket on another host. Build the folder first: node scripts/dev-assets.mjs
import { startAssetServer } from '../scripts/asset-server.mjs';

let close: (() => Promise<void>) | null = null;

export async function setup(): Promise<void> {
  const server = await startAssetServer({ port: 5191 });
  close = server.close;
}

export async function teardown(): Promise<void> {
  await close?.();
}
