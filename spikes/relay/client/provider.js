// Spike provider: Yjs sync + awareness over a relay that only sees ciphertext.
//
// Wire frame (what the relay sees):   iv(12) || AES-GCM-256( signed )
// signed:                            pub(32) || sig(64) || body
// sig = Ed25519( "relay-spike/v1" || roomId || body )       -- sign, then encrypt
// body kind 0 (envelope): u8 0, varUint nTimes, float64 changeTime*, varUint nMsgs, varUint8Array msg*
// body kind 1 (chunk):    u8 1, varString chunkId, varUint index, varUint total, varUint8Array part
//   (an envelope body larger than CHUNK_BYTES is split; each chunk is signed and encrypted on its own)
// msg: varUint type (0 sync, 1 awareness, 2 hello) followed by the y-protocols payload.
//
// The relay cannot merge Yjs updates, so peers run the sync handshake with each other through it:
// on connect a peer broadcasts HELLO (a sync step 1). Every peer that receives a HELLO answers
// with sync step 2 plus its own step 1, so both sides end up with the union.
import * as Y from "yjs";
import * as syncProtocol from "y-protocols/sync";
import * as awarenessProtocol from "y-protocols/awareness";
import * as encoding from "lib0/encoding";
import * as decoding from "lib0/decoding";

export { Y, awarenessProtocol };

const MSG_SYNC = 0;
const MSG_AWARENESS = 1;
const MSG_HELLO = 2;
const BODY_ENVELOPE = 0;
const BODY_CHUNK = 1;
const CHUNK_BYTES = 192 * 1024; // relay drops anything over 256 KiB; leave room for 124 B overhead
const SIG_CONTEXT = new TextEncoder().encode("relay-spike/v1");

// Wall clock: all simulated clients run on one machine, so Date.now() is comparable across
// browser contexts (performance.timeOrigin is not reliable across Firefox contexts).
export const now = () => Date.now();

export const b64u = {
  enc: (bytes) =>
    btoa(String.fromCharCode(...new Uint8Array(bytes)))
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/, ""),
  dec: (s) => {
    const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/"));
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  },
};
const hex = (bytes) => Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");

export async function importKeys({ roomKeyB64, skB64, pkB64, allowB64 }) {
  const roomKey = await crypto.subtle.importKey("raw", b64u.dec(roomKeyB64), "AES-GCM", false, [
    "encrypt",
    "decrypt",
  ]);
  const signKey = await crypto.subtle.importKey("pkcs8", b64u.dec(skB64), { name: "Ed25519" }, false, [
    "sign",
  ]);
  const pubRaw = b64u.dec(pkB64);
  const allowed = new Map();
  for (const a of allowB64) {
    const raw = b64u.dec(a);
    allowed.set(hex(raw), await crypto.subtle.importKey("raw", raw, { name: "Ed25519" }, false, ["verify"]));
  }
  return { roomKey, signKey, pubRaw, allowed };
}

function sigInput(roomIdBytes, body) {
  const out = new Uint8Array(SIG_CONTEXT.length + roomIdBytes.length + body.length);
  out.set(SIG_CONTEXT, 0);
  out.set(roomIdBytes, SIG_CONTEXT.length);
  out.set(body, SIG_CONTEXT.length + roomIdBytes.length);
  return out;
}

/** Sign, then encrypt. Exported so the simulation can craft hostile frames. */
export async function sealFrame(body, { roomKey, signKey, pubRaw, roomIdBytes }) {
  const sig = new Uint8Array(await crypto.subtle.sign({ name: "Ed25519" }, signKey, sigInput(roomIdBytes, body)));
  const signed = new Uint8Array(32 + 64 + body.length);
  signed.set(pubRaw, 0);
  signed.set(sig, 32);
  signed.set(body, 96);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, roomKey, signed));
  const frame = new Uint8Array(12 + ct.length);
  frame.set(iv, 0);
  frame.set(ct, 12);
  return frame;
}

/** Build an envelope body holding one Yjs update. Exported for the tamper test. */
export function updateEnvelopeBody(update) {
  const m = encoding.createEncoder();
  encoding.writeVarUint(m, MSG_SYNC);
  syncProtocol.writeUpdate(m, update);
  const enc = encoding.createEncoder();
  encoding.writeUint8(enc, BODY_ENVELOPE);
  encoding.writeVarUint(enc, 0);
  encoding.writeVarUint(enc, 1);
  encoding.writeVarUint8Array(enc, encoding.toUint8Array(m));
  return encoding.toUint8Array(enc);
}

