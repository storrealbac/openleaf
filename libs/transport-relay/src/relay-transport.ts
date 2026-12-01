import type { CollabTransportPort, RelayStatus, Room, RoomHandlers } from '@core/application';
import { CLOSE, HEARTBEAT, LIMITS } from '@core/relay-core';

/**
 * CollabTransportPort over WebSockets to the relays of plan M3a. One socket per
 * relay per room, at `<relay>/r/<roomId>`. The transport carries opaque bytes; it
 * never looks inside a frame and never removes duplicates (a frame sent through
 * two relays arrives twice: the session drops the second copy by its nonce).
 *
 * One socket ("link") goes through these states:
 *
 *   connecting --open for settleMs, or a message--> open --close / no answer--> waiting --delay--> connecting
 *   connecting --close / no open within connectWithinMs--> waiting
 *   any --close 4001 or 4004--> refused --60 s--> (tries again, still shown refused)
 *   refused --open, then the relay answers the heartbeat sent at once--> open
 *
 * A relay refuses by accepting the upgrade and closing with 4001 or 4004 right away (a
 * browser cannot read the HTTP status of a refused upgrade), so the browser fires "open"
 * before the close. The session takes a link that opens as the cue to resync, so the link
 * does not report that "open": on first contact it waits settleMs, by when the close frame
 * sent behind the upgrade has made the socket CLOSING (its close event can take a round
 * trip more), or for the relay's first message. On a retry after a refusal only that first
 * message counts, which a refusing relay never sends.
 *
 * Heartbeat: when nothing arrived on an open socket for heartbeatAfterMs, send the
 * relay's text "ping"; when nothing at all arrives within answerWithinMs after it,
 * the socket is dead: close it and wait. Any message counts as an answer.
 *
 * Hidden page: browsers throttle timers in background tabs (Chrome to once a minute
 * after five minutes), but still deliver socket events. A dead verdict therefore
 * needs an answer wait that ran on time: when the timer that ends the wait fires more
 * than lateToleranceMs after it was due, the wait did not happen in real time, so
 * the transport sends another ping and waits again instead. A relay that really died
 * is still found as soon as one wait runs on time, and a closed TCP connection is
 * reported by the browser's own close event, which throttling does not delay.
 */

/** The timing of the plan's "Transport constants", plus this adapter's own choices. */
export const RELAY_TIMING = {
  /** Silence on an open socket before the heartbeat is sent (plan). */
  heartbeatAfterMs: 15_000,
  /** Wait for anything after the heartbeat before the socket counts as dead (plan). */
  answerWithinMs: 5_000,
  /** Wait for a connection attempt to open. Adapter choice: TLS on a slow mobile link can take longer than 5 s. */
  connectWithinMs: 10_000,
  /** A new socket that is still open after this long was not refused. Adapter choice: frames sent back to back arrive well within it, and nobody notices it. */
  settleMs: 50,
  /** Delays before each further attempt (plan); the last repeats. */
  reconnectDelaysMs: [1_000, 2_000, 5_000, 15_000, 30_000] as const,
  /** Every delay gets up to this share on top, at random (plan). */
  jitter: 0.2,
  /** "Room full" or "too many from this address": try again after this long, plus jitter. */
  refusedRetryMs: 60_000,
  /** The relay closed us for a broken limit a second time within faultWindowMs: wait this long, plus jitter. */
  faultRetryMs: 30_000,
  faultWindowMs: 300_000,
  /** A heartbeat wait whose timer fired later than this after it was due did not run in real time. */
  lateToleranceMs: 1_500,
} as const;

/** The part of the browser's WebSocket the transport uses, so tests can pass a scripted class. */
export interface SocketLike {
  binaryType: BinaryType;
  readonly readyState: number;
  onopen: ((event: Event) => void) | null;
  onmessage: ((event: MessageEvent) => void) | null;
  onclose: ((event: CloseEvent) => void) | null;
  onerror: ((event: Event) => void) | null;
  send(data: string | ArrayBufferView<ArrayBuffer>): void;
  close(code?: number, reason?: string): void;
}

export type SocketClass = new (url: string) => SocketLike;

/** A relay closed a socket for a limit this side broke: a bug here, never the user's doing. */
export interface RelayFault {
  url: string;
  code: number;
}

