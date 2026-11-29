// Relay spike simulation (Playwright). Usage:
//   node sim.mjs <scenario> [--duration=120] [--reps=3] [--sizes=2,5] [--windows=0,50,100,200,500]
// Scenarios: matrix, attack, latejoin, failover-stop, failover-429, failover-429-partial,
//            firefox, hibernation, handler, all
// Starts its own static server (5183), Node relay (8788) and `wrangler dev` (8787).
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { webcrypto as crypto, randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import * as esbuild from "esbuild";
import { chromium, firefox } from "playwright";
import WebSocket from "ws";

const DIR = path.dirname(fileURLToPath(import.meta.url));
// WORKER_URL=wss://relay-spike.<subdomain>.workers.dev points the runs at a deployed Worker.
const WORKER = process.env.WORKER_URL ?? "ws://127.0.0.1:8787";
const NODE = "ws://127.0.0.1:8788";
const PAGE = "http://127.0.0.1:5183/index.html";
const args = Object.fromEntries(
  process.argv.slice(3).map((a) => {
    const [k, v] = a.replace(/^--/, "").split("=");
    return [k, v ?? "1"];
  }),
);
const scenario = process.argv[2] ?? "all";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const b64u = (buf) => Buffer.from(buf).toString("base64url");
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
fs.mkdirSync(path.join(DIR, "results"), { recursive: true });

// ---------- infrastructure ----------
async function build() {
  await esbuild.build({
    entryPoints: [path.join(DIR, "client/provider.js")],
    bundle: true,
    format: "esm",
    outfile: path.join(DIR, "client/dist/provider.bundle.js"),
    logLevel: "warning",
  });
}

function startStatic() {
  const types = { ".html": "text/html", ".js": "text/javascript" };
  const server = http.createServer((req, res) => {
    const p = path.join(DIR, "client", decodeURIComponent(new URL(req.url, PAGE).pathname));
    if (!p.startsWith(path.join(DIR, "client")) || !fs.existsSync(p) || fs.statSync(p).isDirectory()) {
      res.statusCode = 404;
      return res.end();
    }
    res.setHeader("content-type", types[path.extname(p)] ?? "application/octet-stream");
    fs.createReadStream(p).pipe(res);
  });
  return new Promise((r) => server.listen(5183, "127.0.0.1", () => r(server)));
}

function startNodeRelay() {
  const child = spawn(process.execPath, [path.join(DIR, "node-relay/server.mjs")], { stdio: ["ignore", "pipe", "inherit"] });
  return new Promise((r) => child.stdout.once("data", () => r(child)));
}

async function httpStatus(url) {
  try {
    return (await fetch(url)).status;
  } catch {
    return 0;
  }
}

let workerChild = null;
async function startWorker() {
  if (process.env.WORKER_URL) return;
  workerChild = spawn("pnpm", ["exec", "wrangler", "dev", "--config", "worker/wrangler.jsonc", "--port", "8787", "--ip", "127.0.0.1"], {
    cwd: DIR,
    detached: true,
    stdio: ["ignore", fs.openSync(path.join(DIR, "results/wrangler.local.log"), "a"), fs.openSync(path.join(DIR, "results/wrangler.local.log"), "a")],
    env: { ...process.env, WRANGLER_SEND_METRICS: "false", CI: "1" },
  });
  for (let i = 0; i < 120; i++) {
    if ((await httpStatus("http://127.0.0.1:8787/room/probe")) === 426) return;
    await sleep(500);
  }
  throw new Error("wrangler dev did not start");
}
async function stopWorker() {
  if (!workerChild) return;
  try {
    process.kill(-workerChild.pid, "SIGKILL"); // whole process group: pnpm, wrangler, workerd
  } catch {}
  workerChild = null;
  for (let i = 0; i < 50 && (await httpStatus("http://127.0.0.1:8787/room/probe")) !== 0; i++) await sleep(100);
}

// ---------- keys and clients ----------
async function makeIdentity() {
  const kp = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
  return {
    sk: b64u(await crypto.subtle.exportKey("pkcs8", kp.privateKey)),
    pk: b64u(await crypto.subtle.exportKey("raw", kp.publicKey)),
  };
}

async function makeRoom(name, n) {
  const ids = [];
  for (let i = 0; i < n; i++) ids.push(await makeIdentity());
  return { room: `${name}-${randomBytes(4).toString("hex")}`, key: b64u(randomBytes(32)), ids };
}

const LETTERS = "abcdefghijklmnopqrstuvwxy";

async function openClient(browser, room, i, { relays = [WORKER, NODE], batch = 0, identity, allow, key, hb = 0, mode = "failover" } = {}) {
  const id = identity ?? room.ids[i];
  const frag = new URLSearchParams({
    room: room.room,
    key: key ?? room.key,
    sk: id.sk,
    pk: id.pk,
    allow: (allow ?? room.ids.map((x) => x.pk)).join(","),
    relays: relays.join(","),
    batch: String(batch),
    letter: LETTERS[i % LETTERS.length],
    hb: String(hb),
    mode,
  });
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  page.on("pageerror", (e) => log("pageerror", e.message));
  await page.goto(`${PAGE}#${frag}`);
  await page.waitForFunction(() => window.spike?.ready || window.spike?.error, null, { timeout: 30000 });
  const err = await page.evaluate(() => window.spike.error);
  if (err) throw new Error(err);
  await page.waitForFunction(() => window.spike.provider.connected, null, { timeout: 30000 });
  return { page, ctx, letter: LETTERS[i % LETTERS.length] };
}

const ev = (c, fn, arg) => c.page.evaluate(fn, arg);

async function converged(clients, timeoutMs = 15000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    const hashes = await Promise.all(clients.map((c) => ev(c, () => window.spike.textHash())));
    if (hashes.every((h) => h === hashes[0])) {
      const typed = await Promise.all(clients.map((c) => ev(c, () => window.spike.typedCount())));
      const counts = await Promise.all(clients.map((c) => ev(clients[0], (ch) => window.spike.countOf(ch), c.letter)));
      const ok = counts.every((n, i) => n === typed[i]);
      return { ok, ms: Date.now() - t0, length: await ev(clients[0], () => window.spike.textLength()), typed, counts };
    }
    await sleep(200);
  }
  return { ok: false, ms: timeoutMs };
}

