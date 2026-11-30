import type { CollabTransportPort, RelayStatus, Room, RoomHandlers } from '../ports/collab-transport';

/** The limits and close codes of the relays (plan M3a, `@core/relay-core`), copied: the core may not import that package. */
export const RELAY_LIMITS = { maxPeersPerRoom: 32, maxMessageBytes: 262_144, maxMessagesPerSecond: 50 } as const;
export const RELAY_CLOSE = { roomFull: 4001, messageTooLarge: 4002, rateLimited: 4003, tooManyFromAddress: 4004, unsupportedData: 1003 } as const;

export interface MemoryRelayHubOptions {
  /** How many relays, or their URLs. Default 2 (`memory://relay-0`, `memory://relay-1`). 0 stands for "no relay configured". */
  relays?: number | readonly string[];
  /** A frame larger than this makes the relay close the sender's socket (as code 4002). Default 262,144. */
  maxFrameBytes?: number;
  /** More frames than this from one socket within a second make the relay close it (as code 4003). Default 50. */
  maxFramesPerSecond?: number;
  /** A room at a relay accepts this many open sockets; the next is refused (as code 4001). Default 32. */
  maxPeersPerRoom?: number;
  /** Delivery delay at every relay. 0 (the default) delivers on a microtask, never inside send(). */
  delayMs?: number;
  /** Time from a connection attempt to the relay's answer. 0 (the default): a microtask. */
  connectMs?: number;
  /** After the relay closes a socket for a broken limit, or a code other than "room full", the socket tries again after this long. Default 1,000. */
  reconnectMs?: number;
  /** A socket on a frozen relay notices the silence after this long (heartbeat 15 s plus 5 s for the answer) and goes to `waiting`. Default 20,000. */
  silenceMs?: number;
  /** false: relays start holding connections (`connecting`) until relayUp(i). Default true. */
  autoAccept?: boolean;
  /** false: oversized frames and frames over the rate are delivered, nothing is closed. Default true. */
  enforceLimits?: boolean;
}

/** What one relay does now. */
export type RelayMode =
  /** Accepts sockets and delivers. */
  | 'up'
  /** Leaves new connection attempts unanswered (`connecting`); open sockets keep working. */
  | 'hold'
  /** Gone: every socket goes to `waiting`, attempts fail at once. */
  | 'down'
  /** Stops answering: open sockets stay open but nothing is delivered, and after `silenceMs` they go to `waiting`. */
  | 'frozen';

export type FrameOutcome =
  /** Forwarded to the receivers in `to` (possibly none). Delivery may still be lost if a receiver leaves or its socket closes first. */
  | 'delivered'
  /** Removed by dropNext() before any receiver at this relay got it. */
  | 'dropped'
  /** Over maxFrameBytes: the relay closed the sender's socket. */
  | 'too-large'
  /** Over maxFramesPerSecond: the relay closed the sender's socket. */
  | 'rate-limited'
  /** The relay is frozen and ignored it. */
  | 'frozen';

/** One frame as one relay saw it. A frame sent through two open relays has two entries with the same `seq`. */
export interface HubFrame {
  seq: number;
  /** Date.now() when it was sent. */
  at: number;
  roomId: string;
  relay: number;
  /** The sending transport's id, or 'injected' for inject(). */
  from: string;
  /** A copy of the bytes. */
  bytes: Uint8Array;
  outcome: FrameOutcome;
  /** The transport ids it was forwarded to at this relay. */
  to: readonly string[];
}

/** One frame as one receiver got it (its onFrame was called). */
export interface HubDelivery {
  seq: number;
  at: number;
  roomId: string;
  relay: number;
  from: string;
  to: string;
  bytes: Uint8Array;
}

/** Which frames a dropNext() rule removes. Every field left out matches everything. */
export interface DropFilter {
  /** Only frames sent by this transport. */
  from?: TransportRef;
  /** Only the copies meant for this receiver (the others still get the frame). */
  to?: TransportRef;
  /** Only the copy that goes through this relay (the other relays still deliver it). */
  relay?: number;
}

export type TransportRef = MemoryCollabTransport | string;

type Timer = ReturnType<typeof setTimeout>;
type State = RelayStatus['state'];

interface Socket {
  readonly member: Member;
  readonly relay: number;
  state: State;
  /** Moves on at every open, so a delivery meant for an earlier connection is lost. */
  conn: number;
  /** Ignores attempts scheduled before the latest one. */
  attempt: number;
  /** Send times inside the last second, for the rate limit. */
  recent: number[];
}

