#!/usr/bin/env node
// Publishes the commit that is checked out: the relay when its code changed, then the site, then
// the checks on the live site. A failed check puts the previous version back. The deploy workflow
// runs it after a green self-test on main (.github/workflows/deploy.yml); by hand it works the
// same way (README part C).
//
//   node --env-file=apps/web/.env.production.local infra/release/deploy.mjs
//   ... --dry-run     build and check everything, say what would be published, publish nothing
//   ... --force       publish even when the live site is already at this commit or a newer one
//
// It needs: the variables of env.md in its environment; Wrangler signed in (`wrangler login`), or
// CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID; a checkout with its history and no uncommitted
// change; `bun install` done; Playwright's Chromium (the live check).
//
// Every version it publishes carries its commit as the version's tag, which is how the next run
// knows what is live:
//   - the site is published only when this commit is not the live one or an ancestor of it, so
//     an older run that finishes late never replaces a newer site;
//   - the relay is published only when a file of RELAY_PATHS differs from the live relay's commit,
//     because a new relay version can end the rooms that are open.
//
// It never uploads TeX files: that is upload-r2.mjs, by hand, when the TeX set changes.
import { spawnSync } from 'node:child_process';
import { appendFileSync, copyFileSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
// Node strips the types. Tested in apps/web/test/release-relays.test.ts.
import { relayHealth, relayVerdict } from './relay-health.ts';

const ROOT = resolve(import.meta.dirname, '..', '..');
// Wrangler is installed in apps/relay, so every Wrangler command runs there.
const RELAY_DIR = join(ROOT, 'apps/relay');
const CLIENT = join(ROOT, 'apps/web/build/client');

const SITE_WORKER = 'openleaf-web';
const SITE_CONFIG = '../../infra/release/proposed/web.wrangler.jsonc';
const RELAY_WORKER = 'openleaf-relay';
const RELAY_CONFIG_SOURCE = join(ROOT, 'infra/release/proposed/relay.wrangler.jsonc');
// The production file's paths are relative to apps/relay, so it is copied there for the command
// and removed after it; the tests' wrangler.jsonc is never touched.
const RELAY_CONFIG_COPY = 'wrangler.production.jsonc';
/** What the relay Worker is built from. */
const RELAY_PATHS = ['apps/relay/src', 'apps/relay/package.json', 'packages/relay-core/src', 'packages/relay-core/package.json', 'infra/release/proposed/relay.wrangler.jsonc'];
const REQUIRED_VARS = ['VITE_ASSETS_BASE_URL', 'VITE_GOOGLE_CLIENT_ID', 'VITE_GOOGLE_API_KEY', 'VITE_GOOGLE_APP_ID', 'VITE_RELAY_URLS'];

const dryRun = process.argv.includes('--dry-run');
const force = process.argv.includes('--force');
const unknown = process.argv.slice(2).filter((a) => a !== '--dry-run' && a !== '--force');
if (unknown.length > 0) {
  console.error(`deploy: unknown argument ${unknown.join(' ')}; expected --dry-run or --force`);
  process.exit(2);
}

// Nothing phones home, and the test switches never reach a published build.
const env = { ...process.env, WRANGLER_SEND_METRICS: 'false', DO_NOT_TRACK: '1' };
delete env.VITE_E2E_HOOKS;

const say = (text) => console.log(`\n=== ${text}`);

/** Runs a command with its output on the terminal. Returns whether it exited 0. */
function passes(command, args, cwd = ROOT) {
  console.log(`$ ${command} ${args.join(' ')}`);
  return spawnSync(command, args, { cwd, env, stdio: 'inherit' }).status === 0;
}

function run(command, args, cwd = ROOT) {
  if (!passes(command, args, cwd)) throw new Error(`${command} ${args.join(' ')} failed`);
}

/** Runs a command and returns what it printed. */
function read(command, args, cwd = ROOT) {
  const result = spawnSync(command, args, { cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], maxBuffer: 64 * 1024 * 1024 });
  if (result.status !== 0) throw new Error(`${command} ${args.join(' ')} failed`);
  return result.stdout;
}

const git = (...args) => read('git', args).trim();
const gitOk = (...args) => spawnSync('git', args, { cwd: ROOT, stdio: 'ignore' }).status === 0;
const wrangler = (...args) => run('bun', ['x', 'wrangler', ...args], RELAY_DIR);
/** What a Wrangler command prints with --json. Anything Wrangler prints around the object is dropped. */
function wranglerJson(...args) {
  const printed = read('bun', ['x', 'wrangler', ...args, '--json'], RELAY_DIR);
  return JSON.parse(printed.slice(printed.indexOf('{'), printed.lastIndexOf('}') + 1));
}

/** The version of a Worker that serves all its traffic, and the commit it was published from (null: not recorded). */
function live(worker) {
  const status = wranglerJson('deployments', 'status', '--name', worker);
  const versionId = (status.versions ?? []).find((v) => v.percentage === 100)?.version_id;
  if (!versionId) throw new Error(`${worker}: no version serves all the traffic; publish by hand first`);
  const tag = wranglerJson('versions', 'view', versionId, '--name', worker).annotations?.['workers/tag'] ?? '';
  const commit = /^[0-9a-f]{40}$/.test(tag) && gitOk('cat-file', '-e', `${tag}^{commit}`) ? tag : null;
  return { versionId, commit };
}

