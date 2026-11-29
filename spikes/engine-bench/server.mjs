// Static server for the engine bench. Sends NO COOP/COEP headers on purpose.
//   /                 -> web/
//   /busytex/*        -> vendor/busytex/* (engine assets, symlinks into the shared cache)
//   /lib/texlyre-busytex.js -> the npm wrapper's bundled ESM build
//   /api/project/<n>  -> JSON list of a test project's files (base64)
//   /remote/<fmt>/<name> -> caching proxy to the TeXlyre on-demand TeX Live endpoint.
//                           Each upstream file is fetched once, one at a time, and cached
//                           on disk (404s too). Every request is appended to results/ondemand.jsonl.
//   /__stats, /__stats/reset -> bytes and request counters since the last reset.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 5181);
const UPSTREAM = process.env.REMOTE_UPSTREAM || 'https://texlive2026.texlyre.org';
const REMOTE_CACHE = path.join(os.homedir(), '.cache', 'texwasm-spikes', 'texlyre-remote', new URL(UPSTREAM).host);
const ONDEMAND_LOG = path.join(ROOT, 'results', 'ondemand.jsonl');
const OFFLINE = process.env.REMOTE_OFFLINE === '1'; // serve only from cache, never hit upstream
fs.mkdirSync(REMOTE_CACHE, { recursive: true });
fs.mkdirSync(path.dirname(ONDEMAND_LOG), { recursive: true });

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript',
  '.wasm': 'application/wasm', '.json': 'application/json', '.data': 'application/octet-stream',
  '.txt': 'text/plain', '.png': 'image/png',
};

let stats = freshStats();
let label = null; // run label set by the bench runner, written into ondemand.jsonl
function freshStats() {
  return { since: Date.now(), requests: 0, bytes: 0, remote: { requests: 0, hits200: 0, misses404: 0, bytes: 0, upstreamFetches: 0 }, byPath: {} };
}
function count(urlPath, bytes) {
  stats.requests++; stats.bytes += bytes;
  const key = urlPath.startsWith('/remote/') ? '/remote/*' : urlPath;
  const e = (stats.byPath[key] ||= { n: 0, bytes: 0 });
  e.n++; e.bytes += bytes;
}

function send(res, urlPath, status, body, type, extra = {}) {
  const buf = Buffer.isBuffer(body) ? body : Buffer.from(body);
  res.writeHead(status, { 'Content-Type': type || 'application/octet-stream', 'Content-Length': buf.length, 'Cache-Control': 'no-store', ...extra });
  res.end(buf);
  count(urlPath, buf.length);
}

function serveFile(res, urlPath, file) {
  let st;
  try { st = fs.statSync(file); } catch { return send(res, urlPath, 404, 'not found', 'text/plain'); }
  if (st.isDirectory()) return send(res, urlPath, 404, 'not found', 'text/plain');
  res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Content-Length': st.size, 'Cache-Control': 'no-store' });
  fs.createReadStream(file).pipe(res);
  count(urlPath, st.size);
}

function safeJoin(base, rel) {
  const p = path.resolve(base, '.' + path.sep + decodeURIComponent(rel));
  if (!p.startsWith(base)) return null;
  return p;
}

function listProject(name) {
  const dir = safeJoin(path.join(ROOT, 'projects'), name);
  if (!dir || !fs.existsSync(dir)) return null;
  const out = [];
  const walk = (d) => {
    for (const ent of fs.readdirSync(d, { withFileTypes: true })) {
      const full = path.join(d, ent.name);
      if (ent.isDirectory()) walk(full);
      else out.push({ path: path.relative(dir, full).split(path.sep).join('/'), b64: fs.readFileSync(full).toString('base64') });
    }
  };
  walk(dir);
  return out;
}

// One upstream fetch at a time.
let chain = Promise.resolve();
function upstreamOnce(fmt, name) {
  const key = `${fmt}/${encodeURIComponent(name)}`;
  const file = path.join(REMOTE_CACHE, fmt, encodeURIComponent(name));
  const miss = file + '.404';
  const job = chain.then(async () => {
    if (fs.existsSync(file)) return { status: 200, body: fs.readFileSync(file), cache: 'hit' };
    if (fs.existsSync(miss)) return { status: 404, body: Buffer.alloc(0), cache: 'hit' };
    if (OFFLINE) return { status: 404, body: Buffer.alloc(0), cache: 'offline-miss' };
    const t0 = Date.now();
    const r = await fetch(`${UPSTREAM}/${key}`, { headers: { 'User-Agent': 'texwasm-bench' } });
    stats.remote.upstreamFetches++;
    const body = Buffer.from(await r.arrayBuffer());
    fs.mkdirSync(path.dirname(file), { recursive: true });
    if (r.status === 200 && body.length > 0) {
      fs.writeFileSync(file + `.${process.pid}.part`, body); fs.renameSync(file + `.${process.pid}.part`, file);
    } else if (r.status === 404) fs.writeFileSync(miss, '');
    return { status: r.status, body, cache: 'miss', upstream_ms: Date.now() - t0 };
  });
  chain = job.catch(() => {});
  return job;
}

const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, `http://localhost:${PORT}`);
  const p = u.pathname;
  try {
    if (p === '/__stats') return send(res, p, 200, JSON.stringify(stats), 'application/json');
    if (p === '/__stats/reset') { stats = freshStats(); label = u.searchParams.get('label'); return send(res, p, 200, '{}', 'application/json'); }
    if (p.startsWith('/remote/')) {
      const [, , fmt, ...rest] = p.split('/');
      const name = decodeURIComponent(rest.join('/'));
      const t0 = Date.now();
      const r = await upstreamOnce(fmt, name);
      stats.remote.requests++;
      if (r.status === 200) { stats.remote.hits200++; stats.remote.bytes += r.body.length; } else stats.remote.misses404++;
      fs.appendFileSync(ONDEMAND_LOG, JSON.stringify({ at: new Date().toISOString(), run: label, fmt, name, status: r.status, bytes: r.body.length, cache: r.cache, upstream_ms: r.upstream_ms ?? null, ms: Date.now() - t0 }) + '\n');
      return send(res, p, r.status === 200 ? 200 : 404, r.body, 'application/octet-stream');
    }
    if (p.startsWith('/api/project/')) {
      const files = listProject(p.slice('/api/project/'.length));
      if (!files) return send(res, p, 404, 'no project', 'text/plain');
      return send(res, p, 200, JSON.stringify(files), 'application/json');
    }
    if (p === '/lib/texlyre-busytex.js') return serveFile(res, p, path.join(ROOT, 'node_modules', 'texlyre-busytex', 'dist', 'index.js'));
    if (p.startsWith('/busytex/')) {
      const f = safeJoin(path.join(ROOT, 'vendor', 'busytex'), p.slice('/busytex/'.length));
      return f ? serveFile(res, p, f) : send(res, p, 403, 'no', 'text/plain');
    }
    const f = safeJoin(path.join(ROOT, 'web'), p === '/' ? 'index.html' : p.slice(1));
    return f ? serveFile(res, p, f) : send(res, p, 403, 'no', 'text/plain');
  } catch (e) {
    console.error(e);
    if (!res.headersSent) send(res, p, 500, String(e), 'text/plain');
  }
});
server.listen(PORT, '127.0.0.1', () => console.log(`engine-bench server on http://localhost:${PORT} (no COOP/COEP; remote upstream ${UPSTREAM}${OFFLINE ? ', OFFLINE' : ''})`));
