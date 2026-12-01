import { afterEach, describe, expect, it } from 'vitest';
import type { CompilerPort } from '@core/application';
import { createBusytexCompiler, DEFAULT_PREFETCH, type TexAssetManifest } from '../src/index';
import { TreeClient } from '../src/tree-client';
import { ASSETS, clearTexCache, files, resetServerLog, serverLog } from './support';

const TIMEOUT = 180_000;
const HELLO = '\\documentclass{article}\n\\begin{document}\nHello, world.\n\\end{document}\n';
const NOT_READ = 'tex/latex/booktabs/booktabs.sty';

let compiler: CompilerPort | null = null;
afterEach(() => {
  compiler?.dispose();
  compiler = null;
});

describe('default prefetch', () => {
  it('was generated from the asset build under test (rerun `bun run default-prefetch` in libs/compiler-busytex if not)', async () => {
    const manifest = (await (await fetch(`${ASSETS}manifest.json`)).json()) as TexAssetManifest;
    expect(DEFAULT_PREFETCH.version).toBe(manifest.version);
    for (const engine of ['pdflatex', 'xelatex', 'lualatex'] as const) {
      expect(DEFAULT_PREFETCH.engines[engine].length).toBeGreaterThan(0);
    }
  });

  for (const engine of ['pdflatex', 'xelatex', 'lualatex'] as const) {
    it(
      `${engine} hello world in a fresh profile makes at most 3 one-at-a-time tree fetches`,
      async () => {
        await clearTexCache();
        compiler = createBusytexCompiler({ assetsBaseUrl: ASSETS, defaultPrefetch: { [engine]: [...DEFAULT_PREFETCH.engines[engine], NOT_READ] } });
        await compiler.warmUp();
        const r = await compiler.run({ tool: engine, mainFile: 'main.tex', files: files({ 'main.tex': HELLO }) });
        expect(r.exitCode, r.log).toBe(0);
        expect(r.treeFetches).toBeLessThanOrEqual(3);
        expect(r.fetchedTexFiles).not.toContain(NOT_READ);
        expect(r.fetchedTexFiles.length).toBeGreaterThan(0);
      },
      TIMEOUT,
    );
  }

  it(
    'stale entries (not in the index, or gone from the tree) do not break a compile',
    async () => {
      await clearTexCache();
      compiler = createBusytexCompiler({
        assetsBaseUrl: ASSETS,
        defaultPrefetch: { pdflatex: ['tex/latex/no-such-package/no-such.sty', 'not a path', ...DEFAULT_PREFETCH.engines.pdflatex] },
      });
      const r = await compiler.run({ tool: 'pdflatex', mainFile: 'main.tex', files: files({ 'main.tex': HELLO }) });
      expect(r.exitCode, r.log).toBe(0);
      expect(r.fetchedTexFiles).not.toContain('tex/latex/no-such-package/no-such.sty');
    },
    TIMEOUT,
  );
});

describe('TreeClient optional prefetch', () => {
  it('ignores entries the tree no longer has and keeps the ones it fetched', async () => {
    const manifest = (await (await fetch(`${ASSETS}manifest.json`)).json()) as TexAssetManifest;
    const texmfBase = new URL(manifest.texmf, ASSETS).href;
    const tree = new TreeClient({ texmfBase, version: 'test-optional-prefetch' }, () => null);
    const indexText = 'tex/latex/base\tarticle.cls\ntex/latex/gone\tgone.sty\n';
    const url = URL.createObjectURL(new Blob([indexText]));
    await tree.loadIndex(url);
    URL.revokeObjectURL(url);
    tree.beginRun();
    await resetServerLog();
    await tree.prefetchOptional(['tex/latex/gone/gone.sty', 'tex/latex/base/article.cls', 'not/in/index.sty']);
    expect(tree.lookup('article.cls', 26, 'pdflatex')).toMatchObject({ kind: 'file' });
    expect(tree.networkFetches).toBe(0);
    expect(tree.failure).toBeNull();
    expect(tree.used).toEqual(['tex/latex/base/article.cls']);
    await tree.prefetchOptional(['tex/latex/gone/gone.sty', 'tex/latex/base/article.cls']);
    const requests = (await serverLog()).map((r) => r.path);
    expect(requests.filter((p) => p.endsWith('/gone.sty'))).toHaveLength(1);
    expect(requests.filter((p) => p.endsWith('/article.cls'))).toHaveLength(1);
    await caches.delete('texlive-files:test-optional-prefetch');
  });
});