interface Member {
  readonly id: string;
  readonly transport: MemoryCollabTransport;
  readonly roomId: string;
  readonly handlers: RoomHandlers;
  readonly sockets: Socket[];
  left: boolean;
  readonly timers: Set<Timer>;
}

interface Relay {
  readonly url: string;
  mode: RelayMode;
  delayMs: number;
}

interface DropRule {
  remaining: number;
  from: string | undefined;
  to: string | undefined;
  relay: number | undefined;
}

interface Channel {
  lastDue: number;
  timers: number;
}

const pairKey = (a: string, b: string): string => (a < b ? `${a}\u0000${b}` : `${b}\u0000${a}`);

/**
 * Relays in memory, for the core's tests. One hub stands for the relays of
 * plan M3a; `hub.transport()` gives each simulated browser its own
 * CollabTransportPort. The hub has no opinion about frames: it carries bytes.
 *
 * It keeps the relays' observable rules: a frame goes to every other open
 * socket of the room at that relay, never back to its sender; frames from one
 * sender arrive in order at each relay; a frame arrives once per relay it was
 * sent through (so up to relayCount times); the size, rate and room limits close
 * or refuse sockets as the relays do. Delivery is always asynchronous: a
 * microtask, or a timer when a delay is set, never inside send(). Connection
 * attempts and their answers are asynchronous too.
 *
 * Knobs (any transport argument takes the transport or its id):
 * - relays: `relayUp(i)`, `relayDown(i)`, `holdRelay(i)`, `freezeRelay(i)`,
 *   `closeRelay(i, code)` (4001 and 4004 refuse, any other code makes the
 *   sockets reconnect after `reconnectMs`), `roomFull(roomId, full, relay?)`;
 * - frames: `dropNext(n, filter?)`, `duplicateNext(n, filter?)`,
 *   `setDelay(ms, relay?)`, `inject(roomId, bytes, { relay? })` (raw bytes into
 *   a room, as from a socket no transport owns);
 * - browsers: `cut(a, b)` / `mend(a, b)` / `mend()` (frames between two
 *   transports are lost, sockets stay open), `disconnect(t)` / `reconnect(t)`
 *   (a browser goes offline: its sockets go to `waiting`, and open again later).
 *
 * Inspection: `log` (every frame each relay saw, with sender, bytes and
 * outcome), `deliveries` and `received(t)` (what each receiver got),
 * `bytesReceived(t, { unique })`, `sent(t)`, `members(roomId, relay?)`,
 * `openSockets(t?)`, `mode(i)`, `clearLog()`; on a transport, `joins` (every
 * room id it joined, in order) and `rooms()` (those not left). `leave()` clears
 * every timer the hub holds for that room, so a test can assert that none is left.
 */
export class MemoryRelayHub {
  readonly maxFrameBytes: number;
  readonly maxFramesPerSecond: number;
  readonly maxPeersPerRoom: number;
  readonly log: HubFrame[] = [];
  readonly deliveries: HubDelivery[] = [];

  private readonly relays: Relay[];
  private readonly memberSet = new Set<Member>();
  private readonly transports = new Map<string, MemoryCollabTransport>();
  private readonly cuts = new Set<string>();
  private readonly drops: DropRule[] = [];
  private readonly duplicates: DropRule[] = [];
  private readonly full = new Set<string>();
  private readonly channels = new Map<Socket, Channel>();
  private readonly connectMs: number;
  private readonly reconnectMs: number;
  private readonly silenceMs: number;
  private readonly enforceLimits: boolean;
  private seq = 0;
  private transportCount = 0;

  constructor(options: MemoryRelayHubOptions = {}) {
    const relays = options.relays ?? 2;
    const urls = typeof relays === 'number' ? Array.from({ length: relays }, (_, i) => `memory://relay-${i}`) : [...relays];
    const mode: RelayMode = options.autoAccept === false ? 'hold' : 'up';
    this.relays = urls.map((url) => ({ url, mode, delayMs: options.delayMs ?? 0 }));
    this.maxFrameBytes = options.maxFrameBytes ?? RELAY_LIMITS.maxMessageBytes;
    this.maxFramesPerSecond = options.maxFramesPerSecond ?? RELAY_LIMITS.maxMessagesPerSecond;
    this.maxPeersPerRoom = options.maxPeersPerRoom ?? RELAY_LIMITS.maxPeersPerRoom;
    this.connectMs = options.connectMs ?? 0;
    this.reconnectMs = options.reconnectMs ?? 1000;
    this.silenceMs = options.silenceMs ?? 20_000;
    this.enforceLimits = options.enforceLimits ?? true;
  }