function pct(arr, p) {
  if (!arr.length) return null;
  const s = [...arr].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))];
}
const round = (x, d = 1) => (x == null ? null : Math.round(x * 10 ** d) / 10 ** d);

function writeResult(name, data) {
  fs.mkdirSync(path.join(DIR, "results"), { recursive: true });
  fs.writeFileSync(path.join(DIR, `results/${name}.json`), JSON.stringify(data, null, 2));
  log(`wrote results/${name}.json`);
}

// ---------- scenarios ----------
async function runRoom(browser, { size, batch, durationS, relays, label }) {
  const room = await makeRoom(label, size);
  const clients = [];
  for (let i = 0; i < size; i++) clients.push(await openClient(browser, room, i, { batch, relays }));
  return { room, clients, size, batch, durationS };
}

async function typeAndMeasure(rooms, durationS) {
  await sleep(3000); // let handshakes settle
  const before = await Promise.all(rooms.map((r) => Promise.all(r.clients.map((c) => ev(c, () => window.spike.stats())))));
  const t0 = await ev(rooms[0].clients[0], () => window.spike.now());
  await Promise.all(rooms.flatMap((r) => r.clients.map((c) => ev(c, () => window.spike.startTyping(5)))));
  await sleep(durationS * 1000);
  await Promise.all(rooms.flatMap((r) => r.clients.map((c) => ev(c, () => window.spike.stopTyping()))));
  const t1 = await ev(rooms[0].clients[0], () => window.spike.now());
  const out = [];
  for (let ri = 0; ri < rooms.length; ri++) {
    const r = rooms[ri];
    const conv = await converged(r.clients);
    await sleep(1000);
    const after = await Promise.all(r.clients.map((c) => ev(c, () => window.spike.stats())));
    const minutes = (t1 - t0) / 60000;
    const perClient = after.map((a, i) => {
      const b = before[ri][i];
      const sends = a.sendTimes.filter((t) => t >= t0 && t <= t1);
      return {
        framesPerMin: (a.framesSent - b.framesSent) / minutes,
        bytesPerMin: (a.bytesSent - b.bytesSent) / minutes,
        sendsInWindow: sends.length,
        latencies: a.latencies.slice(b.latencies.length),
        sendTimes: sends,
        dropped: a.dropped,
        maxFrameBytes: a.maxFrameBytes,
        connections: a.connections.map((c) => `${c.relay === NODE ? "node" : "worker"}:${c.openedAt ? "open" : "fail"}${c.code ? ":" + c.code : ""}`),
      };
    });
    const all = perClient.flatMap((c) => c.sendTimes).sort((a, b) => a - b);
    const gaps = all.slice(1).map((t, i) => t - all[i]);
    const lat = perClient.flatMap((c) => c.latencies);
    out.push({
      room: r.room.room,
      size: r.size,
      batchMs: r.batch,
      minutes: round(minutes, 3),
      converged: conv,
      framesPerClientPerMin: round(perClient.reduce((s, c) => s + c.framesPerMin, 0) / r.size),
      bytesPerClientPerMin: round(perClient.reduce((s, c) => s + c.bytesPerMin, 0) / r.size, 0),
      roomIncomingPerMin: round(perClient.reduce((s, c) => s + c.framesPerMin, 0)),
      latencyMs: { p50: round(pct(lat, 50)), p95: round(pct(lat, 95)), max: round(pct(lat, 100)), n: lat.length },
      roomGapMs: { p50: round(pct(gaps, 50)), p90: round(pct(gaps, 90)), p99: round(pct(gaps, 99)), max: round(pct(gaps, 100)), over10s: gaps.filter((g) => g > 10000).length },
      dropped: perClient.map((c) => c.dropped),
      maxFrameBytes: Math.max(...perClient.map((c) => c.maxFrameBytes)),
      connections: perClient.map((c) => c.connections),
      ...(args.dump ? { latRaw: perClient.map((c) => c.latencies.map((x) => round(x))) } : {}),
    });
  }
  return out;
}

