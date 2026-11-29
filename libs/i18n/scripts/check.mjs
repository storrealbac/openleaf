#!/usr/bin/env node
// Checks the catalogs in locales/. Usage: node scripts/check.mjs [localesDir].
// Exits 1 and lists every problem found:
//   - a language lacks a key that en has, or has a key en lacks;
//   - plural keys (`_one`, `_many`, `_other` ...) do not have exactly the forms
//     that language uses (Intl.PluralRules);
//   - a value is the same as English and is not in same-as-english.json
//     (`{ "*": [keys same in every language], "<lang>": [keys same in that one] }`);
//   - a translation drops or invents an interpolation variable ({{name}}),
//     a nested key ($t(...)) or CodeMirror's `$` placeholder;
//   - the product name is written anywhere except common:appName;
//   - a value is empty or not a string.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const dir = resolve(process.argv[2] ?? join(import.meta.dirname, '..', 'locales'));
const languages = readdirSync(dir, { withFileTypes: true })
  .filter((d) => d.isDirectory())
  .map((d) => d.name)
  .sort();
const problems = [];

/** Flattens one namespace file into `ns:a.b.c` keys. Non-string leaves are reported. */
function flatten(lang, ns, obj, prefix, out) {
  for (const [k, v] of Object.entries(obj)) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === 'object' && !Array.isArray(v)) flatten(lang, ns, v, key, out);
    else if (typeof v !== 'string') problems.push(`${lang}: ${ns}:${key} is not a string`);
    else if (v.trim() === '') problems.push(`${lang}: ${ns}:${key} is empty`);
    else out.set(`${ns}:${key}`, v);
  }
  return out;
}

function load(lang) {
  const out = new Map();
  for (const file of readdirSync(join(dir, lang)).filter((f) => f.endsWith('.json')).sort()) {
    const ns = file.replace(/\.json$/, '');
    let body;
    try {
      body = JSON.parse(readFileSync(join(dir, lang, file), 'utf8'));
    } catch (error) {
      problems.push(`${lang}: ${file} is not valid JSON (${error.message})`);
      continue;
    }
    flatten(lang, ns, body, '', out);
  }
  return out;
}

const PLURAL = /_(zero|one|two|few|many|other)$/;

/** Plural base keys of a catalog: keys that have an `_other` form. */
function pluralBases(catalog) {
  const bases = new Set();
  for (const key of catalog.keys()) if (key.endsWith('_other')) bases.add(key.slice(0, -'_other'.length));
  return bases;
}

/** The keys a language must have: en's keys, with plural groups expanded to that language's forms. */
function expectedKeys(lang, en, enBases) {
  const forms = new Set(new Intl.PluralRules(lang).resolvedOptions().pluralCategories);
  const expected = new Set();
  for (const key of en.keys()) {
    const m = PLURAL.exec(key);
    const base = m ? key.slice(0, -m[0].length) : null;
    if (base === null || !enBases.has(base)) expected.add(key);
  }
  for (const base of enBases) {
    for (const form of forms) expected.add(`${base}_${form}`);
    // `_zero` is i18next's optional exact form for 0; if en uses it, everyone does.
    if (en.has(`${base}_zero`)) expected.add(`${base}_zero`);
  }
  return expected;
}

/** Variables a value uses: {{name}} (format suffix dropped), $t(key) and CodeMirror's `$`. */
function variables(value) {
  const found = [];
  for (const m of value.matchAll(/\{\{\s*([^},\s]+)[^}]*\}\}/g)) found.push(`{{${m[1]}}}`);
  for (const m of value.matchAll(/\$t\(([^)]+)\)/g)) found.push(`$t(${m[1]})`);
  const dollars = value.replace(/\$t\([^)]+\)/g, '').match(/\$(?![{t])/g);
  for (const d of dollars ?? []) found.push(d);
  return found.sort();
}

function sameList(a, b) {
  return a.length === b.length && a.every((x, i) => x === b[i]);
}

function loadAllowlist() {
  const file = join(dir, 'same-as-english.json');
  if (!existsSync(file)) return {};
  const allow = JSON.parse(readFileSync(file, 'utf8'));
  for (const [lang, keys] of Object.entries(allow)) {
    if (lang !== '*' && !languages.includes(lang)) problems.push(`allowlist: unknown language ${lang}`);
    if (!Array.isArray(keys)) problems.push(`allowlist: ${lang} is not a list`);
  }
  return allow;
}

if (!languages.includes('en')) {
  console.error(`no en catalog in ${dir}`);
  process.exit(1);
}

const en = load('en');
const enBases = pluralBases(en);
const allow = loadAllowlist();
for (const keys of Object.values(allow)) {
  for (const key of Array.isArray(keys) ? keys : []) {
    if (!en.has(key)) problems.push(`allowlist: ${key} is not a key in en`);
  }
}
const allowed = (lang, key) => (allow['*'] ?? []).includes(key) || (allow[lang] ?? []).includes(key);

const appName = en.get('common:appName');
const catalogs = new Map([['en', en]]);
for (const lang of languages.filter((l) => l !== 'en')) catalogs.set(lang, load(lang));

for (const [lang, catalog] of catalogs) {
  const expected = expectedKeys(lang, en, enBases);
  for (const key of [...expected].sort()) if (!catalog.has(key)) problems.push(`${lang}: missing ${key}`);
  for (const key of [...catalog.keys()].sort()) if (!expected.has(key)) problems.push(`${lang}: extra ${key} (not in en)`);

  for (const [key, value] of catalog) {
    if (appName && key !== 'common:appName' && value.includes(appName)) {
      problems.push(`${lang}: ${key} names the product; use $t(common:appName)`);
    }
    if (lang === 'en' || !expected.has(key)) continue;

    if (en.get(key) === value && !allowed(lang, key)) {
      problems.push(
        `${lang}: ${key} is the same as English ("${value}"); translate it, or list it in same-as-english.json if it really is the same`,
      );
    }

    const m = PLURAL.exec(key);
    const base = m ? key.slice(0, -m[0].length) : null;
    if (base !== null && enBases.has(base)) {
      // A plural form may leave out {{count}} ("one file"), but may not use a variable no English form has.
      const enVars = new Set([...en.keys()].filter((k) => k.startsWith(`${base}_`)).flatMap((k) => variables(en.get(k))));
      const unknown = variables(value).filter((v) => !enVars.has(v));
      if (unknown.length > 0) problems.push(`${lang}: ${key} uses ${unknown.join(' ')}, which no English form has`);
    } else {
      const mine = variables(value);
      const theirs = variables(en.get(key));
      if (!sameList(mine, theirs)) {
        problems.push(`${lang}: ${key} has variables ${mine.join(' ') || '(none)'}, en has ${theirs.join(' ') || '(none)'}`);
      }
    }
  }
}

if (problems.length > 0) {
  console.error(problems.join('\n'));
  process.exit(1);
}
const perNamespace = new Map();
for (const key of en.keys()) {
  const ns = key.slice(0, key.indexOf(':'));
  perNamespace.set(ns, (perNamespace.get(ns) ?? 0) + 1);
}
const breakdown = [...perNamespace].map(([ns, n]) => `${ns} ${n}`).join(', ');
console.log(`i18n: ${languages.length} languages, ${en.size} keys each in en (${breakdown}), all present.`);
