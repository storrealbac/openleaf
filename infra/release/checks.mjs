#!/usr/bin/env node
// The last check before uploading the site (infra/release/README.md, step 9). It reads the
// repository and, when it exists, the finished build in apps/web/build/client. It builds nothing,
// changes nothing and contacts nothing. It prints every check with ok / FAIL and exits 1 when one
// fails.
//
//   node --env-file=apps/web/.env.production.local infra/release/checks.mjs
//   ... --no-build     only the checks that need no build
//
// The variables are those of infra/release/env.md, read from this process's environment (so the
// --env-file above), the same values the build was made with.
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT = resolve(import.meta.dirname, '..', '..');
const CLIENT = join(ROOT, 'apps/web/build/client');
const MAX_FILE = 25 * 1024 * 1024; // Pages: "The maximum file size for a single Cloudflare Pages site asset is 25 MiB."
const MAX_FILES = 20_000; // Pages, Free plan: "up to 20,000 files".
const REQUIRED_VARS = ['VITE_SOURCE_REPOSITORY_URL', 'VITE_ASSETS_BASE_URL', 'VITE_GOOGLE_CLIENT_ID', 'VITE_GOOGLE_API_KEY', 'VITE_GOOGLE_APP_ID', 'VITE_RELAY_URLS'];

const results = [];
function check(name, problems) {
  const list = (Array.isArray(problems) ? problems : [problems]).filter(Boolean);
  results.push({ name, problems: list });
}

function filesUnder(dir) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...filesUnder(full));
    else if (entry.isFile()) out.push(full);
  }
  return out;
}

// 1. Variables (env.md).
const env = process.env;
check(
  'every variable of env.md is set, with no placeholder left',
  REQUIRED_VARS.map((name) => {
    const value = env[name]?.trim();
    if (!value) return `${name} is not set`;
    if (/[<>]/.test(value)) return `${name} still holds a placeholder: ${value}`;
    return null;
  }),
);
check('VITE_E2E_HOOKS is not set (test hooks stay out of the site)', env.VITE_E2E_HOOKS ? `VITE_E2E_HOOKS=${env.VITE_E2E_HOOKS}` : null);