async function closeRooms(rooms) {
  for (const r of rooms) for (const c of r.clients) await c.ctx.close();
}

async function matrix() {
  const durationS = Number(args.duration ?? 120);
  const reps = Number(args.reps ?? 3);
  const sizes = (args.sizes ?? "2,5").split(",").map(Number);
  const windows = (args.windows ?? "0,50,100,200,500").split(",").map(Number);
  const relay = args.relay === "node" ? NODE : WORKER;
  if (relay === WORKER && !workerChild) await startWorker();
  const results = [];
  const browser = await chromium.launch();
  for (let rep = 1; rep <= reps; rep++) {
    for (const size of sizes) {
      log(`matrix rep ${rep} size ${size}: ${windows.length} rooms in parallel, ${durationS}s`);
      const rooms = [];
      for (const w of windows) rooms.push(await runRoom(browser, { size, batch: w, relays: [relay, NODE], label: `m${size}w${w}r${rep}` }));
      const res = await typeAndMeasure(rooms, durationS);
      for (const x of res) {
        x.rep = rep;
        results.push(x);
        log(`  size=${x.size} w=${x.batchMs} conv=${x.converged.ok} frames/client/min=${x.framesPerClientPerMin} bytes/client/min=${x.bytesPerClientPerMin} lat p50=${x.latencyMs.p50} p95=${x.latencyMs.p95} gap max=${x.roomGapMs.max}`);
      }
      await closeRooms(rooms);
    }
  }
  await browser.close();
  writeResult(args.out ?? "matrix", { durationS, reps, relay, results });
}

async function handler() {
  // Relay-side cost per message, measured on the Node relay (workerd freezes clocks inside handlers).
  const browser = await chromium.launch();
  const out = [];
  for (const w of [0, 100, 200]) {
    await fetch("http://127.0.0.1:8788/__debug/reset");
    const rooms = [await runRoom(browser, { size: 5, batch: w, relays: [NODE], label: `h${w}` })];
    const res = await typeAndMeasure(rooms, Number(args.duration ?? 30));
    const stats = await (await fetch("http://127.0.0.1:8788/__debug/stats")).json();
    out.push({ batchMs: w, converged: res[0].converged.ok, relayMessages: stats.messages, relayBytesIn: stats.bytesIn, handlerUsPerMessage: round(stats.handlerNs / stats.messages / 1000, 2) });
    log(out.at(-1));
    await closeRooms(rooms);
  }
  await browser.close();
  writeResult("handler", out);
}

