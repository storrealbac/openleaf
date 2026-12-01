import { readdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const here = (path) => fileURLToPath(new URL(path, import.meta.url));
const font = here('../node_modules/@mathjax/mathjax-newcm-font/');
const woff2 = readdirSync(`${font}chtml/woff2`).filter((f) => f.endsWith('.woff2')).sort();
const dynamic = readdirSync(`${font}mjs/chtml/dynamic`)
  .filter((f) => f.endsWith('.js'))
  .map((f) => f.slice(0, -3))
  .sort();

const id = (name) => name.replace(/[^a-zA-Z0-9]+(.)?/g, (_, c) => (c ? c.toUpperCase() : ''));
const lines = [
  ...woff2.map((f) => `import ${id('w-' + f.slice(0, -6))} from '@mathjax/mathjax-newcm-font/chtml/woff2/${f}?url&no-inline';`),
  '',
  'export const WOFF2_FILES: Readonly<Record<string, string>> = Object.freeze({',
  ...woff2.map((f) => `  '${f}': ${id('w-' + f.slice(0, -6))},`),
  '});',
  '',
  'export const DYNAMIC_FILES: Readonly<Record<string, () => Promise<unknown>>> = Object.freeze({',
  ...dynamic.map((d) => `  '${d}': () => import('@mathjax/mathjax-newcm-font/js/chtml/dynamic/${d}.js'),`),
  '});',
  '',
];
writeFileSync(here('../src/font-files.ts'), lines.join('\n'));
console.log(`${woff2.length} woff2 files, ${dynamic.length} dynamic files`);
