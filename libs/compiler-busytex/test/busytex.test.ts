// Adapter behaviour beyond the CompilerPort contract: one tool run per call, the
// tree client (index, persistence, prefetch), network failures and progress.
// Each test that needs a fresh worker disposes the previous one first, so at
// most one engine (about 1.2 GB) is alive at a time.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CompilerNetworkError, type CompilerPort } from '@core/application';
import { createBusytexCompiler, type TexAssetManifest } from '../src/index';
import { ASSETS, block, clearTexCache, cut, files, resetServerLog, serverLog, stall, unblock } from './support';

const TIMEOUT = 180_000;
const TIKZ =
  '\\documentclass{article}\n\\usepackage{tikz}\n\\IfFileExists{no-such-file-in-the-tree.cfg}{}{}\n\\begin{document}\n\\tikz \\draw (0,0) -- (1,1);\n\\end{document}\n';
const BOOKTABS = '\\documentclass{article}\n\\usepackage{booktabs}\n\\begin{document}\n\\begin{tabular}{l}\\toprule a\\\\\\bottomrule\\end{tabular}\n\\end{document}\n';
/** Reads a package from the tree, then never ends: the macro expands to itself. */
const LOOP = '\\documentclass{article}\n\\usepackage{booktabs}\n\\begin{document}\n\\def\\a{\\a}\\a\n\\end{document}\n';
const REF = '\\documentclass{article}\n\\begin{document}\n\\section{A}\\label{a}\nSee \\ref{a}.\n\\end{document}\n';
const CITE = '\\documentclass{article}\n\\begin{document}\nSee \\cite{knuth}.\n\\bibliographystyle{plain}\n\\bibliography{refs}\n\\end{document}\n';
const BIBLATEX = '\\documentclass{article}\n\\usepackage[backend=biber]{biblatex}\n\\addbibresource{refs.bib}\n\\begin{document}\nSee \\cite{knuth}.\n\\printbibliography\n\\end{document}\n';
const BIB = '@book{knuth, author = {Donald E. Knuth}, title = {The TeXbook}, publisher = {Addison-Wesley}, year = {1984}}\n';

let compiler: CompilerPort | null = null;
function fresh(): CompilerPort {
  compiler?.dispose();
  // No default prefetch here: these tests count the requests the run itself makes.
  // test/default-prefetch.test.ts covers the defaults.
  compiler = createBusytexCompiler({ assetsBaseUrl: ASSETS, defaultPrefetch: false });
  return compiler;
}

afterEach(async () => {
  await unblock();
});

describe('one tool run per run() call', () => {
  it(
    'runs the engine once: no rerun for references, no automatic BibTeX',
    async () => {
      const c = fresh();
      const ref = await c.run({ tool: 'pdflatex', mainFile: 'main.tex', files: files({ 'main.tex': REF }) });
      expect(ref.exitCode, ref.log).toBe(0);
      // A second pass would have resolved the reference and dropped this warning.
      expect(ref.log).toContain('There were undefined references');

      const cite = await c.run({ tool: 'pdflatex', mainFile: 'main.tex', files: files({ 'main.tex': CITE, 'refs.bib': BIB }) });
      expect(cite.exitCode, cite.log).toBe(0);
      expect(cite.outputs.has('main.bbl')).toBe(false);
      expect(cite.outputs.has('main.log')).toBe(false); // the log is in `log`, not echoed as a file
    },
    TIMEOUT,
  );

  it(
    'after a run that stopped at an error and wrote no PDF, a good document on the same engine gives a PDF',
    async () => {
      // The compiler contract goes on past its error, to the end of the run. Here TeX stops half way.
      const c = compiler ?? fresh();
      const bad = await c.run({
        tool: 'pdflatex',
        mainFile: 'main.tex',
        files: files({ 'main.tex': '\\documentclass{article}\n\\begin{document}\n\\nosuchcommand\nText after it.\n\\end{document}\n' }),
        options: { haltOnError: true },
      });
      expect(bad.exitCode).not.toBe(0);
      expect(bad.outputs.has('main.pdf')).toBe(false);

      await resetServerLog();
      const good = await c.run({ tool: 'pdflatex', mainFile: 'main.tex', files: files({ 'main.tex': REF }) });
      expect(good.exitCode, good.log).toBe(0);
      expect(new TextDecoder().decode(good.outputs.get('main.pdf')?.subarray(0, 5))).toBe('%PDF-');
      // A new engine in place of the failed one would have been downloaded.
      expect((await serverLog()).filter((r) => r.path.startsWith('/engine/'))).toEqual([]);
    },
    TIMEOUT,
  );
});