async function attack() {
  const browser = await chromium.launch();
  const room = await makeRoom("attack", 2);
  const mallory = await makeIdentity(); // holds the room key, not in the allowed list
  const A = await openClient(browser, room, 0, { batch: 50 });
  const B = await openClient(browser, room, 1, { batch: 50 });
  const M = await openClient(browser, room, 2, { batch: 50, identity: mallory, allow: [...room.ids.map((x) => x.pk), mallory.pk] });
  const outsider = await openClient(browser, room, 3, { batch: 50, identity: mallory, key: b64u(randomBytes(32)) }); // wrong room key
  await ev(A, () => window.spike.text.insert(0, "hello from A. "));
  await sleep(1500);
  const drops = async () => ({ A: (await ev(A, () => window.spike.stats())).dropped, B: (await ev(B, () => window.spike.stats())).dropped });
  const has = async (s) => ({ A: await ev(A, (x) => window.spike.contains(x), s), B: await ev(B, (x) => window.spike.contains(x), s) });
  const tests = [];
  const d0 = await drops();

  // 1. Unknown signing key: Mallory edits with her own (unlisted) key.
  await ev(M, () => window.spike.text.insert(0, "EVIL1"));
  await sleep(1500);
  tests.push({ test: "unknown signing key", evilVisible: await has("EVIL1"), drops: await drops() });

  // 2. Ciphertext bit flip by someone without the room key.
  await ev(M, async () => {
    const f = new Uint8Array(window.spike.provider.captured.at(-1));
    f[f.length - 20] ^= 0x01;
    window.spike.provider.sendRaw(f);
  });
  await sleep(1000);
  tests.push({ test: "ciphertext bit flip", drops: await drops() });

  // 3. Room-key holder splices A's pub+signature onto her own payload.
  await ev(M, (pk) => (window.__A_PK = pk), room.ids[0].pk);
  const spliced = await ev(M, async () => {
    const s = window.spike;
    let stolen = null;
    for (const f of s.provider.captured) {
      const signed = await s.lib.openFrame(f, s.keys.roomKey).catch(() => new Uint8Array(0));
      if (s.lib.b64u.enc(signed.subarray(0, 32)) === window.__A_PK) stolen = signed;
    }
    if (!stolen) return "no frame from A captured";
    const evil = new s.Y.Doc();
    evil.getText("t").insert(0, "EVIL2");
    const body = s.lib.updateEnvelopeBody(s.Y.encodeStateAsUpdate(evil));
    const signed = new Uint8Array(96 + body.length);
    signed.set(stolen.subarray(0, 96), 0);
    signed.set(body, 96);
    s.provider.sendRaw(await s.lib.encryptOnly(signed, s.keys.roomKey));
    return "sent";
  }, undefined).catch((e) => String(e));
  tests.push({ test: "spliced signature (room-key holder forges A)", note: spliced });
  await sleep(1000);
  tests.at(-1).evilVisible = await has("EVIL2");
  tests.at(-1).drops = await drops();

  // 4. Outsider with the wrong room key edits.
  await ev(outsider, () => window.spike.text.insert(0, "EVIL3"));
  await sleep(1000);
  tests.push({ test: "wrong room key", evilVisible: await has("EVIL3"), drops: await drops() });

  // 5. Replay of a valid frame from A (accepted by design; Yjs updates are idempotent).
  const lenBefore = await ev(B, () => window.spike.textLength());
  await ev(M, async () => {
    const s = window.spike;
    for (const f of s.provider.captured) {
      const signed = await s.lib.openFrame(f, s.keys.roomKey).catch(() => new Uint8Array(0));
      if (s.lib.b64u.enc(signed.subarray(0, 32)) === window.__A_PK) return s.provider.sendRaw(f);
    }
  });
  await sleep(1000);
  tests.push({ test: "replay of a valid frame", textLengthBefore: lenBefore, textLengthAfter: await ev(B, () => window.spike.textLength()), drops: await drops() });

  // Honest traffic still flows.
  await ev(B, () => window.spike.text.insert(0, "B still works. "));
  const conv = await converged([A, B]);
  const pass =
    !tests[0].evilVisible.A && !tests[0].evilVisible.B && tests[0].drops.A.unknownKey > d0.A.unknownKey &&
    tests[1].drops.A.decrypt + tests[1].drops.B.decrypt > d0.A.decrypt + d0.B.decrypt &&
    tests[2].note === "sent" && !tests[2].evilVisible.A && !tests[2].evilVisible.B && tests[2].drops.A.badSig + tests[2].drops.B.badSig >= 2 &&
    !tests[3].evilVisible.A && !tests[3].evilVisible.B &&
    conv.ok;
  log(JSON.stringify(tests, null, 1));
  log("attack pass:", pass);
  await browser.close();
  writeResult("attack", { pass, baseline: d0, tests, converged: conv });
  return pass;
}

