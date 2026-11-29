// Runs in Node before the browser tests: serves infra/texlive's built asset
// site on port 5191, a different origin from the test page, as production
// serves TeX assets from a file bucket on another host. The folder comes from
// TEX_ASSETS_DIR (default: infra/texlive/vendor/site, built by
// `pnpm --filter @infra/texlive prepare-assets`). It is only read.
import { existsSync } from 'node:fs';
import { assetsRoot, startAssetServer } from '../scripts/asset-server.mjs';

let close: (() => Promise<void>) | null = null;

export async function setup(): Promise<void> {
  const root = assetsRoot();
  if (!existsSync(`${root}/manifest.json`)) {
    throw new Error(
      `no TeX assets at ${root} (manifest.json missing). Build them with ` +
        '`pnpm --filter @infra/texlive prepare-assets`, or point TEX_ASSETS_DIR at a built site.',
    );
  }
  const server = await startAssetServer({ port: 5191, root });
  close = server.close;
}

export async function teardown(): Promise<void> {
  await close?.();
}
