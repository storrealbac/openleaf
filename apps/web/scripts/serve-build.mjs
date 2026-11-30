#!/usr/bin/env node
// Serves build/client the way the production host will (Cloudflare static assets,
// see wrangler.jsonc): static files; the rewrites in public/_redirects (the editor's
// pages get __spa-fallback.html, status 200); anything else 404.html, status 404.
// Usage: node scripts/serve-build.mjs [--port 5201]
import { createReadStream, readFileSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, join, normalize, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..', 'build', 'client');
const portFlag = process.argv.indexOf('--port');
const port = portFlag >= 0 ? Number(process.argv[portFlag + 1]) : 5201;
const types = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.data': 'text/x-script',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.wasm': 'application/wasm',
  '.woff2': 'font/woff2',
  '.zip': 'application/zip',
};

/** `/p/*  /__spa-fallback.html  200` lines: a path, or a prefix ending in `*`. */
const rewrites = readFileSync(join(root, '_redirects'), 'utf8')
  .split('\n')
  .map((line) => line.trim().split(/\s+/))
  .filter((parts) => parts.length >= 2 && parts[0] && !parts[0].startsWith('#'))
  .map(([from, to, status]) => ({ from, to, status: Number(status ?? 301) }));

function rewriteOf(urlPath) {
  for (const r of rewrites) {
    const match = r.from.endsWith('*') ? urlPath.startsWith(r.from.slice(0, -1)) : urlPath === r.from || urlPath === `${r.from}/`;
    if (match) return r;
  }
  return null;
}

async function fileFor(urlPath) {
  const clean = normalize(decodeURIComponent(urlPath)).replace(/^(\.\.[/\\])+/, '');
  const candidates = [join(root, clean), join(root, clean, 'index.html')];
  for (const candidate of candidates) {
    if (!candidate.startsWith(root)) continue;
    const info = await stat(candidate).catch(() => null);
    if (info?.isFile()) return { path: candidate, status: 200 };
  }
  const rewrite = rewriteOf(urlPath);
  if (rewrite) return { path: join(root, rewrite.to), status: rewrite.status };
  return { path: join(root, '404.html'), status: 404 };
}

createServer(async (req, res) => {
  const { path, status } = await fileFor(new URL(req.url ?? '/', 'http://localhost').pathname);
  res.writeHead(status, { 'content-type': types[extname(path)] ?? 'application/octet-stream' });
  createReadStream(path).pipe(res);
}).listen(port, '127.0.0.1', () => {
  console.log(`serving ${root} on http://127.0.0.1:${port}`);
});