const source = env.VITE_SOURCE_REPOSITORY_URL?.trim() ?? '';
check('the source repository is an https:// address (the AGPL’s offer of source)', /^https:\/\/[^/\s@]+\/\S+$/.test(source) ? null : `VITE_SOURCE_REPOSITORY_URL is "${source}"`);
check(
  'the TeX files and the relays are on https:// and wss://, not on this machine',
  [
    /^https:\/\/(?!localhost|127\.)[^\s]+\/$/.test(env.VITE_ASSETS_BASE_URL ?? '') ? null : `VITE_ASSETS_BASE_URL must be https:// and end with "/": "${env.VITE_ASSETS_BASE_URL ?? ''}"`,
    ...(env.VITE_RELAY_URLS ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
      .map((u) => (/^wss:\/\/(?!localhost|127\.)/.test(u) ? null : `VITE_RELAY_URLS entry is not a public wss:// address: ${u}`)),
  ],
);

// 2. Notices (apps/web/scripts/notices.ts, the Licenses page).
const dataPath = join(ROOT, 'apps/web/app/features/spelling/third-party.generated.json');
if (!existsSync(dataPath)) {
  check('the notices data exists', 'apps/web/app/features/spelling/third-party.generated.json is missing: run node apps/web/scripts/notices.ts');
} else {
  const data = JSON.parse(readFileSync(dataPath, 'utf8'));
  const lockHash = createHash('sha256').update(readFileSync(join(ROOT, 'pnpm-lock.yaml'))).digest('hex');
  check('the notices data was made from the current pnpm-lock.yaml', data.lockfileSha256 === lockHash ? null : 'pnpm-lock.yaml changed since: run node apps/web/scripts/notices.ts');
  check(
    'every licence file the notices data names is in node_modules',
    data.packages.flatMap((p) => p.files.filter((f) => !existsSync(join(ROOT, f.path))).map((f) => `${p.name}@${p.version}: ${f.path}`)),
  );
  check(
    'every npm package that ships has a licence text',
    data.packages.filter((p) => !p.ownEntry && p.files.length === 0).map((p) => `${p.name}@${p.version} (${p.license ?? 'no licence declared'}): no licence file in the package`),
  );
  check(
    'no npm licence waits for a look',
    data.packages.filter((p) => p.attention && p.files.length > 0).map((p) => `${p.name}@${p.version}: ${p.attention}`),
  );
  check('no npm package was left unresolved', data.unresolved);
}
try {
  const { COMPONENTS } = await import(pathToFileURL(join(ROOT, 'apps/web/app/features/spelling/components.ts')).href);
  const { MISSING_NOTICES } = await import(pathToFileURL(join(ROOT, 'libs/spell-hunspell/src/licenses.ts')).href);
  check('every component and spell check part has its notice text (nothing listed as missing)', [
    ...COMPONENTS.filter((c) => c.notices === null).map((c) => `${c.name}: notice text missing (apps/web/app/features/spelling/components.ts)`),
    ...MISSING_NOTICES.map((n) => `${n}: notice text missing (libs/spell-hunspell/src/licenses.ts)`),
  ]);
  check(
    'every notice file a component names is in the repository',
    COMPONENTS.flatMap((c) => (c.notices ?? []).filter((r) => r.from === 'repo' && !existsSync(join(ROOT, r.path))).map((r) => `${c.name}: ${r.path}`)),
  );
} catch (e) {
  check('the notice lists can be read', `could not import components.ts or the spell check's licenses.ts: ${e instanceof Error ? e.message : String(e)}`);
}

// 3. The build, when there is one.
if (process.argv.includes('--no-build')) {
  // Asked for the repository checks only.
} else if (!existsSync(CLIENT)) {
  check('a build exists in apps/web/build/client', 'no build: run pnpm --filter @app/web build with the production variables');
} else {
  const files = filesUnder(CLIENT);
  const rel = (f) => relative(CLIENT, f);
  const sizes = files.map((f) => ({ f, size: statSync(f).size })).sort((a, b) => b.size - a.size);
  check(`no file over 25 MiB (largest: ${sizes.slice(0, 5).map((s) => `${rel(s.f)} ${(s.size / 1e6).toFixed(2)} MB`).join(', ')})`, sizes.filter((s) => s.size > MAX_FILE).map((s) => `${rel(s.f)}: ${s.size} bytes`));
  check(`at most ${MAX_FILES} files (found ${files.length})`, files.length > MAX_FILES ? `${files.length} files` : null);
  check('_redirects, 404.html and __spa-fallback.html are there', ['_redirects', '404.html', '__spa-fallback.html'].filter((n) => !existsSync(join(CLIENT, n))).map((n) => `${n} is missing`));

  const text = files.filter((f) => /\.(html|js|mjs|css|json|data|txt)$/.test(f) || /_headers$|_redirects$/.test(f));
  const local = /\b(?:https?|wss?):\/\/(?:localhost|127\.0\.0\.1|\[::1\]):\d+|\bws:\/\/[\w.-]+/g;
  const hits = [];
  const hooks = [];
  for (const f of text) {
    const body = readFileSync(f, 'utf8');
    for (const m of body.matchAll(local)) hits.push(`${rel(f)}: ${m[0]}`);
    if (/VITE_E2E_HOOKS["'`]?\s*:\s*["'`]1/.test(body)) hooks.push(`${rel(f)}: built with VITE_E2E_HOOKS=1`);
  }
  // React Router uses a bare "http://localhost" (no port) as a URL base; that is not an address the site calls.
  check('no localhost address (with a port) and no ws:// address in the built files', [...new Set(hits)].slice(0, 20));
  check('the build has no test hooks', hooks);

  const js = text.filter((f) => /\.m?js$/.test(f)).map((f) => readFileSync(f, 'utf8')).join('\n');
  check(
    'the build was made with these variables (each value is in its JavaScript)',
    ['VITE_ASSETS_BASE_URL', 'VITE_GOOGLE_CLIENT_ID', 'VITE_RELAY_URLS', 'VITE_SOURCE_REPOSITORY_URL']
      .filter((n) => env[n])
      .map((n) => (js.includes(env[n].trim().split(',')[0].replace(/\/+$/, '')) ? null : `${n}'s value is not in the built JavaScript: build again with the production variables`)),
  );

  const licenses = join(CLIENT, 'licenses', 'index.html');
  if (!existsSync(licenses)) check('the Licenses page was prerendered', 'build/client/licenses/index.html is missing');
  else {
    const html = readFileSync(licenses, 'utf8');
    check('the Licenses page lists no missing notice', /data-slot="licenses-missing"/.test(html) ? 'the page still says some notice texts are missing' : null);
    check('the Licenses page links to the source', /data-source-set="true"/.test(html) ? null : 'the page says "the source will be linked here"');
  }

  const headersFile = join(CLIENT, '_headers');
  if (!existsSync(headersFile)) check('_headers was written (make-headers.mjs)', 'build/client/_headers is missing');
  else {
    const headers = readFileSync(headersFile, 'utf8');
    const tex = (() => {
      try {
        return new URL(env.VITE_ASSETS_BASE_URL ?? '').origin;
      } catch {
        return null;
      }
    })();
    check('_headers carries the policy, COOP and caching, for these hosts', [
      /^\s+Content-Security-Policy(?:-Report-Only)?:/m.test(headers) ? null : 'no Content-Security-Policy',
      /Cross-Origin-Opener-Policy: same-origin-allow-popups/.test(headers) ? null : 'no Cross-Origin-Opener-Policy: same-origin-allow-popups',
      /immutable/.test(headers) ? null : 'no immutable caching for /assets/*',
      tex && headers.includes(tex) ? null : `the TeX files' origin ${tex ?? '(unset)'} is not in the policy`,
      /\{\{/.test(headers) ? 'a placeholder is left' : null,
      /Content-Security-Policy-Report-Only/.test(headers) ? 'the policy is report-only (fine on pages.dev; enforce it before the CNAME exists)' : null,
    ]);
  }
}

let failed = 0;
for (const r of results) {
  if (r.problems.length === 0) console.log(`ok    ${r.name}`);
  else {
    failed++;
    console.log(`FAIL  ${r.name}`);
    for (const p of r.problems) console.log(`        ${p}`);
  }
}
console.log(failed === 0 ? `\nall ${results.length} checks pass` : `\n${failed} of ${results.length} checks fail`);
process.exit(failed === 0 ? 0 : 1);
