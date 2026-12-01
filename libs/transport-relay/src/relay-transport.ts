import type { CollabTransportPort, RelayStatus, Room, RoomHandlers } from '@core/application';
import { CLOSE, HEARTBEAT, LIMITS } from '@core/relay-core';

export const RELAY_TIMING = {
  heartbeatAfterMs: 15_000,
  answerWithinMs: 5_000,
  connectWithinMs: 10_000,
  settleMs: 50,
  reconnectDelaysMs: [1_000, 2_000, 5_000, 15_000, 30_000] as const,
  jitter: 0.2,
  refusedRetryMs: 60_000,
  faultRetryMs: 30_000,
  faultWindowMs: 300_000,
  lateToleranceMs: 1_500,
} as const;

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

export interface RelayFault {
  url: string;
  code: number;
}

export interface RelayTransportOptions {
  relays: readonly string[];
  webSocket?: SocketClass;
  onRelayError?: (fault: RelayFault) => void;
  random?: () => number;
  events?: Pick<EventTarget, 'addEventListener' | 'removeEventListener'>;
}

const OPEN = 1;
const GIVE_UP = 4000;
const REFUSED = new Set<number>([CLOSE.roomFull, CLOSE.tooManyFromAddress]);
const FAULTS = new Set<number>([CLOSE.messageTooLarge, CLOSE.rateLimited, CLOSE.unsupportedData]);

type State = RelayStatus['state'];
type Timer = ReturnType<typeof setTimeout>;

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

class Link {
  state: State = 'connecting';
  private socket: SocketLike | null = null;
  private timer: Timer | null = null;
  private settling: Timer | null = null;
  private failures = 0;
  private heard = false;
  private lastHeard = 0;
  private pingAt: number | null = null;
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
    if (this.state !== 'refused') this.setState('connecting');
    let socket: SocketLike;
    try {
      const Socket = this.room.open();
      socket = new Socket(`${this.url}/r/${this.room.roomId}`);
    } catch {
      this.retry(this.backoff());
      return;
    }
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
    socket.onerror = () => undefined;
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
    } catch {}
  }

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
      try {
        this.socket?.send(HEARTBEAT.request);
      } catch {}
      return;
    }
    const socket = this.socket;
    this.settling = setTimeout(() => {
      this.settling = null;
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
    if (this.state !== 'open') this.accepted();
    this.lastHeard = Date.now();
    if (!this.heard) {
      this.heard = true;
      this.failures = 0;
    }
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
      return;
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
        this.armSilence(Math.max(0, this.lastHeard + RELAY_TIMING.heartbeatAfterMs - Date.now()));
      } else if (Date.now() - due > RELAY_TIMING.lateToleranceMs) {
        this.ping();
      } else {
        this.giveUp();
      }
    }, RELAY_TIMING.answerWithinMs);
  }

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
    } catch {}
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
