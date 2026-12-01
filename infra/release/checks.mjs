#!/usr/bin/env node
// The last check before uploading the site (infra/release/README.md, part B, steps 7 and 10). It reads the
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
// The app's own parsers (Node strips the types), so a release refuses what the app would refuse.
import { ConfigError, parseRelayUrls, parseSourceRepositoryUrl } from '../../apps/web/app/config.ts';

const ROOT = resolve(import.meta.dirname, '..', '..');
const CLIENT = join(ROOT, 'apps/web/build/client');
// Workers static assets (https://developers.cloudflare.com/workers/platform/limits/): 25 MiB per
// file, 20,000 files per Worker version on the Free plan.
const MAX_FILE = 25 * 1024 * 1024;
const MAX_FILES = 20_000;
// VITE_SOURCE_REPOSITORY_URL is not required: unset, the app links its default (the owner's repository).
const REQUIRED_VARS = ['VITE_ASSETS_BASE_URL', 'VITE_GOOGLE_CLIENT_ID', 'VITE_GOOGLE_API_KEY', 'VITE_GOOGLE_APP_ID', 'VITE_RELAY_URLS'];
// The site, the TeX files and the relay all live on the owner's zone (README, "The hosting").
const ZONE = 'seba.zip';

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

// What the app links: the default of app/config.ts when the variable is unset, null when it is empty.
const parsedSource = parseSourceRepositoryUrl(env.VITE_SOURCE_REPOSITORY_URL);
const source = typeof parsedSource === 'string' ? parsedSource : '';
check(
  'the source code’s address is an https:// address (the AGPL’s offer of source)',
  parsedSource instanceof ConfigError
    ? parsedSource.message
    : /^https:\/\/[^/\s@]+\/\S+$/.test(source)
      ? null
      : `the source address is "${source}" (VITE_SOURCE_REPOSITORY_URL, or the default in apps/web/app/config.ts)`,
);
// The relays as the app reads them in a production build (wss:// only); a list it would refuse fails here.
const relays = parseRelayUrls(env.VITE_RELAY_URLS, { insecureAllowed: false });
const relayUrls = relays instanceof ConfigError || relays.kind === 'absent' ? [] : relays.urls;
check('VITE_RELAY_URLS is a list the app accepts', relays instanceof ConfigError ? relays.message : null);
const onZone = (value) => {
  try {
    const host = new URL(value).hostname;
    return host === ZONE || host.endsWith(`.${ZONE}`);
  } catch {
    return false;
  }
};
check(`the TeX files and the relays are on ${ZONE}`, [
  onZone(env.VITE_ASSETS_BASE_URL ?? '') ? null : `VITE_ASSETS_BASE_URL is not on ${ZONE}: "${env.VITE_ASSETS_BASE_URL ?? ''}"`,
  ...relayUrls.map((u) => (onZone(u) ? null : `VITE_RELAY_URLS entry is not on ${ZONE}: ${u}`)),
]);
check(
  'the TeX files and the relays are on https:// and wss://, not on this machine',
  [
    /^https:\/\/(?!localhost|127\.)[^\s]+\/$/.test(env.VITE_ASSETS_BASE_URL ?? '') ? null : `VITE_ASSETS_BASE_URL must be https:// and end with "/": "${env.VITE_ASSETS_BASE_URL ?? ''}"`,
    ...relayUrls.map((u) => (/^wss:\/\/(?!localhost|127\.)/.test(u) ? null : `VITE_RELAY_URLS entry is not a public wss:// address: ${u}`)),
  ],
);

// 2. Notices (apps/web/scripts/notices.ts, the Licenses page).
const dataPath = join(ROOT, 'apps/web/app/features/spelling/third-party.generated.json');
if (!existsSync(dataPath)) {
  check('the notices data exists', 'apps/web/app/features/spelling/third-party.generated.json is missing: run node apps/web/scripts/notices.ts');
} else {
  const data = JSON.parse(readFileSync(dataPath, 'utf8'));
  const lockHash = createHash('sha256').update(readFileSync(join(ROOT, 'bun.lock'))).digest('hex');
  check('the notices data was made from the current bun.lock', data.lockfileSha256 === lockHash ? null : 'bun.lock changed since: run node apps/web/scripts/notices.ts');
  check(
    'every licence file the notices data names is there (node_modules, or infra/release/licenses for a downloaded one)',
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
  const { MISSING_MATH_NOTICES } = await import(pathToFileURL(join(ROOT, 'libs/math/src/licenses.ts')).href);
  check('every component, spell check part and formula part has its notice text (nothing listed as missing)', [
    ...COMPONENTS.filter((c) => c.notices === null).map((c) => `${c.name}: notice text missing (apps/web/app/features/spelling/components.ts)`),
    ...MISSING_NOTICES.map((n) => `${n}: notice text missing (libs/spell-hunspell/src/licenses.ts)`),
    ...MISSING_MATH_NOTICES.map((n) => `${n}: notice text missing (libs/math/src/licenses.ts)`),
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
  check('a build exists in apps/web/build/client', 'no build: run `cd apps/web && bun run build` with the production variables');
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
    [...['VITE_ASSETS_BASE_URL', 'VITE_GOOGLE_CLIENT_ID', 'VITE_RELAY_URLS'].filter((n) => env[n]).map((n) => [n, env[n]]), ['the source address', source]]
      .filter(([, value]) => value)
      .map(([n, value]) => (js.includes(value.trim().split(',')[0].replace(/\/+$/, '')) ? null : `${n}'s value is not in the built JavaScript: build again with the production variables`)),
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
      /Content-Security-Policy-Report-Only/.test(headers) ? 'the policy is report-only (fine for the first checks; enforce it the same day: README part B, step 10)' : null,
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
