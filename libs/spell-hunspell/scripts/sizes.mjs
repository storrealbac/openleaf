// Bytes of the engine and of each dictionary: raw, gzip (level 9) and Brotli (quality 11), as a
// static host serving precompressed files would send them. Run: node libs/spell-hunspell/scripts/sizes.mjs [extra files...]
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { brotliCompressSync, constants, gzipSync } from 'node:zlib';

const here = dirname(new URL(import.meta.url).pathname);
const nm = join(here, '..', 'node_modules');
const require = createRequire(join(here, '..', 'package.json'));
const pkgDir = (name) => dirname(require.resolve(`${name}/package.json`, { paths: [nm] }));

const files = [
  ['engine: hunspell.wasm', join(nm, 'hunspell-wasm/wasm/hunspell.wasm')],
  ['engine: hunspell.js (glue)', join(nm, 'hunspell-wasm/wasm/hunspell.js')],
  ...['en', 'en-gb', 'es', 'de', 'fr'].flatMap((d) => [
    [`dictionary-${d} index.aff`, join(nm, `dictionary-${d}/index.aff`)],
    [`dictionary-${d} index.dic`, join(nm, `dictionary-${d}/index.dic`)],
  ]),
  ...process.argv.slice(2).map((f) => [f, f]),
];
void pkgDir;

const rows = files.map(([name, path]) => {
  const raw = readFileSync(path);
  const gzip = gzipSync(raw, { level: 9 }).length;
  const br = brotliCompressSync(raw, { params: { [constants.BROTLI_PARAM_QUALITY]: 11, [constants.BROTLI_PARAM_SIZE_HINT]: raw.length } }).length;
  return { name, raw: raw.length, gzip, br };
});
console.log('| file | raw | gzip -9 | Brotli 11 |\n|---|---:|---:|---:|');
for (const r of rows) console.log(`| ${r.name} | ${r.raw.toLocaleString('en')} | ${r.gzip.toLocaleString('en')} | ${r.br.toLocaleString('en')} |`);