  get relayCount(): number {
    return this.relays.length;
  }

  /** A new simulated browser. `name` becomes its id (default t1, t2, ...); ids are unique. */
  transport(name?: string): MemoryCollabTransport {
    this.transportCount++;
    const id = name ?? `t${this.transportCount}`;
    if (this.transports.has(id) || id === 'injected') throw new Error(`MemoryRelayHub: a transport named ${id} exists already`);
    const t = new MemoryCollabTransport(this, id);
    this.transports.set(id, t);
    return t;
  }

  // --- relay knobs ---

  /** The relay accepts and delivers again. Every socket of it that is not open tries now. */
  relayUp(relay: number): void {
    this.relayAt(relay).mode = 'up';
    for (const s of this.socketsAt(relay)) if (s.state !== 'open') this.connect(s);
  }

  /** The relay is gone: its sockets go to `waiting` until relayUp(). */
  relayDown(relay: number): void {
    this.relayAt(relay).mode = 'down';
    for (const s of this.socketsAt(relay)) if (s.state === 'open' || s.state === 'connecting') this.setState(s, 'waiting');
  }

  /** New attempts at this relay stay `connecting` until relayUp(); open sockets keep working. */
  holdRelay(relay: number): void {
    this.relayAt(relay).mode = 'hold';
  }

  /** The relay stops answering: nothing is delivered through it, and its open sockets go to `waiting` after `silenceMs`. relayUp() ends it. */
  freezeRelay(relay: number): void {
    this.relayAt(relay).mode = 'frozen';
    for (const s of this.socketsAt(relay)) {
      if (s.state !== 'open') continue;
      const conn = s.conn;
      this.later(s.member, this.silenceMs, () => {
        if (this.relayAt(relay).mode === 'frozen' && s.state === 'open' && s.conn === conn) this.setState(s, 'waiting');
      });
    }
  }

  /** The relay closes every socket it has with this code: 4001 and 4004 refuse them, any other code makes them reconnect after `reconnectMs`. */
  closeRelay(relay: number, code: number): void {
    for (const s of this.socketsAt(relay)) {
      if (s.state !== 'open' && s.state !== 'connecting') continue;
      this.closeSocket(s, code);
    }
  }

  /** While `full`, the room refuses new sockets (at one relay, or at all). Clearing it lets refused sockets of the room try again. */
  roomFull(roomId: string, full = true, relay?: number): void {
    const relays = relay === undefined ? this.relays.map((_, i) => i) : [relay];
    for (const i of relays) {
      if (full) this.full.add(`${i}|${roomId}`);
      else this.full.delete(`${i}|${roomId}`);
    }
    if (full) return;
    for (const m of this.memberSet) {
      if (m.roomId !== roomId) continue;
      for (const s of m.sockets) if (s.state === 'refused' && relays.includes(s.relay)) this.connect(s);
    }
  }

  mode(relay: number): RelayMode {
    return this.relayAt(relay).mode;
  }

  // --- frame knobs ---

  /** The next `n` frames that match are lost. Each send() counts once, whatever the number of relays and receivers. */
  dropNext(n: number, filter: DropFilter = {}): void {
    this.drops.push(this.rule(n, filter));
  }

  /** The next `n` frames that match arrive twice at each receiver (as if one relay delivered them twice). */
  duplicateNext(n: number, filter: DropFilter = {}): void {
    this.duplicates.push(this.rule(n, filter));
  }

  /** Delay of every later frame at one relay, or at all. Order per sender is kept even when the delay shrinks. */
  setDelay(ms: number, relay?: number): void {
    if (relay === undefined) for (const r of this.relays) r.delayMs = ms;
    else this.relayAt(relay).delayMs = ms;
  }

