#!/usr/bin/env node
// Checks the catalogs in locales/: every language has exactly the keys `en` has,
// and no value longer than three words is left identical to English.
// Usage: node scripts/check.mjs [localesDir]. Exits 1 on any problem.
// Scaffold from Task 1; Task 9 owns and extends it.
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const dir = resolve(process.argv[2] ?? join(import.meta.dirname, '..', 'locales'));
const languages = readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name);

function flatten(obj, prefix = '', out = new Map()) {
  for (const [k, v] of Object.entries(obj)) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === 'object') flatten(v, key, out);
    else out.set(key, String(v));
  }
  return out;
}

function load(lang) {
  const out = new Map();
  for (const file of readdirSync(join(dir, lang)).filter((f) => f.endsWith('.json'))) {
    const ns = file.replace(/\.json$/, '');
    for (const [k, v] of flatten(JSON.parse(readFileSync(join(dir, lang, file), 'utf8')))) out.set(`${ns}:${k}`, v);
  }
  return out;
}

const problems = [];
if (!languages.includes('en')) problems.push(`no en catalog in ${dir}`);
const en = load('en');
for (const lang of languages.filter((l) => l !== 'en')) {
  const other = load(lang);
  for (const key of en.keys()) if (!other.has(key)) problems.push(`${lang}: missing ${key}`);
  for (const key of other.keys()) if (!en.has(key)) problems.push(`${lang}: extra ${key} (not in en)`);
  for (const [key, value] of other) {
    if (en.get(key) === value && value.trim().split(/\s+/).length > 3) problems.push(`${lang}: ${key} is still English`);
  }
}

if (problems.length > 0) {
  console.error(problems.join('\n'));
  process.exit(1);
}
console.log(`i18n: ${languages.length} languages, ${en.size} keys each, all present.`);
