// The Drive simulator as an HTTP server, for end-to-end tests where two browser contexts must
// see the same Drive. Loads simulator.ts through Node's built-in type stripping (Node 24).
//
//   node libs/storage-gdrive/testing/server.mjs <port> [options]
//
// Options:
//   --token <token>[=<email>]   accept this token (repeatable), as <email> (default ada@example.test)
//   --token-pattern <regex>     accept every token matching it, as the default account
//   --account <email>[=<name>]  the default account (default ada@example.test=Ada Lovelace)
//
// Drive endpoints are served at the root, as Google serves them at https://www.googleapis.com:
// point createDriveStore's baseUrl at http://localhost:<port>. CORS is open, and Location and
// Range are exposed, so a page on another port can call it.
//
// Control endpoints, under /__sim/ (answered even while "down"):
//   GET  /__sim/health                    200 "ok"
//   POST /__sim/reset                     forget everything
//   POST /__sim/tokens                    {"token","email"?,"name"?,"lifetimeMs"?}: accept a token
//   POST /__sim/reject-tokens             {"on":true|false}: every token answers 401 while on
//   POST /__sim/down                      {"on":true|false}: drop every Drive connection while on
//   POST /__sim/storage-full              {"on":true|false}: content writes answer 403 storageQuotaExceeded
//   POST /__sim/fail                      {"status","reason","message"?,"domain"?,"on"?,"times"?}
//   POST /__sim/rate-limit                {"times"?,"kind"?: "429"|"403-user"|"403-project"}
//   GET  /__sim/files                     every file (trashed included), without content
//   GET  /__sim/files/<id>/content        the file's bytes
//   PUT  /__sim/files/<id>/content        another device writes these bytes
//   POST /__sim/files/<id>/rename         {"name"}
//   POST /__sim/files/<id>/trash          the user trashes it in Drive
//   POST /__sim/files/<id>/delete         deleted for good
//   POST /__sim/files/<id>/revoke-grant   the user removed the app's access to it
//   GET  /__sim/requests                  every Drive request answered so far
//   POST /__sim/requests/clear
import { createServer } from 'node:http';
import { DriveSimulator, SIM_DEFAULT_ACCOUNT } from './simulator.ts';

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
  'access-control-allow-headers': 'Authorization, Content-Type, Content-Range, X-Upload-Content-Type, X-Upload-Content-Length',
  'access-control-expose-headers': 'Location, Range, Content-Length',
  'access-control-max-age': '600',
};

function parseArgs(argv) {
  const [portText, ...rest] = argv;
  const port = Number(portText);
  if (!Number.isInteger(port) || port <= 0 || port > 65535) {
    throw new Error('usage: node server.mjs <port> [--token t[=email]] [--token-pattern regex] [--account email[=name]]');
  }
  const tokens = [];
  let pattern = null;
  let account = SIM_DEFAULT_ACCOUNT;
  for (let i = 0; i < rest.length; i++) {
    const flag = rest[i];
    const value = rest[i + 1];
    if (value === undefined) throw new Error(`${flag} needs a value`);
    i++;
    if (flag === '--token') {
      const [token, email] = value.split('=');
      tokens.push({ token, email: email || null });
    } else if (flag === '--token-pattern') {
      pattern = new RegExp(value);
    } else if (flag === '--account') {
      const [email, name] = value.split('=');
      account = { email, name: name || null };
    } else {
      throw new Error(`unknown option ${flag}`);
    }
  }
  return { port, tokens, pattern, account };
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => resolve(new Uint8Array(Buffer.concat(chunks))));
    req.on('error', reject);
  });
}

function send(res, status, headers, body) {
  res.writeHead(status, { ...CORS, ...headers });
  res.end(body && body.length > 0 ? Buffer.from(body.buffer, body.byteOffset, body.byteLength) : undefined);
}

function sendJson(res, status, value) {
  send(res, status, { 'content-type': 'application/json; charset=UTF-8' }, new TextEncoder().encode(JSON.stringify(value)));
}

function parseJson(body) {
  if (body.length === 0) return {};
  return JSON.parse(new TextDecoder().decode(body));
}