async function latejoin() {
  const browser = await chromium.launch();
  const out = [];
  for (const existing of [1, 3]) {
    const room = await makeRoom(`late${existing}`, existing + 1);
    const peers = [await openClient(browser, room, 0, { batch: 100 })];
    await ev(peers[0], () => window.spike.insertBig(1024 * 1024));
    await sleep(500);
    for (let i = 1; i < existing; i++) peers.push(await openClient(browser, room, i, { batch: 100 }));
    if (existing > 1) await converged(peers, 30000);
    await sleep(1000);
    const peerBytesBefore = await Promise.all(peers.map((p) => ev(p, () => window.spike.stats().bytesRecv)));
    const t0 = Date.now();
    const J = await openClient(browser, room, existing, { batch: 100 });
    await J.page.waitForFunction(() => window.spike.textLength() >= 1024 * 1024, null, { timeout: 60000, polling: 50 });
    const ms = Date.now() - t0;
    await sleep(2000);
    const js = await ev(J, () => window.spike.stats());
    const peerBytesAfter = await Promise.all(peers.map((p) => ev(p, () => window.spike.stats().bytesRecv)));
    const conv = await converged([...peers, J], 10000);
    out.push({
      existingPeers: existing,
      docChars: 1024 * 1024,
      joinToFullDocMs: ms,
      joinerFramesRecv: js.framesRecv,
      joinerBytesRecv: js.bytesRecv,
      otherPeersBytesRecvDuringJoin: peerBytesAfter.map((a, i) => a - peerBytesBefore[i]),
      maxFrameBytes: js.maxFrameBytes,
      identical: conv.ok,
    });
    log(out.at(-1));
    for (const p of [...peers, J]) await p.ctx.close();
  }
  await browser.close();
  writeResult("latejoin", out);
  return out.every((x) => x.identical);
}

// Wait until every client holds everything any client had at the snapshot.
async function reconvergeAfter(clients, snaps, timeoutMs = 30000) {
  const t0 = Date.now();
  const need = {};
  for (const s of snaps) for (const [k, v] of Object.entries(s)) need[k] = Math.max(need[k] ?? 0, v);
  while (Date.now() - t0 < timeoutMs) {
    const svs = await Promise.all(clients.map((c) => ev(c, () => window.spike.svMap())));
    if (svs.every((sv) => Object.entries(need).every(([k, v]) => (sv[k] ?? 0) >= v))) return Date.now() - t0;
    await sleep(100);
  }
  return null;
}

const HB = Number(args.hb ?? 3000);
const MODE = args.mode ?? "failover";
async function failover(kind) {
  if (!workerChild) await startWorker();
  const browser = await chromium.launch();
  const room = await makeRoom(`fo-${kind}`, 6);
  const clients = [];
  for (let i = 0; i < 5; i++) clients.push(await openClient(browser, room, i, { batch: 100, hb: HB, mode: MODE }));
  await sleep(2000);
  await Promise.all(clients.map((c) => ev(c, () => window.spike.startTyping(5))));
  await sleep(15000);
  const snaps = await Promise.all(clients.map((c) => ev(c, () => window.spike.svMap())));
  const tFail = Date.now();
  if (kind === "stop") await stopWorker();
  else if (kind === "freeze") process.kill(-workerChild.pid, "SIGSTOP"); // silent failure: sockets stay open, nothing answers
  else {
    const q = kind === "429" ? `on=1&room=${room.room}` : "on=1"; // partial: existing sockets stay open
    log(await (await fetch(`http://127.0.0.1:8787/__debug/overcap?${q}`)).json());
  }
  const rc = await reconvergeAfter(clients, snaps);
  const reconvergeMs = rc == null ? null : Date.now() - tFail; // measured from the moment of failure
  // A brand-new client joins while the primary is down / over cap.
  const tLate = Date.now();
  const late = await openClient(browser, room, 5, { batch: 100, hb: HB, mode: MODE });
  const lateConnectMs = Date.now() - tLate; // page load + failed primary attempt + secondary open
  await ev(late, () => window.spike.startTyping(5));
  const lateSnaps = await Promise.all(clients.map((c) => ev(c, () => window.spike.svMap())));
  const lateCatchUpMs = await reconvergeAfter([late], lateSnaps, 15000);
  await sleep(5000);
  const all = [...clients, late];
  await Promise.all(all.map((c) => ev(c, () => window.spike.stopTyping())));
  const conv = await converged(all, 15000);
  const stats = await Promise.all(all.map((c) => ev(c, () => window.spike.stats())));
  const res = {
    kind,
    mode: MODE,
    reconvergeMs,
    lateJoinerConnectMs: lateConnectMs,
    lateJoinerCatchUpAfterConnectMs: lateCatchUpMs,
    finalConverged: conv,
    relayIndexPerClient: stats.map((s) => s.relayIndex),
    firstOpenOnSecondaryMs: stats.map((s) => {
      const c = s.connections.find((x) => x.relay === NODE && x.openedAt);
      return c ? round(c.openedAt - (tFail - 0), 0) : null;
    }),
    connections: stats.map((s) =>
      s.connections.map((c) => ({
        relay: c.relay === NODE ? "node" : "worker",
        code: c.code,
        reason: c.reason,
        openedMs: c.openedAt ? round(c.openedAt - tFail, 0) : null,
        endedMs: c.closedAt ?? c.failedAt ? round((c.closedAt ?? c.failedAt) - tFail, 0) : null,
      })),
    ),
    heartbeatTimeouts: stats.map((s) => s.heartbeatTimeouts),
    pingsSent: stats.map((s) => s.pingsSent),
  };
  log(JSON.stringify(res));
  await browser.close();
  if (kind === "freeze") {
    process.kill(-workerChild.pid, "SIGCONT");
    await stopWorker();
  } else if (kind !== "stop") await fetch(`http://127.0.0.1:8787/__debug/overcap?on=0`).catch(() => {});
  writeResult(`failover-${kind}${MODE === "all" ? "-all" : ""}`, res);
  return res;
}

