import type { CollabTransportHarness } from '@core/application/testing';
import { HEARTBEAT } from '@core/relay-core';
import type { SocketLike } from '../src/index';

/**
 * Relays played by a scripted WebSocket class, for tests with fake timers.
 * Every answer of a relay (open, close, message) arrives on a promise job,
 * never inside the transport's own call, as a browser does it.
 */

type Mode = 'hold' | 'accept' | 'silent' | 'fail';

const CONNECTING = 0;
const OPEN = 1;
const CLOSING = 2;
const CLOSED = 3;

const later = (fn: () => void): void => {
  void Promise.resolve().then(fn);
};

export class ScriptedSocket implements SocketLike {
  binaryType: BinaryType = 'blob';
  readyState = CONNECTING;
  onopen: ((event: Event) => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onclose: ((event: CloseEvent) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  /** Everything the transport wrote, in order: strings for text, copies for binary. */
  readonly writes: (string | Uint8Array)[] = [];
  /** The binaryType at the moment the socket was first handed an event or a write. */
  binaryTypeAtFirstUse: BinaryType | null = null;
  /** The code the transport closed with, or null when it did not close it. */
  closedByClient: number | null = null;
  /** Date.now() when the transport made it. */
  readonly createdAt = Date.now();

  constructor(
    readonly url: string,
    private readonly relays: ScriptedRelays,
  ) {}

  get relay(): number {
    return this.relays.relayOf(this.url);
  }

  /** The room id of `<base>/r/<roomId>`. */
  get roomId(): string {
    return this.url.slice(this.url.lastIndexOf('/r/') + 3);
  }

  send(data: string | ArrayBufferLike | Blob | ArrayBufferView): void {
    this.touch();
    if (this.readyState !== OPEN) throw new DOMException('not open', 'InvalidStateError');
    if (typeof data === 'string') {
      this.writes.push(data);
      if (data === HEARTBEAT.request && this.relays.modeOf(this.relay) === 'accept') {
        later(() => this.message(HEARTBEAT.response));
      }
      return;
    }
    if (ArrayBuffer.isView(data)) {
      this.writes.push(new Uint8Array(data.buffer, data.byteOffset, data.byteLength).slice());
      return;
    }
    if (data instanceof ArrayBuffer) {
      this.writes.push(new Uint8Array(data).slice());
      return;
    }
    throw new TypeError('the scripted socket takes strings and byte views only');
  }

  close(code?: number): void {
    if (this.readyState === CLOSED || this.readyState === CLOSING) return;
    this.closedByClient = code ?? 1000;
    this.readyState = CLOSING;
    later(() => this.finish(code ?? 1005));
  }

  // --- driven by ScriptedRelays ---

  open(): void {
    if (this.readyState !== CONNECTING) return;
    this.touch();
    this.readyState = OPEN;
    this.onopen?.(new Event('open'));
  }

  message(data: string | Uint8Array): void {
    if (this.readyState !== OPEN) return;
    this.touch();
    const payload = typeof data === 'string' ? data : data.slice().buffer;
    this.onmessage?.(new MessageEvent('message', { data: payload }));
  }

  /** The relay ends the socket with this code. */
  serverClose(code: number): void {
    if (this.readyState === CLOSED) return;
    this.readyState = CLOSING;
    later(() => this.finish(code));
  }

  private finish(code: number): void {
    if (this.readyState === CLOSED) return;
    this.readyState = CLOSED;
    this.onclose?.(new CloseEvent('close', { code, wasClean: code !== 1006 }));
  }

  private touch(): void {
    this.binaryTypeAtFirstUse ??= this.binaryType;
  }
}

export interface ScriptedSocketClass {
  new (url: string): ScriptedSocket;
}

/** The relays, their sockets, and the knobs the contract harness asks for. */
export class ScriptedRelays {
  readonly sockets: ScriptedSocket[] = [];
  readonly WebSocket: ScriptedSocketClass;
  private readonly modes: Mode[];

  constructor(readonly urls: readonly string[]) {
    this.modes = urls.map(() => 'hold');
    // eslint-disable-next-line @typescript-eslint/no-this-alias -- the class below closes over the relays it belongs to
    const relays = this;
    this.WebSocket = class extends ScriptedSocket {
      constructor(url: string) {
        super(url, relays);
        relays.sockets.push(this);
        const mode = relays.modeOf(this.relay);
        if (mode === 'accept') later(() => this.open());
        if (mode === 'fail') this.serverClose(1006);
      }
    };
  }

  relayOf(url: string): number {
    const i = this.urls.findIndex((base) => url.startsWith(`${base}/r/`));
    if (i < 0) throw new Error(`no scripted relay for ${url}`);
    return i;
  }

  modeOf(relay: number): Mode {
    const mode = this.modes[relay];
    if (mode === undefined) throw new Error(`no relay ${relay}`);
    return mode;
  }

  at(relay: number, roomId?: string): ScriptedSocket[] {
    return this.sockets.filter((s) => s.relay === relay && (roomId === undefined || s.roomId === roomId));
  }

  /** The socket of this relay and room created last. */
  latest(relay: number, roomId: string): ScriptedSocket | undefined {
    return this.at(relay, roomId).at(-1);
  }

  accept(relay: number): void {
    this.modeOf(relay);
    this.modes[relay] = 'accept';
    for (const s of this.at(relay)) if (s.readyState === CONNECTING) s.open();
  }

  /** Attempts at this relay stay unanswered again, from now on. */
  hold(relay: number): void {
    this.modeOf(relay);
    this.modes[relay] = 'hold';
  }

  /** Every attempt at this relay fails at once, as an unreachable host does (close 1006, never open). */
  fail(relay: number): void {
    this.modeOf(relay);
    this.modes[relay] = 'fail';
  }

  deliver(relay: number, roomId: string, frame: Uint8Array): void {
    if (this.modeOf(relay) !== 'accept') return;
    for (const s of this.at(relay, roomId)) s.message(frame);
  }

  /** A text message from the relay, which a relay never sends except "pong". */
  deliverText(relay: number, roomId: string, text: string): void {
    for (const s of this.at(relay, roomId)) s.message(text);
  }

  sent(relay: number, roomId: string): Uint8Array[] {
    return this.at(relay, roomId).flatMap((s) => s.writes.filter((w): w is Uint8Array => typeof w !== 'string'));
  }

  pings(relay: number, roomId: string): number {
    return this.at(relay, roomId).flatMap((s) => s.writes.filter((w) => w === HEARTBEAT.request)).length;
  }

  silence(relay: number): void {
    this.modeOf(relay);
    this.modes[relay] = 'silent';
  }

  close(relay: number, code: number): void {
    for (const s of this.at(relay)) if (s.readyState === OPEN || s.readyState === CONNECTING) s.serverClose(code);
  }

  restore(relay: number): void {
    this.accept(relay);
  }

  openSockets(relay?: number): number {
    return this.sockets.filter((s) => s.readyState === OPEN && (relay === undefined || s.relay === relay)).length;
  }

  /** Every socket ever made, at one relay or at all. */
  created(relay?: number): number {
    return relay === undefined ? this.sockets.length : this.at(relay).length;
  }
}

/** The harness of `collabTransportContract` over scripted relays. */
export function harnessOf(relays: ScriptedRelays, transport: CollabTransportHarness['transport']): CollabTransportHarness {
  return {
    transport,
    accept: (i) => relays.accept(i),
    deliver: (i, room, frame) => relays.deliver(i, room, frame),
    sent: (i, room) => relays.sent(i, room),
    silence: (i) => relays.silence(i),
    close: (i, code) => relays.close(i, code),
    restore: (i) => relays.restore(i),
    openSockets: (i) => relays.openSockets(i),
  };
}
