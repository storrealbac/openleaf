#!/usr/bin/env node
// Uploads the TeX files (infra/texlive/vendor/site) to the R2 bucket, through R2's S3 interface.
// It does what infra/release/proposed/upload-r2.sh describes, without rclone: Node only, no package.
//
//   node infra/release/upload-r2.mjs --dry-run     what would be sent; contacts nothing
//   node infra/release/upload-r2.mjs               upload what the bucket does not hold yet
//   node infra/release/upload-r2.mjs --verify      list the bucket and compare it with the folder
//   node infra/release/upload-r2.mjs --only=index/ send only the objects whose key starts so (a first try; no manifest)
//
// Reads R2_ACCOUNT_ID, R2_ACCESS_KEY_ID and R2_SECRET_ACCESS_KEY from the environment, or from the
// file named by R2_ENV_FILE (default ~/.config/openleaf/r2-upload.env, KEY=value lines). It never
// prints them. The key needs "Object Read & Write" on this one bucket.
//
// A second run sends only what is missing (it lists the bucket first), so an interrupted upload
// is continued by running the same command again. manifest.json goes last, and only when every
// other object is there, so no client sees a manifest whose files are missing.
import { createHash, createHmac } from 'node:crypto';
import { readFile, readdir, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const args = new Set(process.argv.slice(2));
const ONLY = process.argv.slice(2).find((x) => x.startsWith('--only='))?.slice('--only='.length) ?? null;
const DRY = args.has('--dry-run');
const VERIFY = args.has('--verify');
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const VENDOR = process.env.TEX_VENDOR_DIR ?? join(ROOT, 'infra/texlive/vendor');
const SITE = join(VENDOR, 'site');
const BR = join(VENDOR, '.br-cache/site');
const BUCKET = process.env.BUCKET ?? 'openleaf-texlive';
// Uploads at once: 48 unless CONCURRENCY says otherwise. Anything but a whole number from 1 to 256
// stops here, before anything is listed or sent: with no worker the run would send nothing and then
// publish manifest.json, the one state this script must never leave.
const CONCURRENCY = concurrencyFrom(process.env.CONCURRENCY);
function concurrencyFrom(value) {
  if (value === undefined) return 48;
  const n = /^\d{1,3}$/.test(value.trim()) ? Number(value.trim()) : NaN;
  if (n >= 1 && n <= 256) return n;
  console.error(`upload-r2: CONCURRENCY must be a whole number from 1 to 256, got "${value}"`);
  process.exit(2);
}
const IMMUTABLE = 'public, max-age=31536000, immutable';

/** The .data files are stored Brotli-compressed under their own names: Cloudflare does not compress application/octet-stream. */
const STORED_BROTLI = new Set(['core/core.data', 'biber/biber.data']);

function typeOf(key) {
  if (key === 'manifest.json') return 'application/json';
  if (key.startsWith('texmf/')) return 'application/octet-stream';
  if (key.endsWith('.js')) return 'text/javascript';
  if (key.endsWith('.wasm')) return 'application/wasm';
  if (key.endsWith('.gz')) return 'application/gzip';
  return 'application/octet-stream';
}

/** Every file under dir, links followed, as paths relative to dir. */
async function walk(dir, prefix = '', out = []) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    const rel = prefix + entry.name;
    const info = entry.isSymbolicLink() ? await stat(path) : entry;
    if (info.isDirectory()) await walk(path, `${rel}/`, out);
    else if (info.isFile()) out.push(rel);
  }
  return out;
}

/** The objects to store: key (below the version), the file whose bytes are sent, its headers and size. */
async function plan() {
  const version = JSON.parse(await readFile(join(SITE, 'manifest.json'), 'utf8')).version;
  const objects = [];
  for (const rel of await walk(SITE)) {
    const brotli = STORED_BROTLI.has(rel);
    const file = brotli ? join(BR, `${rel}.br`) : join(SITE, rel);
    const { size } = await stat(file).catch(() => {
      throw new Error(`missing ${file}: run "bun run check" in infra/texlive first`);
    });
    objects.push({ key: rel, file, size, type: typeOf(rel), encoding: brotli ? 'br' : null });
  }
  const rank = (o) => (o.key === 'manifest.json' ? 2 : o.key.startsWith('texmf/') ? 1 : 0);
  objects.sort((a, b) => rank(a) - rank(b) || (a.key < b.key ? -1 : 1));
  return { version, objects };
}

