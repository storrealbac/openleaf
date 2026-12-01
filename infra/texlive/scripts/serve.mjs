import { appendFileSync, createReadStream, readFileSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join, normalize, relative, resolve } from 'node:path';
import { SITE, VENDOR, arg, sizesOf } from './lib.mjs';

const ROOT = resolve(arg('--root', SITE));
const PORT = Number(arg('--port', process.env.PORT || 5190));
const DELAY = Number(arg('--delay', 0));
const BROTLI = !process.argv.includes('--no-brotli');
const LOG = arg('--log');

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json',
  '.wasm': 'application/wasm',
  '.gz': 'application/gzip',
  '.txt': 'text/plain; charset=utf-8',
};

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, HEAD, OPTIONS',
  'access-control-allow-headers': '*',
  'access-control-expose-headers': 'Content-Length, Content-Encoding',
  'access-control-max-age': '86400',
  vary: 'Accept-Encoding',
};

function brFile(file) {
  sizesOf(file);
  return join(VENDOR, '.br-cache', relative(VENDOR, file) + '.br');
}

function handle(req, res) {
  const at = Date.now();
  let rel;
  try {
    rel = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  } catch {
    res.writeHead(400, CORS).end();
    return;
  }
  const log = (status, raw, sent, encoding) => {
    if (LOG) appendFileSync(LOG, `${JSON.stringify({ at, path: rel, status, raw, sent, encoding })}\n`);
  };
  if (req.method === 'OPTIONS') {
    res.writeHead(204, CORS).end();
    return log(204, 0, 0, null);
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, CORS).end();
    return log(405, 0, 0, null);
  }
  const file = normalize(join(ROOT, rel));
  if (file !== ROOT && !file.startsWith(ROOT + '/')) {
    res.writeHead(403, CORS).end();
    return log(403, 0, 0, null);
  }
  let st;
  try {
    st = statSync(file);
  } catch {
    st = null;
  }
  if (!st || !st.isFile()) {
    res.writeHead(404, CORS).end();
    return log(404, 0, 0, null);
  }
  const headers = {
    ...CORS,
    'content-type': TYPES[extname(file)] || 'application/octet-stream',
    'cache-control': 'no-store',
  };
  const wantsBr = BROTLI && /\bbr\b/.test(String(req.headers['accept-encoding'] || '')) && !file.endsWith('.gz');
  if (wantsBr) {
    const body = readFileSync(brFile(file));
    res.writeHead(200, { ...headers, 'content-encoding': 'br', 'content-length': body.length });
    res.end(req.method === 'HEAD' ? undefined : body);
    return log(200, st.size, body.length, 'br');
  }
  res.writeHead(200, { ...headers, 'content-length': st.size });
  if (req.method === 'HEAD') res.end();
  else createReadStream(file).pipe(res);
  return log(200, st.size, st.size, null);
}

const server = createServer((req, res) => {
  if (DELAY > 0) setTimeout(() => handle(req, res), DELAY);
  else handle(req, res);
});
server.on('error', (e) => {
  console.error(`serve: ${e.message}`);
  process.exit(1);
});
server.listen(PORT, () => {
  console.log(`serving ${ROOT} on http://localhost:${server.address().port}/ (delay ${DELAY} ms, brotli ${BROTLI ? 'on' : 'off'})`);
});