export interface RelayTransportOptions {
  /** Base URLs of the relays, `ws://` or `wss://`. The room is at `<relay>/r/<roomId>`. Empty: collaboration is not configured. */
  relays: readonly string[];
  /** The WebSocket class. Default: the global one, looked up only when a socket is made. */
  webSocket?: SocketClass;
  /** Called when a relay closed a socket for a broken limit (too large, too fast, text it does not take). Default: nothing. */
  onRelayError?: (fault: RelayFault) => void;
  /** A number in [0, 1) for the random extra on each delay. Default Math.random. */
  random?: () => number;
  /** Where `online` events come from. Default: globalThis, when it has addEventListener. */
  events?: Pick<EventTarget, 'addEventListener' | 'removeEventListener'>;
}

const OPEN = 1;
/** Close code this side uses when it gives up on a socket. 4000 to 4999 is free for applications. */
const GIVE_UP = 4000;
const REFUSED = new Set<number>([CLOSE.roomFull, CLOSE.tooManyFromAddress]);
const FAULTS = new Set<number>([CLOSE.messageTooLarge, CLOSE.rateLimited, CLOSE.unsupportedData]);

type State = RelayStatus['state'];
type Timer = ReturnType<typeof setTimeout>;

/** The base URL as given, without trailing slashes; throws for anything but ws:// or wss://. */
function normalise(raw: string): string {
  const url = new URL(raw);
  if (url.protocol !== 'ws:' && url.protocol !== 'wss:') throw new Error(`relay URL must start with ws:// or wss://: ${raw}`);
  return raw.replace(/\/+$/, '');
}

const INERT_ROOM: Room = { send: () => undefined, status: () => [], leave: () => undefined };

export function createRelayTransport(options: RelayTransportOptions): CollabTransportPort {
  const urls = options.relays.map(normalise);
  if (new Set(urls).size !== urls.length) throw new Error('a relay is listed twice');
  return {
    relayCount: urls.length,
    maxFrameBytes: LIMITS.maxMessageBytes,
    maxFramesPerSecond: LIMITS.maxMessagesPerSecond,
    join(roomId, handlers) {
      if (urls.length === 0) return INERT_ROOM;
      return new RelayRoom(roomId, urls, handlers, options);
    },
  };
}

class RelayRoom implements Room {
  private readonly links: Link[];
  private left = false;
  private readonly onOnline = (): void => {
    for (const link of this.links) link.online();
  };
  private readonly events: RelayTransportOptions['events'];

  constructor(
    roomId: string,
    urls: readonly string[],
    private readonly handlers: RoomHandlers,
    options: RelayTransportOptions,
  ) {
    const room: LinkRoom = {
      roomId,
      frame: (bytes) => {
        if (!this.left) this.handlers.onFrame(bytes);
      },
      changed: () => {
        if (!this.left) this.handlers.onStatus(this.status());
      },
      open: () => options.webSocket ?? globalWebSocket(),
      random: options.random ?? Math.random,
      fault: (fault) => {
        if (!this.left) options.onRelayError?.(fault);
      },
    };
    this.links = urls.map((url) => new Link(url, room));
    this.events = options.events ?? (typeof globalThis.addEventListener === 'function' ? globalThis : undefined);
    this.events?.addEventListener('online', this.onOnline);
    for (const link of this.links) link.connect();
  }

  send(frame: Uint8Array): void {
    if (this.left || frame.byteLength > LIMITS.maxMessageBytes) return;
    const data = sendable(frame);
    for (const link of this.links) link.send(data);
  }

  status(): readonly RelayStatus[] {
    return this.links.map((link) => ({ url: link.url, state: link.state }));
  }

  leave(): void {
    if (this.left) return;
    this.left = true;
    this.events?.removeEventListener('online', this.onOnline);
    for (const link of this.links) link.stop();
  }
}

function globalWebSocket(): SocketClass {
  if (typeof WebSocket === 'undefined') throw new Error('this browser has no WebSocket');
  return WebSocket;
}