async function credentials() {
  const env = { ...process.env };
  const file = process.env.R2_ENV_FILE ?? join(homedir(), '.config/openleaf/r2-upload.env');
  const text = await readFile(file, 'utf8').catch(() => '');
  for (const line of text.split('\n')) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
    if (m && !env[m[1]]) env[m[1]] = m[2];
  }
  const missing = ['R2_ACCOUNT_ID', 'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY'].filter((k) => !env[k]);
  if (missing.length) throw new Error(`not set: ${missing.join(', ')} (environment or ${file})`);
  return { account: env.R2_ACCOUNT_ID, id: env.R2_ACCESS_KEY_ID, secret: env.R2_SECRET_ACCESS_KEY };
}

const enc = (s) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
const hmac = (key, data) => createHmac('sha256', key).update(data).digest();
const sha256 = (data) => createHash('sha256').update(data).digest('hex');

/** One signed request to R2's S3 interface (AWS Signature Version 4, region "auto"). */
async function s3(cred, method, path, { query = {}, headers = {}, body } = {}) {
  const host = `${cred.account}.r2.cloudflarestorage.com`;
  const now = new Date().toISOString().replace(/[-:]|\.\d{3}/g, '');
  const day = now.slice(0, 8);
  const all = { host, 'x-amz-content-sha256': 'UNSIGNED-PAYLOAD', 'x-amz-date': now };
  for (const [k, v] of Object.entries(headers)) if (v != null) all[k.toLowerCase()] = String(v).trim();
  const names = Object.keys(all).sort();
  const canonicalPath = path.split('/').map(enc).join('/');
  const canonicalQuery = Object.keys(query).sort().map((k) => `${enc(k)}=${enc(query[k])}`).join('&');
  const request = [method, canonicalPath, canonicalQuery, ...names.map((n) => `${n}:${all[n]}`), '', names.join(';'), 'UNSIGNED-PAYLOAD'].join('\n');
  const scope = `${day}/auto/s3/aws4_request`;
  const toSign = ['AWS4-HMAC-SHA256', now, scope, sha256(request)].join('\n');
  const key = hmac(hmac(hmac(hmac(`AWS4${cred.secret}`, day), 'auto'), 's3'), 'aws4_request');
  const signature = createHmac('sha256', key).update(toSign).digest('hex');
  const { host: _host, ...sent } = all;
  sent.authorization = `AWS4-HMAC-SHA256 Credential=${cred.id}/${scope}, SignedHeaders=${names.join(';')}, Signature=${signature}`;
  return fetch(`https://${host}${canonicalPath}${canonicalQuery ? `?${canonicalQuery}` : ''}`, { method, headers: sent, body });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** What the bucket holds below the version: key (without the version) to size. */
async function listed(cred, version) {
  const have = new Map();
  let token;
  do {
    const query = { 'list-type': '2', prefix: `${version}/`, 'max-keys': '1000', ...(token ? { 'continuation-token': token } : {}) };
    const res = await s3(cred, 'GET', `/${BUCKET}`, { query });
    const xml = await res.text();
    if (!res.ok) throw new Error(`list failed: ${res.status} ${xml.slice(0, 300)}`);
    for (const m of xml.matchAll(/<Contents>.*?<Key>(.*?)<\/Key>.*?<Size>(\d+)<\/Size>.*?<\/Contents>/gs)) {
      const key = m[1].replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'");
      have.set(key.slice(version.length + 1), Number(m[2]));
    }
    token = /<IsTruncated>true<\/IsTruncated>/.test(xml) ? /<NextContinuationToken>(.*?)<\/NextContinuationToken>/.exec(xml)?.[1] : undefined;
  } while (token);
  return have;
}

async function put(cred, version, o) {
  const body = await readFile(o.file);
  const md5 = createHash('md5').update(body).digest('hex');
  const headers = { 'cache-control': IMMUTABLE, 'content-type': o.type, 'content-encoding': o.encoding };
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await s3(cred, 'PUT', `/${BUCKET}/${version}/${o.key}`, { headers, body });
      const text = await res.text();
      if (res.ok) {
        const etag = (res.headers.get('etag') ?? '').replace(/"/g, '');
        if (etag && etag !== md5) throw new Error(`etag ${etag} is not the md5 ${md5}`);
        return;
      }
      if (res.status < 500 && res.status !== 429 && res.status !== 408) throw Object.assign(new Error(`${res.status} ${text.slice(0, 200)}`), { final: true });
      throw new Error(`${res.status} ${text.slice(0, 120)}`);
    } catch (error) {
      if (error.final || attempt >= 6) throw new Error(`${o.key}: ${error.message}`, { cause: error });
      await sleep(500 * 2 ** attempt);
    }
  }
}