function control(sim, method, path, body, res, accountFor) {
  const ok = () => sendJson(res, 200, { ok: true });
  if (path === '/__sim/health') return send(res, 200, { 'content-type': 'text/plain' }, new TextEncoder().encode('ok'));
  if (method === 'POST' && path === '/__sim/reset') return sim.reset(), ok();
  if (method === 'POST' && path === '/__sim/tokens') {
    const { token, email, name, lifetimeMs } = parseJson(body);
    if (typeof token !== 'string' || token === '') return sendJson(res, 400, { error: 'token is required' });
    sim.addToken(token, accountFor(email, name), typeof lifetimeMs === 'number' ? lifetimeMs : null);
    return ok();
  }
  if (method === 'POST' && path === '/__sim/reject-tokens') return sim.rejectTokens(parseJson(body).on !== false), ok();
  if (method === 'POST' && path === '/__sim/down') return sim.setDown(parseJson(body).on !== false), ok();
  if (method === 'POST' && path === '/__sim/storage-full') return sim.setStorageFull(parseJson(body).on !== false), ok();
  if (method === 'POST' && path === '/__sim/fail') {
    const { times, ...failure } = parseJson(body);
    sim.failNext(failure, typeof times === 'number' ? times : 1);
    return ok();
  }
  if (method === 'POST' && path === '/__sim/rate-limit') {
    const { times, kind } = parseJson(body);
    sim.rateLimitNext(typeof times === 'number' ? times : 1, kind ?? '429');
    return ok();
  }
  if (method === 'GET' && path === '/__sim/files') {
    return sendJson(res, 200, sim.allFiles().map(({ bytes: _bytes, ...meta }) => meta));
  }
  if (method === 'GET' && path === '/__sim/requests') return sendJson(res, 200, sim.requests);
  if (method === 'POST' && path === '/__sim/requests/clear') return (sim.requests.length = 0), ok();
  const m = /^\/__sim\/files\/([^/]+)\/(content|rename|trash|delete|revoke-grant)$/.exec(path);
  if (m) {
    const id = decodeURIComponent(m[1]);
    const action = m[2];
    if (!sim.file(id)) return sendJson(res, 404, { error: `no file ${id}` });
    if (action === 'content' && method === 'GET') {
      return send(res, 200, { 'content-type': 'application/octet-stream' }, sim.file(id).bytes);
    }
    if (action === 'content' && method === 'PUT') return sendJson(res, 200, strip(sim.writeBehind(id, body)));
    if (method !== 'POST') return sendJson(res, 405, { error: 'method not allowed' });
    if (action === 'rename') return sendJson(res, 200, strip(sim.renameBehind(id, String(parseJson(body).name))));
    if (action === 'trash') return sendJson(res, 200, strip(sim.trashBehind(id)));
    if (action === 'delete') return sim.deleteBehind(id), ok();
    if (action === 'revoke-grant') return sim.revokeAppGrant(id), ok();
  }
  return sendJson(res, 404, { error: `no control endpoint ${method} ${path}` });
}

function strip({ bytes: _bytes, ...meta }) {
  return meta;
}

function main() {
  const { port, tokens, pattern, account } = parseArgs(process.argv.slice(2));
  const sim = new DriveSimulator({ origin: `http://localhost:${port}`, defaultAccount: account, ...(pattern ? { acceptTokenPattern: pattern } : {}) });
  const accountFor = (email, name) => (typeof email === 'string' && email !== '' ? { email, name: typeof name === 'string' ? name : null } : account);
  for (const { token, email } of tokens) sim.addToken(token, accountFor(email, null));

  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? '/', `http://${req.headers.host ?? `localhost:${port}`}`);
      if (req.method === 'OPTIONS') return send(res, 204, {}, null);
      const body = await readBody(req);
      if (url.pathname.startsWith('/__sim/')) return control(sim, req.method ?? 'GET', url.pathname, body, res, accountFor);
      // "Down": the connection drops without an answer, so the browser's fetch rejects.
      if (sim.isDown()) return req.socket.destroy();
      const headers = {};
      for (const [key, value] of Object.entries(req.headers)) {
        if (value !== undefined) headers[key] = Array.isArray(value) ? value.join(', ') : value;
      }
      const answer = sim.handle({ method: req.method ?? 'GET', url: url.toString(), headers, body });
      send(res, answer.status, answer.headers, answer.body);
    } catch (error) {
      sendJson(res, 500, { error: String(error instanceof Error ? error.message : error) });
    }
  });
  // This machine only: the control endpoints and open CORS must not be reachable from the network.
  server.listen(port, 'localhost', () => {
    process.stdout.write(`drive simulator listening on http://localhost:${port}\n`);
  });
  const stop = () => server.close(() => process.exit(0));
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

main();