async function firefoxRun() {
  const browser = await firefox.launch();
  const rooms = [await runRoom(browser, { size: 2, batch: 100, relays: [WORKER, NODE], label: "ff" })];
  const ua = await ev(rooms[0].clients[0], () => window.spike.ua);
  const res = await typeAndMeasure(rooms, Number(args.duration ?? 60));
  await closeRooms(rooms);
  await browser.close();
  log("firefox", ua, JSON.stringify(res[0]));
  writeResult("firefox", { ua, result: res[0] });
  return res[0].converged.ok;
}

async function hibernation() {
  // Two raw sockets in one room, idle past the 10 s hibernation threshold, then talk again.
  const room = `hib-${randomBytes(4).toString("hex")}`;
  const info = async () => (await fetch(`http://127.0.0.1:8787/__debug/room/${room}`)).json();
  const open = () =>
    new Promise((r, j) => {
      const ws = new WebSocket(`${WORKER}/room/${room}`);
      ws.on("open", () => r(ws));
      ws.on("error", j);
    });
  const a = await open();
  const b = await open();
  const got = [];
  b.on("message", (d) => got.push(d.length));
  a.send(Buffer.alloc(10));
  await sleep(500);
  const i1 = await info();
  await sleep(Number(args.idle ?? 20) * 1000);
  a.send(Buffer.alloc(20));
  await sleep(500);
  const i2 = await info();
  const res = { before: i1, afterIdle: i2, delivered: got, reinitialized: i1.instanceId !== i2.instanceId };
  log(JSON.stringify(res));
  a.close();
  b.close();
  writeResult("hibernation", res);
}