/** Whether one relay answers `ok` on /health within about a minute. */
async function relayAnswers(url) {
  for (let attempt = 0; attempt < 12; attempt += 1) {
    try {
      const answer = await fetch(url, { signal: AbortSignal.timeout(10_000) });
      if (answer.ok && (await answer.text()).trim() === 'ok') return true;
    } catch {
      // not yet
    }
    await sleep(5_000);
  }
  return false;
}

const summary = [];
function note(line) {
  console.log(line);
  summary.push(line);
}
function writeSummary() {
  const file = process.env.GITHUB_STEP_SUMMARY;
  if (file) appendFileSync(file, `${summary.map((line) => `- ${line}`).join('\n')}\n`);
}

// 1. What is checked out.
const missing = REQUIRED_VARS.filter((name) => !process.env[name]);
if (missing.length > 0) {
  console.error(`deploy: not set: ${missing.join(', ')} (infra/release/env.md)`);
  process.exit(2);
}
const RELAY_HEALTH = relayHealth(process.env.VITE_RELAY_URLS, readFileSync(RELAY_CONFIG_SOURCE, 'utf8'));
if (RELAY_HEALTH instanceof Error) {
  console.error(`deploy: ${RELAY_HEALTH} (infra/release/env.md)`);
  process.exit(2);
}
if (!dryRun && git('status', '--porcelain', '--untracked-files=no') !== '') {
  console.error('deploy: the checkout has uncommitted changes; a published version must be a commit');
  process.exit(2);
}
const commit = git('rev-parse', 'HEAD');
const subject = git('log', '-1', '--format=%s');
const message = `${commit.slice(0, 12)} ${subject}`.slice(0, 200);
say(`${dryRun ? 'Dry run for' : 'Publishing'} ${message}`);

// 2. What is live, and what this run would change.
const site = live(SITE_WORKER);
const relay = live(RELAY_WORKER);
console.log(`site:  version ${site.versionId}, commit ${site.commit ?? 'not recorded'}`);
console.log(`relay: version ${relay.versionId}, commit ${relay.commit ?? 'not recorded'}`);

if (!force && site.commit !== null && gitOk('merge-base', '--is-ancestor', commit, site.commit)) {
  note(site.commit === commit ? `Nothing to publish: the site is already at ${commit.slice(0, 12)}.` : `Nothing to publish: the live site (${site.commit.slice(0, 12)}) is newer than ${commit.slice(0, 12)}.`);
  writeSummary();
  process.exit(0);
}
const relayChanged = relay.commit === null || !gitOk('diff', '--quiet', relay.commit, commit, '--', ...RELAY_PATHS);

// 3. The site's files, with the same checks as on the first day (README part B, steps 7 and 10).
say('Build the site');
run('bun', ['run', 'build'], join(ROOT, 'apps/web'));
writeFileSync(join(CLIENT, '_headers'), read('node', ['infra/release/make-headers.mjs']));
run('node', ['infra/release/checks.mjs']);

if (dryRun) {
  note(`Dry run: would publish the site at ${commit.slice(0, 12)}${relayChanged ? ', and the relay before it' : '; the relay is unchanged'}.`);
  process.exit(0);
}

// 4. The relay first, so a site that needs a new relay finds it.
if (relayChanged) {
  say('Publish the relay');
  copyFileSync(RELAY_CONFIG_SOURCE, join(RELAY_DIR, RELAY_CONFIG_COPY));
  try {
    wrangler('deploy', '--config', RELAY_CONFIG_COPY, '--tag', commit, '--message', message);
  } finally {
    rmSync(join(RELAY_DIR, RELAY_CONFIG_COPY), { force: true });
  }
  // All at once, so that a relay that is down costs one wait and not one after the other.
  const urls = [...RELAY_HEALTH.published, ...RELAY_HEALTH.others];
  const answers = await Promise.all(urls.map(relayAnswers));
  const { broken, warnings } = relayVerdict(RELAY_HEALTH, urls.filter((_, i) => !answers[i]));
  for (const url of warnings) note(`WARNING: ${url} did not answer. This script does not publish that relay, so nothing was put back because of it.`);
  if (broken.length > 0) {
    wrangler('rollback', relay.versionId, '--name', RELAY_WORKER, '--message', `${commit.slice(0, 12)}: the relay did not answer /health`, '--yes');
    note(`FAILED: the relay at ${commit.slice(0, 12)} did not answer ${broken.join(', ')}. The previous relay is back; the site was not touched.`);
    writeSummary();
    process.exit(1);
  }
  note(`Relay published at ${commit.slice(0, 12)}.`);
} else {
  note(`Relay unchanged since ${relay.commit.slice(0, 12)}: not published.`);
}

// 5. The site.
say('Publish the site');
wrangler('deploy', '--config', SITE_CONFIG, '--tag', commit, '--message', message);

// 6. The checks on the live site (README part B, step 11). The first try can still meet the
// previous version on some of Cloudflare's machines, so a failure gets one more try.
say('Check the live site');
await sleep(20_000);
let liveOk = passes('node', ['infra/release/live-check.mjs']);
if (!liveOk) {
  console.log('The live check failed; one more try in 30 seconds.');
  await sleep(30_000);
  liveOk = passes('node', ['infra/release/live-check.mjs']);
}
if (!liveOk) {
  wrangler('rollback', site.versionId, '--config', SITE_CONFIG, '--message', `${commit.slice(0, 12)}: the live check failed`, '--yes');
  note(`FAILED: the live check did not pass at ${commit.slice(0, 12)}. The previous site (version ${site.versionId}) is back.`);
  writeSummary();
  process.exit(1);
}
note(`Site published at ${commit.slice(0, 12)}: ${subject}`);
writeSummary();
