// Static server for the TeX asset site built by infra/texlive, on its own origin
// (port 5191) so the tests exercise the production setup: app and TeX assets on
// different origins. Sends `Access-Control-Allow-Origin: *` and no COOP/COEP.
//
// Test hooks, all under /__control/ (simple GET/POST, so no CORS preflight):
//   GET  /__control/log          -> JSON array of { method, path, status } since the last reset
//   POST /__control/reset        -> clears the log
//   POST /__control/block?prefix=/texmf/  -> requests under the prefix get their socket destroyed
//   POST /__control/stall?prefix=/engine/ -> requests under the prefix get the headers and the first bytes, then nothing
//   POST /__control/cut?prefix=/core/     -> requests under the prefix get the first half, then their socket destroyed
//   POST /__control/unblock      -> ends all three
//
// The folder is TEX_ASSETS_DIR when set, else infra/texlive/vendor/site.
//
// Usage: node scripts/asset-server.mjs [--port 5191] [--root <site folder>]
import { createReadStream, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, extname, join, normalize, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const PKG = dirname(dirname(fileURLToPath(import.meta.url)));
export const DEFAULT_ROOT = resolve(PKG, '..', '..', 'infra', 'texlive', 'vendor', 'site');
export const DEFAULT_PORT = 5191;

/** The asset site folder: TEX_ASSETS_DIR when set (relative to the working directory), else DEFAULT_ROOT. */
export function assetsRoot() {
  const env = process.env['TEX_ASSETS_DIR'];
  return env ? resolve(env) : DEFAULT_ROOT;
}

const TYPES = {
  '.wasm': 'application/wasm',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.gz': 'application/gzip',
  '.txt': 'text/plain; charset=utf-8',
};

/**
 * @param {{ port?: number, root?: string, host?: string }} [options]
 * @returns {Promise<{ url: string, close: () => Promise<void> }>}
 */
export function startAssetServer(options = {}) {
  const port = options.port ?? DEFAULT_PORT;
  const root = resolve(options.root ?? assetsRoot());
  const host = options.host ?? '127.0.0.1';
  /** @type {{ method: string, path: string, status: number }[]} */
  let log = [];
  /** @type {string | null} */
  let blocked = null;
  /** @type {string | null} */
  let stalled = null;
  /** @type {string | null} */
  let cut = null;

  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', `http://${host}`);
    const path = decodeURIComponent(url.pathname);
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Headers', '*');
    if (req.method === 'OPTIONS') {
      res.writeHead(204).end();
      return;
    }
    if (path.startsWith('/__control/')) {
      res.setHeader('Cache-Control', 'no-store');
      if (path === '/__control/log') {
        res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(log));
      } else if (path === '/__control/reset') {
        log = [];
        res.writeHead(204).end();
      } else if (path === '/__control/block') {
        blocked = url.searchParams.get('prefix') ?? '/';
        res.writeHead(204).end();
      } else if (path === '/__control/stall') {
        stalled = url.searchParams.get('prefix') ?? '/';
        res.writeHead(204).end();
      } else if (path === '/__control/cut') {
        cut = url.searchParams.get('prefix') ?? '/';
        res.writeHead(204).end();
      } else if (path === '/__control/unblock') {
        blocked = null;
        stalled = null;
        cut = null;
        res.writeHead(204).end();
      } else res.writeHead(404).end();
      return;
    }
    const entry = { method: req.method ?? 'GET', path, status: 0 };
    log.push(entry);
    if (blocked !== null && path.startsWith(blocked)) {
      req.socket.destroy(); // a real network failure, not an HTTP error
      return;
    }
    const file = normalize(join(root, path));
    if (!file.startsWith(root + sep)) {
      entry.status = 403;
      res.writeHead(403).end();
      return;
    }
    let size;
    try {
      const st = statSync(file);
      if (!st.isFile()) throw new Error('not a file');
      size = st.size;
    } catch {
      entry.status = 404;
      res.writeHead(404).end();
      return;
    }
    entry.status = 200;
    // Nothing is HTTP-cached, so every download the adapter makes reaches this log
    // and a blocked prefix really blocks it.
    const cache = 'no-store';
    res.writeHead(200, {
      'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream',
      'Content-Length': String(size),
      'Cache-Control': cache,
    });
    if (req.method === 'HEAD') res.end();
    else if (stalled !== null && path.startsWith(stalled)) createReadStream(file, { end: 1023 }).pipe(res, { end: false });
    else if (cut !== null && path.startsWith(cut)) {
      const half = createReadStream(file, { end: Math.floor(size / 2) });
      half.on('end', () => req.socket.destroy());
      half.pipe(res, { end: false });
    } else createReadStream(file).pipe(res);
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      resolve({
        url: `http://${host}:${port}/`,
        close: () => new Promise((done) => { server.closeAllConnections(); server.close(() => done()); }),
      });
    });
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const arg = (name) => {
    const i = process.argv.indexOf(name);
    return i > 0 ? process.argv[i + 1] : undefined;
  };
  const { url } = await startAssetServer({ port: Number(arg('--port') ?? DEFAULT_PORT), root: arg('--root') });
  console.log(`serving ${arg('--root') ?? assetsRoot()} at ${url}`);
}
