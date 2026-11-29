// Static server for the Drive share spike. No dependencies.
// Serves web/ at http://localhost:5173 (the OAuth client's authorized origin).
//
// /config.local.js is special: if web/config.local.js exists it is served;
// otherwise the server answers 200 with `export default null`, so the page can
// show "config missing" without a 404 in the console.
// Set SPIKE_HIDE_LOCAL_CONFIG=1 to pretend the file is absent (used by smoke.mjs).
import http from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(fileURLToPath(new URL('.', import.meta.url)), 'web');
const port = Number(process.env.PORT ?? 5173);
const hideLocalConfig = process.env.SPIKE_HIDE_LOCAL_CONFIG === '1';

const types = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
};

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${port}`);
  let path = decodeURIComponent(url.pathname);
  if (path === '/') path = '/index.html';
  if (path === '/favicon.ico') {
    res.writeHead(204).end();
    return;
  }
  const file = normalize(join(root, path));
  if (!file.startsWith(root)) {
    res.writeHead(403).end('forbidden');
    return;
  }
  if (path === '/config.local.js' && (hideLocalConfig || !(await exists(file)))) {
    res.writeHead(200, { 'content-type': types['.js'], 'cache-control': 'no-store' });
    res.end('// config.local.js not found: copy config.example.js to config.local.js\nexport default null;\n');
    return;
  }
  try {
    const body = await readFile(file);
    res.writeHead(200, {
      'content-type': types[extname(file)] ?? 'application/octet-stream',
      'cache-control': 'no-store',
    });
    res.end(body);
  } catch {
    res.writeHead(404, { 'content-type': 'text/plain' }).end('not found');
  }
});

async function exists(p) {
  try {
    return (await stat(p)).isFile();
  } catch {
    return false;
  }
}

server.listen(port, 'localhost', () => {
  console.log(`Drive share spike: http://localhost:${port}`);
});
