// Generates src/default-prefetch.json: per engine, the tree files a hello-world
// document reads in a fresh profile, recorded through this adapter against the
// asset site the tests serve (TEX_ASSETS_DIR), under that site's manifest
// version. Run after every asset build:
//   cd libs/compiler-busytex && bun run default-prefetch
// test/default-prefetch.test.ts fails while the file's version differs from the
// served manifest's.
import { it } from 'vitest';
import { commands } from 'vitest/browser';
import type { DefaultPrefetch, TexAssetManifest } from '../src/index';
import { createBusytexCompiler } from '../src/index';
import { ASSETS, clearTexCache, files } from '../test/support';

const HELLO = '\\documentclass{article}\n\\begin{document}\nHello, world.\n\\end{document}\n';
const ENGINES = ['pdflatex', 'xelatex', 'lualatex'] as const;

it('records the tree files hello world reads on each engine', async () => {
  const manifest = (await (await fetch(`${ASSETS}manifest.json`)).json()) as TexAssetManifest;
  const engines = { pdflatex: [] as string[], xelatex: [] as string[], lualatex: [] as string[] };
  for (const engine of ENGINES) {
    await clearTexCache();
    const compiler = createBusytexCompiler({ assetsBaseUrl: ASSETS, defaultPrefetch: false });
    try {
      const r = await compiler.run({ tool: engine, mainFile: 'main.tex', files: files({ 'main.tex': HELLO }) });
      if (r.exitCode !== 0) throw new Error(`${engine} hello world failed:\n${r.log}`);
      engines[engine] = [...r.fetchedTexFiles].sort();
    } finally {
      compiler.dispose();
    }
  }
  await clearTexCache();
  const out: DefaultPrefetch = { version: manifest.version, engines };
  await commands.writeFile('src/default-prefetch.json', `${JSON.stringify(out, null, 2)}\n`);
}, 600_000);
