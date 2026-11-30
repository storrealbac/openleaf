// The Zotero simulator as an HTTP server, for end-to-end tests. Loads simulator.ts through Node's
// built-in type stripping (Node 24). Listens on localhost only.
//
//   node libs/refs-zotero/testing/server.mjs <port> [--user-items <n>] [--group-items <n>] [--empty]
//
// It starts with `seedFixture` (see SIM_FIXTURE in simulator.ts: Ada's keys, her library with
// nested collections, three groups) unless --empty. Point createZoteroSource's baseUrl at
// http://localhost:<port>. The Zotero API is served at the root, as https://api.zotero.org serves
// it, with Zotero's CORS headers, so a page on another port can call it.
//
// Control endpoints, under /__sim/ (answered even while "down"; bodies are JSON). <lib> is
// users/<userId> or groups/<groupId>:
//   GET  /__sim/health                        200 "ok"
//   GET  /__sim/fixture                       SIM_FIXTURE: user ids, group ids, keys, collection keys
//   POST /__sim/reset                         {"userItems"?,"groupItems"?,"empty"?}: back to the fixture
//   POST /__sim/users                         {"userId","username","displayName"}
//   POST /__sim/keys                          {"key","userId","library"?,"groups"?: "all"|"none"|[ids]}
//   POST /__sim/keys/<key>/revoke             the user revoked it on zotero.org: 403 Invalid key from now on
//   POST /__sim/groups                        {"id","name","owner","members"?}
//   POST /__sim/groups/<id>/delete            the group is gone: 404
//   POST /__sim/groups/<id>/members           {"members":[ids]} besides the owner
//   GET  /__sim/<lib>                         {"version","items","regularItems","collections":[keys]}
//   POST /__sim/<lib>/items                   an item (SimItemInput): {"key"}
//   POST /__sim/<lib>/items/generate          {"count","collection"?,"citationKeys"?}: {"keys"}
//   POST /__sim/<lib>/items/<key>/update      fields to change
//   POST /__sim/<lib>/items/<key>/delete
//   POST /__sim/<lib>/items/clear             removes every item of the library
//   POST /__sim/<lib>/collections             {"name","parent"?,"key"?}: {"key"}
//   POST /__sim/<lib>/collections/<key>/rename {"name"}
//   POST /__sim/<lib>/collections/<key>/delete
//   POST /__sim/<lib>/change-after            {"pages"}: the library changes after that many export pages
//   POST /__sim/backoff                       {"seconds": n | null}: Backoff on every answer
//   POST /__sim/wait                          {"status":429|503,"retryAfterSeconds": n | null,"times"?}
//   POST /__sim/fail                          {"status","body"?,"times"?}
//   POST /__sim/drop                          {"times"?}: the next requests lose their connection
//   POST /__sim/down                          {"on":true|false}: every connection drops while on
//   POST /__sim/delay                         {"ms"}: every answer waits this long
//   GET  /__sim/requests                      every API request so far (path, query, key, status, dropped)
//   POST /__sim/requests/clear
import { createServer } from 'node:http';
import { SIM_FIXTURE, ZoteroSimulator, seedFixture } from './simulator.ts';