/** The bytes of a view as WebSocket.send takes them: a view on shared memory is copied. */
function sendable(frame: Uint8Array): Uint8Array<ArrayBuffer> {
  if (frame.buffer instanceof ArrayBuffer) return new Uint8Array(frame.buffer, frame.byteOffset, frame.byteLength);
  return new Uint8Array(frame);
}

interface LinkRoom {
  roomId: string;
  frame(bytes: Uint8Array): void;
  changed(): void;
  open(): SocketClass;
  random(): number;
  fault(fault: RelayFault): void;
}

/** One relay of one room: its current socket, its timers and its state. */
class Link {
  state: State = 'connecting';
  private socket: SocketLike | null = null;
  private timer: Timer | null = null;
  /** Runs from "open" on first contact until the link counts as open, beside the connect timer. */
  private settling: Timer | null = null;
  /** Failed attempts since the relay last proved it works; picks the next delay. */
  private failures = 0;
  /** Whether the current socket received anything since it opened. */
  private heard = false;
  private lastHeard = 0;
  /** Date.now() when the heartbeat was sent; null while none is waiting for an answer. */
  private pingAt: number | null = null;
  /** Date.now() of the last close for a broken limit, for the repeat rule. */
  private lastFault: number | null = null;
  private stopped = false;

  constructor(
    readonly url: string,
    private readonly room: LinkRoom,
  ) {}

  connect(): void {
    if (this.stopped) return;
    this.clearTimer();
    this.drop();
    // A retry after a refusal stays "refused" until the relay answers on the open socket (see
    // opened()), so a relay that still refuses never shows the link open between two refusals.
    if (this.state !== 'refused') this.setState('connecting');
    let socket: SocketLike;
    try {
      const Socket = this.room.open();
      socket = new Socket(`${this.url}/r/${this.room.roomId}`);
    } catch {
      this.retry(this.backoff());
      return;
    }
    // First, before any event can be delivered: a Blob would be read asynchronously and reorder frames.
    socket.binaryType = 'arraybuffer';
    this.socket = socket;
    this.heard = false;
    this.pingAt = null;
    socket.onopen = () => {
      if (this.socket === socket) this.opened();
      else socket.close(GIVE_UP);
    };
    socket.onmessage = (event) => {
      if (this.socket === socket) this.received(event.data);
    };
    socket.onclose = (event) => {
      if (this.socket === socket) this.closed(event.code);
    };
    socket.onerror = () => undefined;   // a close event always follows
    this.timer = setTimeout(() => {
      this.timer = null;
      if (this.socket === socket && this.state !== 'open') this.giveUp();
    }, RELAY_TIMING.connectWithinMs);
  }

  send(data: Uint8Array<ArrayBuffer>): void {
    const socket = this.socket;
    if (this.state !== 'open' || socket === null || socket.readyState !== OPEN) return;
    try {
      socket.send(data);
    } catch {
      // The socket is closing; its close event follows.
    }
  }

  /** The page came back online: try a waiting relay now, and check an open one. */
  online(): void {
    if (this.stopped) return;
    if (this.state === 'waiting') this.connect();
    else if (this.state === 'open' && this.pingAt === null) this.ping();
  }

  stop(): void {
    this.stopped = true;
    this.clearTimer();
    this.drop();
  }

  private opened(): void {
    if (this.state === 'refused') {
      // A relay refuses by completing the upgrade and closing at once, so "open" alone does not
      // say it took the socket. Ask with the heartbeat: a refusing relay closes before it could
      // answer, a relay that took the socket answers within one round trip. The connect timer
      // keeps running, so a relay that answers nothing is given up on as before.
      try {
        this.socket?.send(HEARTBEAT.request);
      } catch {
        // Closing; its close event follows.
      }
      return;
    }
    const socket = this.socket;
    this.settling = setTimeout(() => {
      this.settling = null;
      // Not open any more: the relay closed it, and its close event follows or the connect timer ends it.
      if (socket?.readyState === OPEN) this.accepted();
    }, RELAY_TIMING.settleMs);
  }

  private accepted(): void {
    this.clearTimer();
    this.clearSettling();
    this.lastHeard = Date.now();
    this.setState('open');
    this.armSilence(RELAY_TIMING.heartbeatAfterMs);
  }