// ---------- cost projection (no servers needed) ----------
// Rules (Cloudflare docs, 2026-11-29): free plan 100,000 DO requests/day and 13,000 GB-s/day;
// incoming WebSocket messages billed 20:1; a request is needed to create each WebSocket;
// duration is wall clock x 128 MB while active or idle-but-not-hibernatable; idle hibernatable
// objects are not billed. Hibernation happens after ~10 s idle.
function project() {
  const m = JSON.parse(fs.readFileSync(path.join(DIR, "results/matrix.json"), "utf8"));
  const h = JSON.parse(fs.readFileSync(path.join(DIR, "results/handler.json"), "utf8"));
  const usPerMsg = Math.max(...h.map((x) => x.handlerUsPerMessage)); // measured on Node, 5-peer fan-out
  const GB = 0.128; // Cloudflare's own examples use 128 MB / 1 GB = 0.128
  const typists = 5;
  const connectsPerHour = typists; // assume each typist opens one socket per room-hour
  const rows = [];
  for (const w of [...new Set(m.results.map((r) => r.batchMs))].sort((a, b) => a - b)) {
    const runs = m.results.filter((r) => r.size === typists && r.batchMs === w);
    const two = m.results.filter((r) => r.size === 2 && r.batchMs === w);
    const mean = (xs) => xs.reduce((s, x) => s + x, 0) / xs.length;
    const msgsPerHour = mean(runs.map((r) => r.roomIncomingPerMin)) * 60;
    const requests = msgsPerHour / 20 + connectsPerHour;
    const awakeUpper = Math.max(...runs.map((r) => r.roomGapMs.max)) < 10000 ? 3600 : null; // never idle 10 s
    const gbsUpper = awakeUpper * GB;
    const activeLowerS = (msgsPerHour * usPerMsg) / 1e6;
    const gbsLower = activeLowerS * GB;
    const gbsPessimistic = (msgsPerHour * 1e-3) * GB; // 1 ms billed per message
    const byReq = 100000 / requests;
    rows.push({
      batchMs: w,
      runs5: runs.length,
      allConverged: [...runs, ...two].every((r) => r.converged.ok),
      latencyP50_5: round(mean(runs.map((r) => r.latencyMs.p50))),
      latencyP95_5: round(mean(runs.map((r) => r.latencyMs.p95))),
      framesPerClientPerMin_2: round(mean(two.map((r) => r.framesPerClientPerMin))),
      bytesPerClientPerMin_2: round(mean(two.map((r) => r.bytesPerClientPerMin)), 0),
      framesPerClientPerMin_5: round(mean(runs.map((r) => r.framesPerClientPerMin))),
      bytesPerClientPerMin_5: round(mean(runs.map((r) => r.bytesPerClientPerMin)), 0),
      roomGapMaxMs_5: Math.max(...runs.map((r) => r.roomGapMs.max)),
      roomGapP50Ms_5: round(mean(runs.map((r) => r.roomGapMs.p50))),
      msgsPerRoomHour: round(msgsPerHour, 0),
      requestsPerRoomHour: round(requests, 0),
      gbsPerRoomHour_upper: round(gbsUpper),
      gbsPerRoomHour_lowerMeasuredProxy: round(gbsLower, 2),
      gbsPerRoomHour_1msPerMsg: round(gbsPessimistic, 1),
      roomHoursPerDay_byRequests: round(byReq),
      roomHoursPerDay_byDurationUpper: round(13000 / gbsUpper),
      roomHoursPerDay_byDurationLower: round(13000 / gbsLower),
      roomHoursPerDay_byDuration1ms: round(13000 / gbsPessimistic),
    });
  }
  const latency0 = rows.find((r) => r.batchMs === 0)?.latencyP50_5 ?? 0;
  for (const r of rows) r.addedLatencyP50_5 = round(r.latencyP50_5 - latency0);
  writeResult("projection", { usPerMsgUsed: usPerMsg, rows });
  console.table(rows.map((r) => ({ w: r.batchMs, msgsH: r.msgsPerRoomHour, reqH: r.requestsPerRoomHour, addLat: r.addedLatencyP50_5, p95: r.latencyP95_5, rhReq: r.roomHoursPerDay_byRequests, rhDurUp: r.roomHoursPerDay_byDurationUpper, rhDur1ms: r.roomHoursPerDay_byDuration1ms })));
}
if (scenario === "project") {
  project();
  process.exit(0);
}

// ---------- main ----------
await build();
const staticServer = await startStatic();
const nodeRelay = await startNodeRelay();
try {
  const needWorker = scenario !== "handler";
  if (needWorker) await startWorker();
  const run = {
    matrix,
    handler,
    attack,
    latejoin,
    firefox: firefoxRun,
    hibernation,
    "failover-stop": () => failover("stop"),
    "failover-429": () => failover("429"),
    "failover-429-partial": () => failover("429-partial"),
    "failover-freeze": () => failover("freeze"),
    all: async () => {
      await attack();
      await latejoin();
      await firefoxRun();
      await hibernation();
      await handler();
      await failover("429");
      await failover("429-partial");
      await failover("freeze");
      await failover("stop");
      await matrix();
    },
  }[scenario];
  if (!run) throw new Error(`unknown scenario ${scenario}`);
  await run();
} finally {
  await stopWorker();
  nodeRelay.kill();
  staticServer.close();
}
process.exit(0);