/** Encrypt without signing (attacker who holds the room key splices a stolen pub+sig). */
export async function encryptOnly(signed, roomKey) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, roomKey, signed));
  const frame = new Uint8Array(12 + ct.length);
  frame.set(iv, 0);
  frame.set(ct, 12);
  return frame;
}

/** Decrypt only (no signature check). Exported for the tamper test. */
export async function openFrame(frame, roomKey) {
  const iv = frame.subarray(0, 12);
  return new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv }, roomKey, frame.subarray(12)));
}

export class RelayProvider {
  constructor({ doc, awareness, roomId, keys, relays, batchMs, heartbeatMs = 0 }) {
    this.heartbeatMs = heartbeatMs;
    this.doc = doc;
    this.awareness = awareness;
    this.roomId = roomId;
    this.roomIdBytes = new TextEncoder().encode(roomId);
    this.keys = keys;
    this.relays = relays;
    this.batchMs = batchMs;
    this.relayIndex = 0;
    this.ws = null;
    this.attempts = 0;
    this.destroyed = false;
    this.pendingUpdates = [];
    this.pendingTimes = [];
    this.awarenessDirty = false;
    this.timer = null;
    this.chunks = new Map();
    this.recvChain = Promise.resolve();
    this.sendChain = Promise.resolve();
    this.stats = {
      framesSent: 0,
      bytesSent: 0,
      batchedFramesSent: 0,
      handshakeFramesSent: 0,
      framesRecv: 0,
      bytesRecv: 0,
      applied: 0,
      dropped: { decrypt: 0, unknownKey: 0, badSig: 0, malformed: 0 },
      sendTimes: [],
      latencies: [],
      connections: [],
      maxFrameBytes: 0,
      pingsSent: 0,
      heartbeatTimeouts: 0,
    };
    this.captured = []; // last raw frames received, for the tamper test

    this._onUpdate = (update, origin) => {
      // Never re-send what arrived from any relay (several providers may share one doc).
      if (origin === this || origin instanceof RelayProvider) return;
      this.pendingUpdates.push(update);
      this.pendingTimes.push(now());
      this._schedule();
    };
    this._onAwareness = ({ added, updated, removed }, origin) => {
      if (origin !== "local") return;
      this.awarenessDirty = true;
      this._schedule();
    };
    doc.on("update", this._onUpdate);
    awareness.on("update", this._onAwareness);
    this._connect();
  }

  get connected() {
    return this.ws?.readyState === WebSocket.OPEN;
  }

  _connect() {
    if (this.destroyed) return;
    const base = this.relays[this.relayIndex];
    const ws = new WebSocket(`${base}/room/${this.roomId}`);
    ws.binaryType = "arraybuffer";
    this.ws = ws;
    let opened = false;
    const startedAt = now();
    // A relay that accepts TCP but never answers the upgrade would leave us CONNECTING forever.
    if (this.heartbeatMs > 0) {
      setTimeout(() => {
        if (!opened && this.ws === ws) this._dropped(ws, false, 4001, "connect timeout", base, startedAt);
      }, this.heartbeatMs);
    }
    ws.onopen = () => {
      opened = true;
      this.attempts = 0;
      this.lastSeen = now();
      this.stats.connections.push({ relay: base, openedAt: now(), startedAt });
      // Heartbeat: a text "ping" that the Worker answers with setWebSocketAutoResponse (does not
      // wake the Durable Object). A relay that stops answering is treated as dead, which catches
      // silent failures where no TCP close ever arrives.
      if (this.heartbeatMs > 0) {
        clearInterval(this.hb);
        let sinceLastPing = 0;
        this.hb = setInterval(() => {
          if (this.ws !== ws) return clearInterval(this.hb);
          if (now() - this.lastSeen > this.heartbeatMs * 1.5) {
            this.stats.heartbeatTimeouts++;
            return this._dropped(ws, true, 4000, "heartbeat timeout", base, startedAt);
          }
          sinceLastPing += 500;
          if (sinceLastPing >= this.heartbeatMs) {
            sinceLastPing = 0;
            ws.send("ping");
            this.stats.pingsSent++;
          }
        }, 500);
      }
      // Handshake: HELLO carries sync step 1; also announce our awareness state.
      const hello = encoding.createEncoder();
      encoding.writeVarUint(hello, MSG_HELLO);
      syncProtocol.writeSyncStep1(hello, this.doc);
      const aw = encoding.createEncoder();
      encoding.writeVarUint(aw, MSG_AWARENESS);
      encoding.writeVarUint8Array(aw, awarenessProtocol.encodeAwarenessUpdate(this.awareness, [this.doc.clientID]));
      this._sendEnvelope([encoding.toUint8Array(hello), encoding.toUint8Array(aw)], [], "handshake");
    };
    ws.onmessage = (ev) => {
      this.lastSeen = now();
      if (typeof ev.data === "string") return; // "pong"
      const frame = new Uint8Array(ev.data);
      this.stats.framesRecv++;
      this.stats.bytesRecv += frame.length;
      const at = now();
      this.captured.push(frame);
      if (this.captured.length > 20) this.captured.shift();
      this.recvChain = this.recvChain.then(() => this._receive(frame, at)).catch((e) => console.error(e));
    };
    ws.onclose = (ev) => this._dropped(ws, opened, ev.code, ev.reason, base, startedAt);
    ws.onerror = () => {};
  }

