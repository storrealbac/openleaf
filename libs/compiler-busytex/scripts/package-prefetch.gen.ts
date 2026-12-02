import { it } from 'vitest';
import { commands } from 'vitest/browser';
import type { CompilerPort } from '@core/application';
import { createBusytexCompiler, type TexAssetManifest } from '../src/index';
import { ENGINE_COLUMN, NOT_RECORDED, type PackagePrefetch } from '../src/predict';
import { ASSETS, clearTexCache, files } from '../test/support';
import { items } from './package-list';

const ENGINES = ['pdflatex', 'xelatex', 'lualatex'] as const;
type Engine = (typeof ENGINES)[number];
const OUT = 'src/package-prefetch.json';
const REPORT = 'node_modules/.cache/package-prefetch';
const RESTART_EVERY = 120;
const RUN_TIMEOUT = 180_000;
const MISSING_FILE = /^! LaTeX Error: File `[^']+\.(?:sty|cls)' not found/m;

type Column = Map<string, string[]>;

function decode(data: PackagePrefetch, engine: Engine): Column {
  const column: Column = new Map();
  for (const [key, sets] of Object.entries(data.keys)) {
    const set = sets[ENGINE_COLUMN[engine]];
    if (set === undefined || set === NOT_RECORDED) continue;
    column.set(key, (data.sets[set] ?? []).map((i) => data.paths[i] ?? ''));
  }
  return column;
}

function encode(version: string, columns: Readonly<Record<Engine, Column>>): string {
  const paths = [...new Set(ENGINES.flatMap((e) => [...columns[e].values()].flat()))].sort();
  const indexOf = new Map(paths.map((p, i) => [p, i]));
  const sets: string[] = [];
  const setIds = new Map<string, number>();
  const idOf = (list: readonly string[]): number => {
    const body = JSON.stringify(list.map((p) => indexOf.get(p) ?? 0).sort((a, b) => a - b));
    let id = setIds.get(body);
    if (id === undefined) {
      id = sets.length;
      sets.push(body);
      setIds.set(body, id);
    }
    return id;
  };
  const keys = [...new Set(ENGINES.flatMap((e) => [...columns[e].keys()]))].sort();
  const rows = keys.map((key) => {
    const ids = ENGINES.map((e) => {
      const list = columns[e].get(key);
      return list ? idOf(list) : NOT_RECORDED;
    });
    return `    ${JSON.stringify(key)}: ${JSON.stringify(ids)}`;
  });
  return [
    '{',
    `  "version": ${JSON.stringify(version)},`,
    '  "paths": [',
    paths.map((p) => `    ${JSON.stringify(p)}`).join(',\n'),
    '  ],',
    '  "sets": [',
    sets.map((s) => `    ${s}`).join(',\n'),
    '  ],',
    '  "keys": {',
    rows.join(',\n'),
    '  }',
    '}',
    '',
  ].join('\n');
}

async function record(engine: Engine): Promise<Column> {
  const full = new Map<string, Set<string>>();
  const column: Column = new Map();
  let compiler: CompilerPort | null = null;
  const fresh = async (): Promise<CompilerPort> => {
    compiler?.dispose();
    await clearTexCache();
    compiler = createBusytexCompiler({ assetsBaseUrl: ASSETS, defaultPrefetch: false, packagePrefetch: false });
    return compiler;
  };
  const all = items();
  const report: string[] = [];
  let done = 0;
  try {
    for (const item of all) {
      const c = compiler !== null && done % RESTART_EVERY !== 0 ? compiler : await fresh();
      done++;
      let used: Set<string>;
      let exitCode: number;
      let missing: boolean;
      try {
        const r = await c.run(
          { tool: engine, mainFile: 'main.tex', files: files({ 'main.tex': item.source, ...item.files }) },
          { signal: AbortSignal.timeout(RUN_TIMEOUT) },
        );
        used = new Set(r.fetchedTexFiles);
        exitCode = r.exitCode;
        missing = MISSING_FILE.test(r.log);
      } catch (e) {
        report.push(`${item.key}: no result (${String(e)})`);
        compiler = null;
        continue;
      }
      full.set(item.key, used);
      const delta = [...used].filter((path) => !item.bases.some((base) => full.get(base)?.has(path))).sort();
      const kept = !missing && (exitCode === 0 || delta.length > 0);
      if (kept) column.set(item.key, delta);
      report.push(`${item.key}: exit ${exitCode}, ${delta.length} of ${used.size} files${kept ? '' : ', left out'}`);
    }
  } finally {
    (compiler as CompilerPort | null)?.dispose();
    await clearTexCache();
    await commands.writeFile(`${REPORT}.${engine}.log`, `${report.join('\n')}\n`);
  }
  return column;
}

for (const engine of ENGINES) {
  it(`records the tree files each class, package and library reads on ${engine}`, async () => {
    const manifest = (await (await fetch(`${ASSETS}manifest.json`)).json()) as TexAssetManifest;
    const column = await record(engine);
    const previous = JSON.parse(await commands.readFile(OUT)) as PackagePrefetch;
    const kept = (e: Engine): Column => (previous.version === manifest.version ? decode(previous, e) : new Map());
    const columns = { pdflatex: kept('pdflatex'), xelatex: kept('xelatex'), lualatex: kept('lualatex') };
    columns[engine] = column;
    await commands.writeFile(OUT, encode(manifest.version, columns));
  }, 14_400_000);
}