  /** Raw bytes into a room, as from a socket that belongs to no transport: delivered to every open socket of the room (at one relay, or at each). */
  inject(roomId: string, bytes: Uint8Array, options: { relay?: number } = {}): void {
    const seq = ++this.seq;
    const copy = bytes.slice();
    const relays = options.relay === undefined ? this.relays.map((_, i) => i) : [options.relay];
    for (const relay of relays) {
      const r = this.relayAt(relay);
      if (r.mode === 'down') continue;
      if (r.mode === 'frozen') {
        this.log.push({ seq, at: Date.now(), roomId, relay, from: 'injected', bytes: copy, outcome: 'frozen', to: [] });
        continue;
      }
      const targets = this.openAt(relay, roomId);
      this.log.push({ seq, at: Date.now(), roomId, relay, from: 'injected', bytes: copy, outcome: 'delivered', to: targets.map((s) => s.member.id) });
      for (const target of targets) this.schedule(target, seq, 'injected', copy);
    }
  }

  // --- browser knobs ---

  /** Frames between these two transports are lost, both ways, at every relay. Their sockets stay open. */
  cut(a: TransportRef, b: TransportRef): void {
    this.cuts.add(pairKey(idOf(a), idOf(b)));
  }

  /** Ends a cut between two transports, or every cut. Lost frames stay lost. */
  mend(a?: TransportRef, b?: TransportRef): void {
    if (a === undefined || b === undefined) this.cuts.clear();
    else this.cuts.delete(pairKey(idOf(a), idOf(b)));
  }

  /** The browser goes offline: every socket of it goes to `waiting` and stays there until reconnect(). */
  disconnect(t: TransportRef): void {
    const transport = this.transportOf(t);
    transport.offline = true;
    for (const m of this.memberSet) {
      if (m.transport !== transport) continue;
      for (const s of m.sockets) if (s.state !== 'waiting') this.setState(s, 'waiting');
    }
  }

  /** The browser is back: every socket of it that is not open tries again. */
  reconnect(t: TransportRef): void {
    const transport = this.transportOf(t);
    transport.offline = false;
    for (const m of this.memberSet) {
      if (m.transport !== transport) continue;
      for (const s of m.sockets) if (s.state !== 'open') this.connect(s);
    }
  }

  // --- inspection ---

  /** What this transport received (each onFrame call), in order. */
  received(t: TransportRef): HubDelivery[] {
    const id = idOf(t);
    return this.deliveries.filter((d) => d.to === id);
  }

  /** Bytes this transport received. `unique`: a frame that arrived through several relays (or twice) counts once. */
  bytesReceived(t: TransportRef, options: { unique?: boolean } = {}): number {
    const seen = new Set<number>();
    let total = 0;
    for (const d of this.received(t)) {
      if (options.unique) {
        if (seen.has(d.seq)) continue;
        seen.add(d.seq);
      }
      total += d.bytes.length;
    }
    return total;
  }

  /** Every frame this transport sent that reached a relay, one entry per relay. */
  sent(t: TransportRef): HubFrame[] {
    const id = idOf(t);
    return this.log.filter((f) => f.from === id);
  }

  /** Transport ids with an open socket in the room, at one relay or at any. */
  members(roomId: string, relay?: number): string[] {
    const ids = new Set<string>();
    for (const m of this.memberSet) {
      if (m.roomId !== roomId) continue;
      for (const s of m.sockets) if (s.state === 'open' && (relay === undefined || s.relay === relay)) ids.add(m.id);
    }
    return [...ids].sort();
  }

  /** Open sockets, of one transport or of all, at one relay or at all. */
  openSockets(t?: TransportRef, relay?: number): number {
    const id = t === undefined ? undefined : idOf(t);
    let n = 0;
    for (const m of this.memberSet) {
      if (id !== undefined && m.id !== id) continue;
      for (const s of m.sockets) if (s.state === 'open' && (relay === undefined || s.relay === relay)) n++;
    }
    return n;
  }

  clearLog(): void {
    this.log.length = 0;
    this.deliveries.length = 0;
  }

  // --- used by MemoryCollabTransport ---

  /** @internal */
  join(transport: MemoryCollabTransport, roomId: string, handlers: RoomHandlers): Room {
    const member: Member = { id: transport.id, transport, roomId, handlers, sockets: [], left: false, timers: new Set() };
    for (let relay = 0; relay < this.relays.length; relay++) member.sockets.push({ member, relay, state: 'connecting', conn: 0, attempt: 0, recent: [] });
    this.memberSet.add(member);
    transport.joins.push(roomId);
    for (const s of member.sockets) this.connect(s, false);
    return {
      send: (frame) => {
        if (!member.left) this.send(member, frame);
      },
      status: () => this.statusOf(member),
      leave: () => this.leave(member),
    };
  }

