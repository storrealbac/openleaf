#!/usr/bin/env node
// Serves build/client the way the production host will (Cloudflare static assets,
// see wrangler.jsonc): static files; the rewrites in public/_redirects (the editor's
// pages get __spa-fallback.html, status 200, through its address /__spa-fallback: the host
// redirects a rewrite that names the .html file); anything else 404.html, status 404; and the
// response headers of build/client/_headers when there is one (written only for a release).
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

/** `/p/*  /__spa-fallback  200` lines: a path, or a prefix ending in `*`. */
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
  const candidates = [join(root, clean), join(root, clean, 'index.html'), join(root, `${clean}.html`)];
  for (const candidate of candidates) {
    if (!candidate.startsWith(root)) continue;
    const info = await stat(candidate).catch(() => null);
    if (info?.isFile()) return { path: candidate, status: 200 };
  }
  const rewrite = rewriteOf(urlPath);
  if (rewrite) {
    // As the host does (seen on Cloudflare on 2026-11-30, with html_handling "auto-trailing-slash"):
    // a page is served at its address without ".html", and a rewrite that names "/page.html" is
    // answered with a redirect to "/page", which changes the address the app then reads.
    if (rewrite.to.endsWith('.html')) return { redirect: rewrite.to.slice(0, -'.html'.length) };
    return { path: join(root, `${rewrite.to}.html`), status: rewrite.status };
  }
  return { path: join(root, '404.html'), status: 404 };
}

/**
 * build/client/_headers, when the release step wrote one (infra/release/make-headers.mjs; the
 * normal and test builds have none, and then nothing changes). The host's rules, as Cloudflare
 * documents them: a path or a pattern with one `*`, rules in file order, a header set twice
 * joined with ", ", and `! Name` removing what an earlier rule set.
 * https://developers.cloudflare.com/pages/configuration/headers/
 */
const headerRules = (() => {
  let text;
  try {
    text = readFileSync(join(root, '_headers'), 'utf8');
  } catch {
    return [];
  }
  const rules = [];
  for (const line of text.split('\n')) {
    if (!line.trim() || line.trim().startsWith('#')) continue;
    if (!/^\s/.test(line)) {
      rules.push({ pattern: line.trim(), set: [], detach: [] });
      continue;
    }
    const rule = rules.at(-1);
    const trimmed = line.trim();
    if (!rule) continue;
    if (trimmed.startsWith('! ')) rule.detach.push(trimmed.slice(2).trim().toLowerCase());
    else {
      const colon = trimmed.indexOf(':');
      if (colon > 0) rule.set.push([trimmed.slice(0, colon).trim().toLowerCase(), trimmed.slice(colon + 1).trim()]);
    }
  }
  return rules;
})();

function headersFor(urlPath) {
  const out = {};
  for (const rule of headerRules) {
    const star = rule.pattern.indexOf('*');
    const match = star < 0 ? urlPath === rule.pattern : urlPath.startsWith(rule.pattern.slice(0, star)) && urlPath.endsWith(rule.pattern.slice(star + 1));
    if (!match) continue;
    for (const name of rule.detach) delete out[name];
    for (const [name, value] of rule.set) out[name] = out[name] ? `${out[name]}, ${value}` : value;
  }
  return out;
}

createServer(async (req, res) => {
  const urlPath = new URL(req.url ?? '/', 'http://localhost').pathname;
  const { path, status, redirect } = await fileFor(urlPath);
  if (redirect) {
    res.writeHead(307, { location: redirect }).end();
    return;
  }
  res.writeHead(status, { ...headersFor(urlPath), 'content-type': types[extname(path)] ?? 'application/octet-stream' });
  createReadStream(path).pipe(res);
}).listen(port, '127.0.0.1', () => {
  console.log(`serving ${root} on http://127.0.0.1:${port}`);
});
