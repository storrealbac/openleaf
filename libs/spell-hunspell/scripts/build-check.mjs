// A production build of this adapter alone, served from a sub-path, to see what reaches the build:
// the worker chunk, the engine's .wasm and each dictionary's .aff and .dic as their own
// content-hashed files, nothing inlined, and every URL under the base.
// Run: node libs/spell-hunspell/scripts/build-check.mjs [outDir]
import { mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';

const pkgRoot = join(dirname(new URL(import.meta.url).pathname), '..');
const require = createRequire(join(pkgRoot, 'package.json'));
const { build } = await import(require.resolve('vite', { paths: [require.resolve('vitest/package.json')] }));

const work = process.argv[2] ?? join(tmpdir(), 'spell-hunspell-build-check');
mkdirSync(work, { recursive: true });
const entry = join(work, 'entry.js');
writeFileSync(entry, `import { createHunspellSpellCheck } from ${JSON.stringify(join(pkgRoot, 'src/index.ts'))};\nglobalThis.spell = createHunspellSpellCheck();\n`);
const outDir = join(work, 'out');
await build({
  root: work,
  base: '/sub/path/',
  configFile: false,
  logLevel: 'warn',
  worker: { format: 'es' },
  build: { outDir, emptyOutDir: true, rollupOptions: { input: entry } },
});

const files = [];
const walk = (d) => {
  for (const f of readdirSync(d)) {
    const p = join(d, f);
    if (statSync(p).isDirectory()) walk(p);
    else files.push(p);
  }
};
walk(outDir);
for (const f of files) console.log(`${statSync(f).size.toString().padStart(10)}  ${relative(outDir, f)}`);
const main = files.find((f) => /entry.*\.js$/.test(f) || /index.*\.js$/.test(f));
const js = files.filter((f) => f.endsWith('.js')).map((f) => readFileSync(f, 'utf8')).join('\n');
const want = ['.wasm', '.aff', '.dic'];
for (const ext of want) console.log(`${ext}: ${files.filter((f) => f.endsWith(ext)).length} file(s)`);
console.log(`data: URLs in the JavaScript: ${(js.match(/data:application\/octet-stream/g) ?? []).length}`);
console.log(`URLs under /sub/path/assets/: ${(js.match(/\/sub\/path\/assets\/[^"'`]+\.(aff|dic|wasm)/g) ?? []).length}`);
console.log(`main chunk: ${main ? relative(outDir, main) : 'none'}`);