  _dropped(ws, opened, code, reason, base, startedAt) {
    if (this.ws !== ws) return;
    this.ws = null;
    clearInterval(this.hb);
    try {
      ws.close();
    } catch {}
    const last = this.stats.connections.at(-1);
    if (opened && last) Object.assign(last, { closedAt: now(), code, reason });
    else this.stats.connections.push({ relay: base, failedAt: now(), startedAt, code });
    if (this.destroyed) return;
    // Failover rule: any close moves to the next relay in the list. A browser cannot read the
    // HTTP status of a refused upgrade (429 looks the same as a dead host), so it cannot tell why.
    this.relayIndex = (this.relayIndex + 1) % this.relays.length;
    this.attempts++;
    const delay = this.attempts <= this.relays.length ? 50 : Math.min(2000, 100 * 2 ** (this.attempts - this.relays.length));
    setTimeout(() => this._connect(), delay);
  }

  _schedule() {
    if (this.batchMs === 0) return this._flush();
    if (!this.timer) this.timer = setTimeout(() => this._flush(), this.batchMs);
  }

  _flush() {
    this.timer = null;
    const msgs = [];
    if (this.pendingUpdates.length) {
      const enc = encoding.createEncoder();
      encoding.writeVarUint(enc, MSG_SYNC);
      syncProtocol.writeUpdate(enc, Y.mergeUpdates(this.pendingUpdates));
      msgs.push(encoding.toUint8Array(enc));
    }
    if (this.awarenessDirty) {
      const enc = encoding.createEncoder();
      encoding.writeVarUint(enc, MSG_AWARENESS);
      encoding.writeVarUint8Array(enc, awarenessProtocol.encodeAwarenessUpdate(this.awareness, [this.doc.clientID]));
      msgs.push(encoding.toUint8Array(enc));
    }
    const times = this.pendingTimes;
    this.pendingUpdates = [];
    this.pendingTimes = [];
    this.awarenessDirty = false;
    // Offline: drop. The HELLO handshake on reconnect re-syncs whatever was missed.
    if (msgs.length && this.connected) this._sendEnvelope(msgs, times, "batched");
  }

  _sendEnvelope(msgs, times, kind) {
    const enc = encoding.createEncoder();
    encoding.writeUint8(enc, BODY_ENVELOPE);
    encoding.writeVarUint(enc, times.length);
    for (const t of times) encoding.writeFloat64(enc, t);
    encoding.writeVarUint(enc, msgs.length);
    for (const m of msgs) encoding.writeVarUint8Array(enc, m);
    const body = encoding.toUint8Array(enc);
    const bodies = [];
    if (body.length <= CHUNK_BYTES) bodies.push(body);
    else {
      const id = crypto.randomUUID();
      const total = Math.ceil(body.length / CHUNK_BYTES);
      for (let i = 0; i < total; i++) {
        const c = encoding.createEncoder();
        encoding.writeUint8(c, BODY_CHUNK);
        encoding.writeVarString(c, id);
        encoding.writeVarUint(c, i);
        encoding.writeVarUint(c, total);
        encoding.writeVarUint8Array(c, body.subarray(i * CHUNK_BYTES, (i + 1) * CHUNK_BYTES));
        bodies.push(encoding.toUint8Array(c));
      }
    }
    const ws = this.ws;
    // Keep send order: crypto is async.
    this.sendChain = this.sendChain.then(async () => {
      for (const b of bodies) {
        const frame = await sealFrame(b, { ...this.keys, roomIdBytes: this.roomIdBytes });
        if (ws !== this.ws || ws.readyState !== WebSocket.OPEN) return;
        ws.send(frame);
        this.stats.framesSent++;
        this.stats.bytesSent += frame.length;
        this.stats.maxFrameBytes = Math.max(this.stats.maxFrameBytes, frame.length);
        this.stats.sendTimes.push(now());
        if (kind === "batched") this.stats.batchedFramesSent++;
        else this.stats.handshakeFramesSent++;
      }
    });
    return this.sendChain;
  }