const mb = (bytes) => (bytes / 1e6).toFixed(1);

const { version, objects } = await plan();
const total = objects.reduce((n, o) => n + o.size, 0);
console.log(`${objects.length} objects, ${mb(total)} MB, for ${BUCKET}/${version}/`);
if (DRY) {
  for (const o of objects.filter((x) => !x.key.startsWith('texmf/'))) console.log(`  ${o.key}  ${o.size}  ${o.type}${o.encoding ? `  ${o.encoding}` : ''}`);
  console.log(`  texmf/…  ${objects.filter((x) => x.key.startsWith('texmf/')).length} objects  application/octet-stream`);
  process.exit(0);
}

const cred = await credentials();
const have = await listed(cred, version);
const wrong = objects.filter((o) => have.has(o.key) && have.get(o.key) !== o.size);
const todo = objects.filter((o) => have.get(o.key) !== o.size);
const wanted = new Set(objects.map((o) => o.key));
const extra = [...have.keys()].filter((k) => !wanted.has(k)).length;
console.log(`in the bucket: ${have.size}; to send: ${todo.length} (${mb(todo.reduce((n, o) => n + o.size, 0))} MB); of another size: ${wrong.length}; not in the folder: ${extra}`);
if (VERIFY) process.exit(todo.length || extra ? 1 : 0);

const manifest = ONLY === null ? todo.find((o) => o.key === 'manifest.json') : undefined;
const queue = todo.filter((o) => o.key !== 'manifest.json' && (ONLY === null || o.key.startsWith(ONLY)));
const failures = [];
let done = 0;
let bytes = 0;
const started = Date.now();
const report = setInterval(() => {
  const seconds = (Date.now() - started) / 1000;
  console.log(`  ${done}/${queue.length} objects, ${mb(bytes)} MB, ${(bytes / 1e6 / seconds).toFixed(2)} MB/s, ${(done / seconds).toFixed(0)} objects/s, ${failures.length} failed`);
}, 15_000);
let next = 0;
await Promise.all(
  Array.from({ length: CONCURRENCY }, async () => {
    while (next < queue.length && failures.length < 50) {
      const o = queue[next++];
      try {
        await put(cred, version, o);
        done += 1;
        bytes += o.size;
      } catch (error) {
        failures.push(error.message);
      }
    }
  }),
);
clearInterval(report);
console.log(`sent ${done} of ${queue.length} objects, ${mb(bytes)} MB, in ${((Date.now() - started) / 1000).toFixed(0)} s`);
if (failures.length) {
  console.error(`${failures.length} failed (run the command again to send them):`);
  for (const f of failures.slice(0, 10)) console.error(`  ${f}`);
  process.exit(1);
}
if (manifest) {
  await put(cred, version, manifest);
  console.log('sent manifest.json, last');
}
console.log(`done: https://openleaf-tex.seba.zip/${version}/`);
