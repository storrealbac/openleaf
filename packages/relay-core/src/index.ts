// The rules of a relay room, shared by the Cloudflare Worker (apps/relay) and the
// Node server (apps/relay-node). Pure TypeScript: no timers, no I/O, no runtime API.
// The relay never looks inside a frame; it only counts bytes and messages.

export const LIMITS = { maxPeersPerRoom: 32, maxMessageBytes: 262_144, maxMessagesPerSecond: 50, maxPeersPerAddress: 8 } as const;
export const CLOSE = { roomFull: 4001, messageTooLarge: 4002, rateLimited: 4003, tooManyFromAddress: 4004, unsupportedData: 1003 } as const;
export const HEARTBEAT = { request: 'ping', response: 'pong' } as const;

/** The rate window in milliseconds: `maxMessagesPerSecond` counts messages inside it. */
const WINDOW_MS = 1_000;
const ROOM_PATH = /^\/r\/([A-Za-z0-9_-]{22,64})$/;

/** `"/r/<roomId>"`; the id is 22 to 64 characters of `A-Z a-z 0-9 - _`. Anything else is null. */
export function parseRoomPath(pathname: string): { roomId: string } | null {
  const match = ROOM_PATH.exec(pathname);
  const roomId = match?.[1];
  return roomId === undefined ? null : { roomId };
}

/** Exact match; "*" allows any; null is refused unless "*" is listed. */
export function isAllowedOrigin(origin: string | null, allowed: readonly string[]): boolean {
  if (allowed.includes('*')) return true;
  if (origin === null) return false;
  return allowed.includes(origin);
}

/** What the runtime must do after telling the room about an event. */
export type Action =
  | { type: 'accept' }
  | { type: 'reject'; code: number }
  | { type: 'forward'; to: readonly string[] }
  | { type: 'reply'; text: string }
  | { type: 'close'; socket: string; code: number }
  | { type: 'nothing' };
/** One room's rules. No timers, no I/O: the caller passes the time. Peers are described by the caller so a hibernated room can be rebuilt from its sockets. */
export interface Peer { id: string; address: string; recent: readonly number[] }   // recent: message times inside the last second

/**
 * A socket asks to join. `peers` are the sockets already in the room, not the joining one.
 * A full room is reported before a busy address. A reject's code is a WebSocket close code:
 * the runtime accepts the upgrade and closes at once with it, because a browser cannot read
 * the HTTP status of a refused upgrade.
 */
export function onJoin(peers: readonly Peer[], joining: { id: string; address: string }): Action {
  if (peers.length >= LIMITS.maxPeersPerRoom) return { type: 'reject', code: CLOSE.roomFull };
  const fromAddress = peers.filter((peer) => peer.address === joining.address).length;
  if (fromAddress >= LIMITS.maxPeersPerAddress) return { type: 'reject', code: CLOSE.tooManyFromAddress };
  return { type: 'accept' };
}

/**
 * A binary frame of `bytes` arrived from `from` at time `now` (milliseconds).
 * Returns what to do and the sender's new `recent` list, which the caller stores with the
 * socket. A refused frame is not counted. A frame is forwarded to every other peer, never
 * echoed.
 */
export function onBinary(peers: readonly Peer[], from: string, bytes: number, now: number): { action: Action; recent: readonly number[] } {
  const sender = peers.find((peer) => peer.id === from);
  const recent = (sender?.recent ?? []).filter((t) => now - t < WINDOW_MS && t <= now);
  if (bytes > LIMITS.maxMessageBytes) {
    return { action: { type: 'close', socket: from, code: CLOSE.messageTooLarge }, recent };
  }
  if (recent.length >= LIMITS.maxMessagesPerSecond) {
    return { action: { type: 'close', socket: from, code: CLOSE.rateLimited }, recent };
  }
  const to = peers.filter((peer) => peer.id !== from).map((peer) => peer.id);
  return { action: { type: 'forward', to }, recent: [...recent, now] };
}

/**
 * A text frame arrived. Only the heartbeat is allowed. onText is not told which socket
 * sent the text, so a close action carries `socket: ''`, which means "the sender".
 */
export function onText(text: string): Action {
  if (text === HEARTBEAT.request) return { type: 'reply', text: HEARTBEAT.response };
  return { type: 'close', socket: '', code: CLOSE.unsupportedData };
}
