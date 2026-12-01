export const LIMITS = { maxPeersPerRoom: 32, maxMessageBytes: 262_144, maxMessagesPerSecond: 50, maxPeersPerAddress: 8 } as const;
export const CLOSE = { roomFull: 4001, messageTooLarge: 4002, rateLimited: 4003, tooManyFromAddress: 4004, unsupportedData: 1003 } as const;
export const HEARTBEAT = { request: 'ping', response: 'pong' } as const;

const WINDOW_MS = 1_000;
const ROOM_PATH = /^\/r\/([A-Za-z0-9_-]{22,64})$/;

export function parseRoomPath(pathname: string): { roomId: string } | null {
  const match = ROOM_PATH.exec(pathname);
  const roomId = match?.[1];
  return roomId === undefined ? null : { roomId };
}

export function isAllowedOrigin(origin: string | null, allowed: readonly string[]): boolean {
  if (allowed.includes('*')) return true;
  if (origin === null) return false;
  return allowed.includes(origin);
}

export type Action =
  | { type: 'accept' }
  | { type: 'reject'; code: number }
  | { type: 'forward'; to: readonly string[] }
  | { type: 'reply'; text: string }
  | { type: 'close'; socket: string; code: number }
  | { type: 'nothing' };
export interface Peer { id: string; address: string; recent: readonly number[] }

export function onJoin(peers: readonly Peer[], joining: { id: string; address: string }): Action {
  if (peers.length >= LIMITS.maxPeersPerRoom) return { type: 'reject', code: CLOSE.roomFull };
  const fromAddress = peers.filter((peer) => peer.address === joining.address).length;
  if (fromAddress >= LIMITS.maxPeersPerAddress) return { type: 'reject', code: CLOSE.tooManyFromAddress };
  return { type: 'accept' };
}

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

export function onText(text: string): Action {
  if (text === HEARTBEAT.request) return { type: 'reply', text: HEARTBEAT.response };
  return { type: 'close', socket: '', code: CLOSE.unsupportedData };
}