  /** Send raw bytes to the relay (tamper test). */
  sendRaw(bytes) {
    this.ws.send(bytes);
  }

  async _receive(frame, at) {
    let signed;
    try {
      signed = await openFrame(frame, this.keys.roomKey);
    } catch {
      this.stats.dropped.decrypt++;
      return;
    }
    if (signed.length < 97) {
      this.stats.dropped.malformed++;
      return;
    }
    const verifyKey = this.keys.allowed.get(hex(signed.subarray(0, 32)));
    if (!verifyKey) {
      this.stats.dropped.unknownKey++;
      return;
    }
    const body = signed.subarray(96);
    const ok = await crypto.subtle.verify(
      { name: "Ed25519" },
      verifyKey,
      signed.subarray(32, 96),
      sigInput(this.roomIdBytes, body),
    );
    if (!ok) {
      this.stats.dropped.badSig++;
      return;
    }
    try {
      this._handleBody(body, at, hex(signed.subarray(0, 32)));
    } catch (e) {
      console.error(e);
      this.stats.dropped.malformed++;
    }
  }

  _handleBody(body, at, signer) {
    const dec = decoding.createDecoder(body);
    const kind = decoding.readUint8(dec);
    if (kind === BODY_CHUNK) {
      const id = decoding.readVarString(dec);
      const index = decoding.readVarUint(dec);
      const total = decoding.readVarUint(dec);
      const part = decoding.readVarUint8Array(dec);
      const key = `${signer}:${id}`; // all chunks of one message must come from the same signer
      let entry = this.chunks.get(key);
      if (!entry) this.chunks.set(key, (entry = { parts: new Array(total), got: 0 }));
      if (!entry.parts[index]) {
        entry.parts[index] = part;
        entry.got++;
      }
      if (entry.got < total) return;
      this.chunks.delete(key);
      const full = new Uint8Array(entry.parts.reduce((n, p) => n + p.length, 0));
      let off = 0;
      for (const p of entry.parts) {
        full.set(p, off);
        off += p.length;
      }
      return this._handleBody(full, at, signer);
    }
    if (kind !== BODY_ENVELOPE) throw new Error("unknown body kind");
    const nTimes = decoding.readVarUint(dec);
    const times = [];
    for (let i = 0; i < nTimes; i++) times.push(decoding.readFloat64(dec));
    const n = decoding.readVarUint(dec);
    const replies = [];
    for (let i = 0; i < n; i++) {
      const m = decoding.createDecoder(decoding.readVarUint8Array(dec));
      const type = decoding.readVarUint(m);
      if (type === MSG_SYNC || type === MSG_HELLO) {
        const reply = encoding.createEncoder();
        encoding.writeVarUint(reply, MSG_SYNC);
        syncProtocol.readSyncMessage(m, reply, this.doc, this);
        if (encoding.length(reply) > 1) replies.push(encoding.toUint8Array(reply));
        if (type === MSG_HELLO) {
          const s1 = encoding.createEncoder();
          encoding.writeVarUint(s1, MSG_SYNC);
          syncProtocol.writeSyncStep1(s1, this.doc);
          replies.push(encoding.toUint8Array(s1));
          const aw = encoding.createEncoder();
          encoding.writeVarUint(aw, MSG_AWARENESS);
          encoding.writeVarUint8Array(aw, awarenessProtocol.encodeAwarenessUpdate(this.awareness, [this.doc.clientID]));
          replies.push(encoding.toUint8Array(aw));
        }
      } else if (type === MSG_AWARENESS) {
        awarenessProtocol.applyAwarenessUpdate(this.awareness, decoding.readVarUint8Array(m), this);
      }
    }
    this.stats.applied++;
    const done = now();
    for (const t of times) this.stats.latencies.push(done - t);
    if (at) this.lastAppliedAt = done;
    if (replies.length && this.connected) this._sendEnvelope(replies, [], "handshake");
  }

  destroy() {
    this.destroyed = true;
    clearTimeout(this.timer);
    clearInterval(this.hb);
    this.doc.off("update", this._onUpdate);
    this.awareness.off("update", this._onAwareness);
    this.ws?.close();
  }
}