function parseArgs(argv) {
  const [portText, ...rest] = argv;
  const port = Number(portText);
  if (!Number.isInteger(port) || port <= 0 || port > 65535) throw new Error('usage: node server.mjs <port> [--user-items n] [--group-items n] [--empty]');
  const seed = { userItems: undefined, groupItems: undefined, empty: false };
  for (let i = 0; i < rest.length; i++) {
    const flag = rest[i];
    if (flag === '--empty') {
      seed.empty = true;
      continue;
    }
    const value = Number(rest[++i]);
    if (!Number.isInteger(value) || value < 0) throw new Error(`${flag} needs a whole number`);
    if (flag === '--user-items') seed.userItems = value;
    else if (flag === '--group-items') seed.groupItems = value;
    else throw new Error(`unknown option ${flag}`);
  }
  return { port, seed };
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

const CONTROL_CORS = { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'GET, POST, OPTIONS', 'access-control-allow-headers': 'Content-Type' };

function sendJson(res, status, value) {
  res.writeHead(status, { ...CONTROL_CORS, 'content-type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(value));
}

function seedInto(sim, seed) {
  sim.reset();
  if (!seed.empty) seedFixture(sim, { ...(seed.userItems !== undefined ? { userItems: seed.userItems } : {}), ...(seed.groupItems !== undefined ? { groupItems: seed.groupItems } : {}) });
}

function control(sim, method, path, text, res, defaults) {
  const body = text === '' ? {} : JSON.parse(text);
  const ok = (value = { ok: true }) => sendJson(res, 200, value);
  const post = method === 'POST';
  if (path === '/__sim/health') {
    res.writeHead(200, { ...CONTROL_CORS, 'content-type': 'text/plain' });
    return res.end('ok');
  }
  if (method === 'GET' && path === '/__sim/fixture') return ok(SIM_FIXTURE);
  if (post && path === '/__sim/reset') {
    seedInto(sim, { userItems: body.userItems ?? defaults.userItems, groupItems: body.groupItems ?? defaults.groupItems, empty: body.empty ?? defaults.empty });
    return ok();
  }
  if (post && path === '/__sim/users') return sim.addUser(body), ok();
  if (post && path === '/__sim/keys') return sim.addKey(body.key, body.userId, { library: body.library, groups: body.groups }), ok();
  if (post && path === '/__sim/groups') return sim.addGroup(body.id, { name: body.name, owner: body.owner, members: body.members }), ok();
  if (post && path === '/__sim/backoff') return sim.setBackoff(body.seconds ?? null), ok();
  if (post && path === '/__sim/wait') return sim.waitNext({ status: body.status, retryAfterSeconds: body.retryAfterSeconds ?? null, times: body.times }), ok();
  if (post && path === '/__sim/fail') return sim.failNext({ status: body.status, body: body.body, times: body.times }), ok();
  if (post && path === '/__sim/drop') return sim.dropNext(body.times ?? 1), ok();
  if (post && path === '/__sim/down') return sim.setDown(body.on !== false), ok();
  if (post && path === '/__sim/delay') return sim.setDelay(Number(body.ms) || 0), ok();
  if (method === 'GET' && path === '/__sim/requests') return ok(sim.requests);
  if (post && path === '/__sim/requests/clear') return (sim.requests.length = 0), ok();
  let m = /^\/__sim\/keys\/([^/]+)\/revoke$/.exec(path);
  if (post && m) return sim.revokeKey(decodeURIComponent(m[1])), ok();
  m = /^\/__sim\/groups\/(\d+)\/(delete|members)$/.exec(path);
  if (post && m) {
    if (m[2] === 'delete') return sim.removeGroup(Number(m[1])), ok();
    return sim.setGroupMembers(Number(m[1]), body.members ?? []), ok();
  }
  m = /^\/__sim\/((?:users|groups)\/\d+)(\/.*)?$/.exec(path);
  if (m) {
    const lib = m[1];
    const rest = m[2] ?? '';
    if (method === 'GET' && rest === '') {
      return ok({ version: sim.version(lib), items: sim.itemCount(lib), regularItems: sim.itemCount(lib, { regularOnly: true }), collections: sim.collectionKeys(lib) });
    }
    if (!post) return sendJson(res, 405, { error: 'method not allowed' });
    if (rest === '/items') return ok({ key: sim.addItem(lib, body) });
    if (rest === '/items/generate') return ok({ keys: sim.generateItems(lib, Number(body.count) || 0, { collection: body.collection, citationKeys: body.citationKeys }) });
    if (rest === '/items/clear') {
      for (const k of sim.itemKeys(lib)) sim.deleteItem(lib, k);
      return ok();
    }
    if (rest === '/collections') return ok({ key: sim.addCollection(lib, body) });
    if (rest === '/change-after') return sim.changeAfterPages(lib, Number(body.pages) || 1), ok();
    const item = /^\/items\/([^/]+)\/(update|delete)$/.exec(rest);
    if (item) return item[2] === 'update' ? sim.updateItem(lib, item[1], body) : sim.deleteItem(lib, item[1]), ok();
    const coll = /^\/collections\/([^/]+)\/(rename|delete)$/.exec(rest);
    if (coll) return coll[2] === 'rename' ? sim.renameCollection(lib, coll[1], String(body.name)) : sim.deleteCollection(lib, coll[1]), ok();
  }
  return sendJson(res, 404, { error: `no control endpoint ${method} ${path}` });
}

function main() {
  const { port, seed } = parseArgs(process.argv.slice(2));
  const origin = `http://localhost:${port}`;
  const sim = new ZoteroSimulator({ origin });
  seedInto(sim, seed);

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', origin);
    try {
      const text = await readBody(req);
      if (url.pathname.startsWith('/__sim/')) {
        if (req.method === 'OPTIONS') {
          res.writeHead(204, CONTROL_CORS);
          return res.end();
        }
        return control(sim, req.method ?? 'GET', url.pathname, text, res, seed);
      }
      const headers = {};
      for (const [key, value] of Object.entries(req.headers)) if (value !== undefined) headers[key] = Array.isArray(value) ? value.join(', ') : value;
      const fullUrl = `${origin}${req.url ?? '/'}`;
      if (req.method !== 'OPTIONS') {
        if (sim.delay() > 0) await new Promise((r) => setTimeout(r, sim.delay()));
        // A lost connection: the socket closes without an answer, so the browser's fetch rejects.
        if (sim.takeDrop()) {
          sim.recordDropped(req.method ?? 'GET', fullUrl, headers);
          return req.socket.destroy();
        }
      }
      const answer = sim.handle({ method: req.method ?? 'GET', url: fullUrl, headers, body: new Uint8Array() });
      res.writeHead(answer.status, answer.headers);
      res.end(answer.body.length > 0 && req.method !== 'HEAD' ? Buffer.from(answer.body) : undefined);
    } catch (error) {
      sendJson(res, 500, { error: String(error instanceof Error ? error.message : error) });
    }
  });
  // This machine only: the control endpoints and open CORS must not be reachable from the network.
  server.listen(port, 'localhost', () => {
    process.stdout.write(`zotero simulator listening on ${origin}\n`);
  });
  const stop = () => server.close(() => process.exit(0));
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

main();
