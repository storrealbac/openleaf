import { existsSync } from 'node:fs';
import { assetsRoot, startAssetServer } from '../scripts/asset-server.mjs';

let close: (() => Promise<void>) | null = null;

export async function setup(): Promise<void> {
  const root = assetsRoot();
  if (!existsSync(`${root}/manifest.json`)) {
    throw new Error(
      `no TeX assets at ${root} (manifest.json missing). Build them with ` +
        '`bun run prepare-assets` in infra/texlive, or point TEX_ASSETS_DIR at a built site.',
    );
  }
  const server = await startAssetServer({ port: 5191, root });
  close = server.close;
}

export async function teardown(): Promise<void> {
  await close?.();
}