describe('tree client', () => {
  it(
    'fetches tikz from the tree in a fresh profile, never asks the server for a file the index lacks',
    async () => {
      compiler?.dispose();
      compiler = null;
      await clearTexCache();
      const c = fresh();
      await c.warmUp();
      await resetServerLog();
      const first = await c.run({ tool: 'pdflatex', mainFile: 'main.tex', files: files({ 'main.tex': TIKZ }) });
      expect(first.exitCode, first.log).toBe(0);
      expect(first.treeFetches).toBeGreaterThan(0);
      expect(first.fetchedTexFiles).toContain('tex/latex/pgf/frontendlayer/tikz.sty');

      const tree = (await serverLog()).filter((r) => r.path.startsWith('/texmf/'));
      expect(tree.length).toBe(first.treeFetches);
      expect(tree.every((r) => r.status === 200)).toBe(true);
      expect(tree.some((r) => r.path.includes('no-such-file-in-the-tree'))).toBe(false);
      // Index misses include the project's own aux files and optional .cfg lookups.
      expect((await serverLog()).filter((r) => r.status === 404)).toEqual([]);

      // Same worker, second run: everything is in memory.
      await resetServerLog();
      const again = await c.run({ tool: 'pdflatex', mainFile: 'main.tex', files: files({ 'main.tex': TIKZ }) });
      expect(again.treeFetches).toBe(0);
      expect(again.fetchedTexFiles.length).toBe(first.fetchedTexFiles.length);
      expect(await serverLog()).toEqual([]);

      // A new worker with an empty cache, given the first run's list as prefetch.
      c.dispose();
      await clearTexCache();
      const p = fresh();
      await p.warmUp();
      await resetServerLog();
      const prefetched = await p.run({
        tool: 'pdflatex',
        mainFile: 'main.tex',
        files: files({ 'main.tex': TIKZ }),
        prefetch: first.fetchedTexFiles,
      });
      expect(prefetched.exitCode, prefetched.log).toBe(0);
      expect(prefetched.treeFetches).toBe(0);
      const prefetchRequests = (await serverLog()).filter((r) => r.path.startsWith('/texmf/'));
      expect(prefetchRequests.length).toBe(first.fetchedTexFiles.length);
    },
    TIMEOUT,
  );

  it(
    'hands files fetched by an earlier worker back to a new one from the persistent cache',
    async () => {
      // The previous test left the tikz files in the Cache API. A new worker is
      // what a page reload gives: the engine's own in-memory cache is gone.
      compiler?.dispose();
      compiler = null;
      const c = fresh();
      await c.warmUp();
      await resetServerLog();
      const run = await c.run({ tool: 'pdflatex', mainFile: 'main.tex', files: files({ 'main.tex': TIKZ }) });
      expect(run.exitCode, run.log).toBe(0);
      expect(run.treeFetches).toBe(0);
      expect(run.fetchedTexFiles).toContain('tex/latex/pgf/frontendlayer/tikz.sty');
      expect((await serverLog()).filter((r) => r.path.startsWith('/texmf/'))).toEqual([]);

      const names = await caches.keys();
      const manifest = (await (await fetch(`${ASSETS}manifest.json`)).json()) as TexAssetManifest;
      expect(names).toContain(`texlive-files:${manifest.version}`);
    },
    TIMEOUT,
  );
});

