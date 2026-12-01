#!/usr/bin/env node
// node libs/testing/bin/bundle-size.mjs [--build <dir>]
//
// The static layer's size check: the compressed JavaScript and CSS each page needs (the
// landing page, the projects page, the editor without and with a PDF), read from the last
// build of apps/web (build/client), against libs/testing/bundle-budgets.json. Prints one row
// per page and exits 1 when a page is over its budget. Without a build it says so and passes:
// the static layer runs before the end-to-end layer builds. No browser is needed.
// What is counted: ../src/bundle-size.ts.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { formatFigures, measure, overBudget } from '../src/bundle-size.ts';

const root = resolve(import.meta.dirname, '..', '..', '..');
const flag = process.argv.indexOf('--build');
const buildDir = flag >= 0 ? resolve(process.argv[flag + 1] ?? '') : join(root, 'apps', 'web', 'build', 'client');

if (!existsSync(join(buildDir, 'index.html'))) {
  console.log(`bundle size: no build in ${buildDir}, nothing to measure ("bun run selftest e2e" makes one; a build needs VITE_RELAY_URLS and VITE_ASSETS_BASE_URL, see apps/web/README.md).`);
  process.exit(0);
}

const budgets = JSON.parse(readFileSync(join(import.meta.dirname, '..', 'bundle-budgets.json'), 'utf8')).budgets;

/** A URL path of the build (`/assets/x.js`) to a file inside buildDir, or null. */
function fileOf(urlPath) {
  const path = resolve(buildDir, `.${urlPath}`);
  if (!path.startsWith(buildDir)) return null;
  try {
    return statSync(path).isFile() ? path : null;
  } catch {
    return null;
  }
}

const texts = new Map();
const read = (urlPath) => {
  if (!texts.has(urlPath)) {
    const file = fileOf(urlPath);
    texts.set(urlPath, file === null ? null : readFileSync(file, 'utf8'));
  }
  return texts.get(urlPath);
};
const readBytes = (urlPath) => {
  const file = fileOf(urlPath);
  return file === null ? null : readFileSync(file);
};
const assetsDir = join(buildDir, 'assets');
const assets = existsSync(assetsDir) ? readdirSync(assetsDir).map((name) => `/assets/${name}`) : [];

let figures;
try {
  figures = measure({ read, assets }, readBytes);
} catch (error) {
  console.error(`bundle size: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}

console.log(`bundle size of ${buildDir} (gzip -9, JavaScript and CSS each page needs before it is usable)`);
console.log(formatFigures(figures, budgets));
if (process.argv.includes('--files')) {
  for (const f of figures) console.log(`\n${f.page}:\n  ${f.files.join('\n  ')}`);
}
const over = overBudget(figures, budgets);
if (over.length > 0) {
  console.error(`\nover budget: ${over.map((f) => f.page).join(', ')} (budgets: libs/testing/bundle-budgets.json; what each page loads: --files)`);
  process.exit(1);
}
