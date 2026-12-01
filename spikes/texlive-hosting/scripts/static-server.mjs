import { createServer } from 'node:http';
import { createReadStream, statSync, appendFileSync, mkdirSync } from 'node:fs';
import { join, normalize, dirname, extname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(dirname(fileURLToPath(import.meta.url)));
const ROOT = join(HERE, 'vendor', 'site');
const LOG = join(HERE, 'results', 'requests.local.jsonl');
const PORT = Number(process.argv[2] || 5184);
const DELAY = Number(process.argv[3] || 0);
mkdirSync(dirname(LOG), { recursive: true });

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.wasm': 'application/wasm', '.json': 'application/json', '.txt': 'text/plain' };

createServer((req, res) => {
  if (DELAY && req.url.startsWith('/texmf/') && !req.headers['x-delayed']) { req.headers['x-delayed'] = '1'; setTimeout(() => handler(req, res), DELAY); return; }
  handler(req, res);
}).listen(PORT, '127.0.0.1', () => console.log(`static server on http://127.0.0.1:${PORT}/ root=${ROOT} delay=${DELAY}`));

function handler(req, res) {
  const url = new URL(req.url, 'http://x');
  let rel = decodeURIComponent(url.pathname);
  if (rel.endsWith('/')) rel += 'index.html';
  const file = normalize(join(ROOT, rel));
  const at = Date.now();
  const done = (status, bytes) => appendFileSync(LOG, JSON.stringify({ at, path: rel, status, bytes }) + '\n');
  if (!file.startsWith(ROOT)) { res.writeHead(403).end(); return done(403, 0); }
  let st;
  try { st = statSync(file); } catch { res.writeHead(404, { 'access-control-allow-origin': '*' }).end(); return done(404, 0); }
  if (!st.isFile()) { res.writeHead(404).end(); return done(404, 0); }
  res.writeHead(200, {
    'content-type': TYPES[extname(file)] || 'application/octet-stream',
    'content-length': st.size,
    'access-control-allow-origin': '*',
    'cache-control': 'no-store',
  });
  createReadStream(file).pipe(res);
  done(200, st.size);
}