describe('network failure', () => {
  it(
    'rejects with CompilerNetworkError while the tree is unreachable, then works once it is back',
    async () => {
      const c = compiler ?? fresh();
      await c.warmUp();
      await block('/texmf/');
      const req = { tool: 'pdflatex' as const, mainFile: 'main.tex', files: files({ 'main.tex': BOOKTABS }) };
      await expect(c.run(req)).rejects.toBeInstanceOf(CompilerNetworkError);
      // A blocked prefetch fails the same way.
      await expect(
        c.run({ ...req, prefetch: ['tex/latex/siunitx/siunitx.sty'] }),
      ).rejects.toBeInstanceOf(CompilerNetworkError);
      await unblock();
      const ok = await c.run(req);
      expect(ok.exitCode, ok.log).toBe(0);
      expect(ok.fetchedTexFiles).toContain('tex/latex/booktabs/booktabs.sty');
    },
    TIMEOUT,
  );

  it(
    'rejects warmUp with CompilerNetworkError when the engine cannot be downloaded, and retries cleanly',
    async () => {
      compiler?.dispose();
      compiler = null;
      await block('/engine/');
      const c = fresh();
      await expect(c.warmUp()).rejects.toBeInstanceOf(CompilerNetworkError);
      await unblock();
      await c.warmUp();
      const ok = await c.run({ tool: 'pdflatex', mainFile: 'main.tex', files: files({ 'main.tex': REF }) });
      expect(ok.exitCode, ok.log).toBe(0);
    },
    TIMEOUT,
  );
});

describe('a biber that cannot be downloaded', () => {
  it(
    'rejects the run with CompilerNetworkError, and the same run works once it can',
    async () => {
      const c = fresh();
      const sources = files({ 'main.tex': BIBLATEX, 'refs.bib': BIB });
      const tex = await c.run({ tool: 'pdflatex', mainFile: 'main.tex', files: sources });
      expect(tex.exitCode, tex.log).toBe(0);
      const biber = { tool: 'biber' as const, mainFile: 'main.tex', files: new Map([...sources, ...tex.outputs]) };
      await block('/biber/');
      await expect(c.run(biber)).rejects.toBeInstanceOf(CompilerNetworkError);
      await unblock();
      const ok = await c.run(biber);
      expect(ok.exitCode, ok.log).toBe(0);
      expect(ok.outputs.has('main.bbl')).toBe(true);
    },
    TIMEOUT,
  );
});

describe('an engine download that breaks off half way', () => {
  it.each(['/core/core.data', '/engine/busytex.wasm', '/engine/busytex.js'])(
    '%s: rejects warmUp with CompilerNetworkError, and a retry loads the engine',
    async (path) => {
      compiler?.dispose();
      compiler = null;
      await cut(path);
      const c = fresh();
      await expect(c.warmUp()).rejects.toBeInstanceOf(CompilerNetworkError);
      await unblock();
      await c.warmUp();
      const ok = await c.run({ tool: 'pdflatex', mainFile: 'main.tex', files: files({ 'main.tex': REF }) });
      expect(ok.exitCode, ok.log).toBe(0);
    },
    TIMEOUT,
  );
});

describe('the engine load', () => {
  it(
    'tells the page of its unfinished downloads, and that none is left before it is ready',
    async () => {
      compiler?.dispose();
      compiler = null;
      const told: { type: string; open?: number }[] = [];
      const RealWorker = Worker;
      vi.stubGlobal(
        'Worker',
        class extends RealWorker {
          constructor(url: string | URL, options?: WorkerOptions) {
            super(url, options);
            this.addEventListener('message', (e: MessageEvent<{ type: string; open?: number }>) => told.push(e.data));
          }
        },
      );
      try {
        await fresh().warmUp();
      } finally {
        vi.unstubAllGlobals();
      }
      const ready = told.findIndex((m) => m.type === 'ready');
      const open = told.slice(0, ready).flatMap((m) => (m.type === 'downloads' ? [m.open] : []));
      // The index and the scripts at least, one after the other or at once; the count never goes below none.
      expect(open[0]).toBe(1);
      expect(open.length).toBeGreaterThan(4);
      expect(Math.min(...open.map((n) => n ?? -1))).toBe(0);
      expect(open.at(-1)).toBe(0);
    },
    TIMEOUT,
  );
});