  /** @internal */
  roomsOf(transport: MemoryCollabTransport): string[] {
    return [...this.memberSet].filter((m) => m.transport === transport).map((m) => m.roomId);
  }

  // --- internals ---

  private send(member: Member, frame: Uint8Array): void {
    // Sent while no socket is open: dropped by the transport, and no knob counts it.
    if (!member.sockets.some((s) => s.state === 'open')) return;
    const seq = ++this.seq;
    const bytes = frame.slice();
    const at = Date.now();
    const drop = this.take(this.drops, member.id);
    const duplicate = this.take(this.duplicates, member.id);
    for (const s of member.sockets) {
      if (s.state !== 'open') continue;
      const relay = s.relay;
      const entry = (outcome: FrameOutcome, to: readonly string[] = []): void => {
        this.log.push({ seq, at, roomId: member.roomId, relay, from: member.id, bytes, outcome, to });
      };
      if (this.enforceLimits && bytes.length > this.maxFrameBytes) {
        entry('too-large');
        this.closeSocket(s, RELAY_CLOSE.messageTooLarge);
        continue;
      }
      if (this.enforceLimits) {
        s.recent = s.recent.filter((t) => at - t < 1000);
        if (s.recent.length >= this.maxFramesPerSecond) {
          entry('rate-limited');
          this.closeSocket(s, RELAY_CLOSE.rateLimited);
          continue;
        }
        s.recent.push(at);
      }
      if (this.relayAt(relay).mode === 'frozen') {
        entry('frozen');
        continue;
      }
      const matches = (rule: DropRule | null, target: string): boolean =>
        rule !== null && (rule.relay === undefined || rule.relay === relay) && (rule.to === undefined || rule.to === target);
      if (drop && drop.to === undefined && (drop.relay === undefined || drop.relay === relay)) {
        entry('dropped');
        continue;
      }
      const targets = this.openAt(relay, member.roomId).filter(
        (t) => t.member !== member && !this.cuts.has(pairKey(member.id, t.member.id)) && !matches(drop, t.member.id),
      );
      entry('delivered', targets.map((t) => t.member.id));
      for (const t of targets) {
        this.schedule(t, seq, member.id, bytes);
        if (matches(duplicate, t.member.id)) this.schedule(t, seq, member.id, bytes);
      }
    }
  }

  /** Queues one delivery to one socket, after earlier ones on the same socket. */
  private schedule(target: Socket, seq: number, from: string, bytes: Uint8Array): void {
    const conn = target.conn;
    const now = Date.now();
    let channel = this.channels.get(target);
    if (!channel) {
      channel = { lastDue: 0, timers: 0 };
      this.channels.set(target, channel);
    }
    const due = Math.max(now + this.relayAt(target.relay).delayMs, channel.lastDue);
    channel.lastDue = due;
    const deliver = (): void => {
      const m = target.member;
      const r = this.relayAt(target.relay);
      if (m.left || target.state !== 'open' || target.conn !== conn || r.mode === 'down' || r.mode === 'frozen') return;
      this.deliveries.push({ seq, at: Date.now(), roomId: m.roomId, relay: target.relay, from, to: m.id, bytes });
      m.handlers.onFrame(bytes.slice());
    };
    if (due <= now && channel.timers === 0) {
      queueMicrotask(deliver);
      return;
    }
    const ch = channel;
    ch.timers++;
    this.later(target.member, due - now, () => {
      ch.timers--;
      deliver();
    });
  }

  /** Starts an attempt: `connecting` now, the relay's answer after connectMs. */
  private connect(s: Socket, notify = true): void {
    if (s.member.left) return;
    if (notify) this.setState(s, 'connecting');
    else s.state = 'connecting';
    const attempt = ++s.attempt;
    const run = (): void => {
      if (attempt === s.attempt) this.answer(s);
    };
    if (this.connectMs <= 0) queueMicrotask(run);
    else this.later(s.member, this.connectMs, run);
  }

  private answer(s: Socket): void {
    const m = s.member;
    if (m.left || s.state !== 'connecting') return;
    if (m.transport.offline) {
      this.setState(s, 'waiting');
      return;
    }
    const relay = this.relayAt(s.relay);
    if (relay.mode === 'down') {
      this.setState(s, 'waiting');
      return;
    }
    if (relay.mode !== 'up') return; // hold, frozen: no answer
    if (this.full.has(`${s.relay}|${m.roomId}`) || this.openAt(s.relay, m.roomId).length >= this.maxPeersPerRoom) {
      this.setState(s, 'refused');
      return;
    }
    s.conn++;
    s.recent = [];
    this.setState(s, 'open');
  }