  private received(data: unknown): void {
    // The first word from a relay is its proof that it took the socket.
    if (this.state !== 'open') this.accepted();
    this.lastHeard = Date.now();
    if (!this.heard) {
      this.heard = true;
      this.failures = 0;
    }
    // Only binary frames are the room's; text is the heartbeat answer, anything else is ignored.
    if (data instanceof ArrayBuffer) this.room.frame(new Uint8Array(data));
  }

  private closed(code: number): void {
    this.drop();
    if (REFUSED.has(code)) {
      this.setState('refused');
      this.retry(this.jittered(RELAY_TIMING.refusedRetryMs));
      return;
    }
    if (FAULTS.has(code)) {
      const now = Date.now();
      const repeated = this.lastFault !== null && now - this.lastFault < RELAY_TIMING.faultWindowMs;
      this.lastFault = now;
      this.room.fault({ url: this.url, code });
      this.setState('waiting');
      this.retry(repeated ? this.jittered(RELAY_TIMING.faultRetryMs) : this.backoff());
      return;
    }
    this.setState('waiting');
    this.retry(this.backoff());
  }

  /** This side ends the socket: no open in time, or no answer to the heartbeat. */
  private giveUp(): void {
    this.drop();
    this.setState('waiting');
    this.retry(this.backoff());
  }

  private retry(delay: number): void {
    if (this.stopped) return;
    if (this.state === 'connecting') this.setState('waiting');
    this.clearTimer();
    this.timer = setTimeout(() => {
      this.timer = null;
      this.connect();
    }, delay);
  }

  private backoff(): number {
    const delays = RELAY_TIMING.reconnectDelaysMs;
    const base = delays[Math.min(this.failures, delays.length - 1)] ?? RELAY_TIMING.faultRetryMs;
    this.failures++;
    return this.jittered(base);
  }

  private jittered(ms: number): number {
    const r = Math.min(Math.max(this.room.random(), 0), 1);
    return ms + ms * RELAY_TIMING.jitter * r;
  }

  /** Checks for silence `ms` from now; re-arms itself while frames keep arriving. */
  private armSilence(ms: number): void {
    this.clearTimer();
    this.timer = setTimeout(() => {
      this.timer = null;
      if (this.state !== 'open') return;
      const quiet = Date.now() - this.lastHeard;
      if (quiet < RELAY_TIMING.heartbeatAfterMs) this.armSilence(RELAY_TIMING.heartbeatAfterMs - quiet);
      else this.ping();
    }, ms);
  }

  private ping(): void {
    const socket = this.socket;
    if (socket === null || socket.readyState !== OPEN) return;
    try {
      socket.send(HEARTBEAT.request);
    } catch {
      return;   // closing; its close event follows
    }
    const sentAt = Date.now();
    this.pingAt = sentAt;
    const due = sentAt + RELAY_TIMING.answerWithinMs;
    this.clearTimer();
    this.timer = setTimeout(() => {
      this.timer = null;
      if (this.state !== 'open' || this.socket !== socket) return;
      this.pingAt = null;
      if (this.lastHeard >= sentAt) {
        // Answered: measure the next silence from the last thing heard.
        this.armSilence(Math.max(0, this.lastHeard + RELAY_TIMING.heartbeatAfterMs - Date.now()));
      } else if (Date.now() - due > RELAY_TIMING.lateToleranceMs) {
        // The wait did not run in real time (a throttled background tab): it proves nothing.
        this.ping();
      } else {
        this.giveUp();
      }
    }, RELAY_TIMING.answerWithinMs);
  }

  /** Detaches and closes the current socket, so nothing it does later reaches the room. */
  private drop(): void {
    const socket = this.socket;
    this.socket = null;
    this.pingAt = null;
    this.clearSettling();
    if (socket === null) return;
    socket.onopen = null;
    socket.onmessage = null;
    socket.onclose = null;
    socket.onerror = null;
    try {
      socket.close(GIVE_UP);
    } catch {
      // Already closed.
    }
  }

  private clearTimer(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
  }

  private clearSettling(): void {
    if (this.settling !== null) clearTimeout(this.settling);
    this.settling = null;
  }

  private setState(state: State): void {
    if (this.state === state || this.stopped) return;
    this.state = state;
    this.room.changed();
  }
}