describe('a stalled engine download', () => {
  it(
    'rejects warmUp with CompilerNetworkError after 60 s, and a retry loads the engine',
    async () => {
      compiler?.dispose();
      compiler = null;
      await stall('/engine/busytex.wasm');
      await resetServerLog();
      // Only the page's timers: the worker's downloads run in real time.
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const c = fresh();
      try {
        const warm = c.warmUp().catch((error: unknown) => error);
        await expect.poll(async () => (await serverLog()).some((r) => r.path === '/engine/busytex.wasm'), { timeout: 60_000 }).toBe(true);
        vi.advanceTimersByTime(60_000);
        expect(await warm).toBeInstanceOf(CompilerNetworkError);
      } finally {
        vi.useRealTimers();
      }
      await unblock();
      await c.warmUp();
      const ok = await c.run({ tool: 'pdflatex', mainFile: 'main.tex', files: files({ 'main.tex': REF }) });
      expect(ok.exitCode, ok.log).toBe(0);
    },
    TIMEOUT,
  );
});

describe('abort', () => {
  it(
    'ends TeX that never ends, with its worker; the run queued behind it compiles in a fresh one',
    async () => {
      compiler?.dispose();
      compiler = null;
      await clearTexCache();
      const c = fresh();
      await c.warmUp();
      await resetServerLog();
      const stop = new AbortController();
      const reason = new Error('stopped');
      const looping = c
        .run({ tool: 'pdflatex', mainFile: 'main.tex', files: files({ 'main.tex': LOOP }) }, { signal: stop.signal })
        .catch((error: unknown) => error);
      const behind = c.run({ tool: 'pdflatex', mainFile: 'main.tex', files: files({ 'main.tex': REF }) });
      // TeX itself asks for the package, so once the server has the request TeX runs.
      await expect.poll(async () => (await serverLog()).some((r) => r.path.endsWith('/booktabs.sty')), { timeout: 60_000 }).toBe(true);
      stop.abort(reason);
      expect(await looping).toBe(reason);
      const ok = await behind;
      expect(ok.exitCode, ok.log).toBe(0);
    },
    TIMEOUT,
  );
});

describe('warmUp', () => {
  it(
    'reports download progress up to the manifest sizes of the engine, core and index',
    async () => {
      compiler?.dispose();
      compiler = null;
      const manifest = (await (await fetch(`${ASSETS}manifest.json`)).json()) as TexAssetManifest;
      const sizes = manifest.sizes ?? {};
      const expected = ['engine/busytex.wasm', manifest.core.data, manifest.index].reduce((s, f) => s + (sizes[f]?.raw ?? 0), 0);
      const c = fresh();
      const progress: { loadedBytes: number; totalBytes: number | null }[] = [];
      await resetServerLog();
      await c.warmUp((p) => progress.push(p));
      // Every engine file is downloaded once (the stock pipeline fetches the core loader twice).
      const paths = (await serverLog()).map((r) => r.path);
      expect(paths.filter((p) => p === `/${manifest.core.loader}`)).toHaveLength(1);
      expect(paths.filter((p) => p === '/engine/busytex.wasm')).toHaveLength(1);
      expect(progress.length).toBeGreaterThan(0);
      for (const p of progress) expect(p.totalBytes).toBe(expected);
      const last = progress.at(-1);
      // The wasm is always downloaded (no HTTP cache here); core data may come from Emscripten's IndexedDB cache.
      expect(last?.loadedBytes ?? 0).toBeGreaterThanOrEqual(sizes['engine/busytex.wasm']?.raw ?? 1);
      expect(last?.loadedBytes ?? 0).toBeLessThanOrEqual(expected);
      c.dispose();
      compiler = null;
    },
    TIMEOUT,
  );
});