  private closeSocket(s: Socket, code: number): void {
    s.attempt++;
    if (code === RELAY_CLOSE.roomFull || code === RELAY_CLOSE.tooManyFromAddress) {
      this.setState(s, 'refused');
      return;
    }
    this.setState(s, 'waiting');
    const attempt = s.attempt;
    this.later(s.member, this.reconnectMs, () => {
      if (s.attempt === attempt && s.state === 'waiting' && !s.member.transport.offline) this.connect(s);
    });
  }

  private setState(s: Socket, state: State): void {
    if (s.state === state) return;
    s.state = state;
    const m = s.member;
    if (m.left) return;
    m.handlers.onStatus(this.statusOf(m));
  }

  private statusOf(m: Member): RelayStatus[] {
    return m.sockets.map((s) => ({ url: this.relayAt(s.relay).url, state: s.state }));
  }

  private leave(m: Member): void {
    if (m.left) return;
    m.left = true;
    for (const t of m.timers) clearTimeout(t);
    m.timers.clear();
    for (const s of m.sockets) {
      s.attempt++;
      s.state = 'waiting';
      this.channels.delete(s);
    }
    this.memberSet.delete(m);
  }

  /** A timer owned by a room member, cleared when it leaves. */
  private later(m: Member, ms: number, fn: () => void): void {
    const timer = setTimeout(() => {
      m.timers.delete(timer);
      if (!m.left) fn();
    }, ms);
    m.timers.add(timer);
  }

  private openAt(relay: number, roomId: string): Socket[] {
    const out: Socket[] = [];
    for (const m of this.memberSet) {
      if (m.roomId !== roomId || m.left) continue;
      const s = m.sockets[relay];
      if (s && s.state === 'open') out.push(s);
    }
    return out;
  }

  private socketsAt(relay: number): Socket[] {
    this.relayAt(relay);
    const out: Socket[] = [];
    for (const m of this.memberSet) {
      const s = m.sockets[relay];
      if (s) out.push(s);
    }
    return out;
  }

  private relayAt(relay: number): Relay {
    const r = this.relays[relay];
    if (!r) throw new Error(`MemoryRelayHub: no relay ${relay} (there are ${this.relays.length})`);
    return r;
  }

  private rule(n: number, filter: DropFilter): DropRule {
    return {
      remaining: n,
      from: filter.from === undefined ? undefined : idOf(filter.from),
      to: filter.to === undefined ? undefined : idOf(filter.to),
      relay: filter.relay,
    };
  }

  /** Uses up one frame of the first rule that matches this sender. */
  private take(rules: DropRule[], from: string): DropRule | null {
    const index = rules.findIndex((r) => r.remaining > 0 && (r.from === undefined || r.from === from));
    const rule = rules[index];
    if (!rule) return null;
    rule.remaining--;
    if (rule.remaining <= 0) rules.splice(index, 1);
    return rule;
  }

  private transportOf(t: TransportRef): MemoryCollabTransport {
    const transport = this.transports.get(idOf(t));
    if (!transport) throw new Error(`MemoryRelayHub: no transport ${idOf(t)}`);
    return transport;
  }
}

function idOf(t: TransportRef): string {
  return typeof t === 'string' ? t : t.id;
}

/** One simulated browser's CollabTransportPort on a MemoryRelayHub. */
export class MemoryCollabTransport implements CollabTransportPort {
  /** Every room id this transport joined, in order. */
  readonly joins: string[] = [];
  /** Set by hub.disconnect(); hub.reconnect() clears it. */
  offline = false;

  constructor(
    private readonly hub: MemoryRelayHub,
    readonly id: string,
  ) {}

  get relayCount(): number {
    return this.hub.relayCount;
  }

  get maxFrameBytes(): number {
    return this.hub.maxFrameBytes;
  }

  get maxFramesPerSecond(): number {
    return this.hub.maxFramesPerSecond;
  }

  join(roomId: string, handlers: RoomHandlers): Room {
    return this.hub.join(this, roomId, handlers);
  }

  /** Room ids joined and not left. */
  rooms(): string[] {
    return this.hub.roomsOf(this);
  }
}
