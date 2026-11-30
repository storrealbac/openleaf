// Who may join a project's room and who may change its document. Stored in the
// project file as `.project/access.json`, outside the live document, so Drive's
// own permissions decide who can read it and who can change it.

export interface EditorKey { publicKey: string; email: string; addedAt: number }   // publicKey: base64url of the 32-byte Ed25519 key
export interface RemovedKey { publicKey: string; at: number }
export interface ProjectAccess {
  roomId: string;                      // 32 characters of base64url, from 24 random bytes
  roomKey: string;                     // base64url of 32 random bytes
  epoch: number;                       // 1 when sharing is turned on, plus 1 at each rotation
  editors: readonly EditorKey[];
  removed: readonly RemovedKey[];
}

const byPublicKey = (a: { publicKey: string }, b: { publicKey: string }): number =>
  a.publicKey < b.publicKey ? -1 : a.publicKey > b.publicKey ? 1 : 0;

/** The room of the higher epoch; on equal epochs the greater roomId, then the greater roomKey (so the choice never depends on the order). */
function pickRoom(a: ProjectAccess, b: ProjectAccess): ProjectAccess {
  if (a.epoch !== b.epoch) return a.epoch > b.epoch ? a : b;
  if (a.roomId !== b.roomId) return a.roomId > b.roomId ? a : b;
  return a.roomKey >= b.roomKey ? a : b;
}

/**
 * Room fields from the higher epoch; on equal epochs with different rooms, the greater roomId. A key is listed when its latest addedAt is later than its latest removal. Commutative, associative, idempotent.
 *
 * Per key the result keeps the latest addition (on equal times, the greater
 * email) and the latest removal; both lists come out sorted by public key.
 * Idempotence holds for values this function returns (and for any value that is
 * already in that form); merging a hand-made value with itself puts it in that form.
 */
export function mergeAccess(a: ProjectAccess, b: ProjectAccess): ProjectAccess {
  const room = pickRoom(a, b);
  const added = new Map<string, EditorKey>();
  for (const e of [...a.editors, ...b.editors]) {
    const current = added.get(e.publicKey);
    if (!current || e.addedAt > current.addedAt || (e.addedAt === current.addedAt && e.email > current.email)) {
      added.set(e.publicKey, { publicKey: e.publicKey, email: e.email, addedAt: e.addedAt });
    }
  }
  const removedAt = new Map<string, number>();
  for (const r of [...a.removed, ...b.removed]) removedAt.set(r.publicKey, Math.max(r.at, removedAt.get(r.publicKey) ?? -Infinity));
  const editors = [...added.values()]
    .filter((e) => {
      const at = removedAt.get(e.publicKey);
      return at === undefined || e.addedAt > at;
    })
    .sort(byPublicKey);
  const removed = [...removedAt].map(([publicKey, at]) => ({ publicKey, at })).sort(byPublicKey);
  return { roomId: room.roomId, roomKey: room.roomKey, epoch: room.epoch, editors, removed };
}

const ROOM_ID = /^[A-Za-z0-9_-]{32}$/;
/** 32 bytes in base64url without padding: 43 characters, the last one carrying 2 unused zero bits. */
const KEY_32 = /^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/;

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const hasExactly = (v: Record<string, unknown>, keys: readonly string[]): boolean => {
  const own = Object.keys(v);
  return own.length === keys.length && keys.every((k) => Object.hasOwn(v, k));
};
const isTime = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;

function parseEditor(v: unknown): EditorKey | null {
  if (!isRecord(v) || !hasExactly(v, ['publicKey', 'email', 'addedAt'])) return null;
  const { publicKey, email, addedAt } = v;
  if (typeof publicKey !== 'string' || !KEY_32.test(publicKey)) return null;
  if (typeof email !== 'string' || email.length === 0) return null;
  if (!isTime(addedAt)) return null;
  return { publicKey, email, addedAt };
}

function parseRemoved(v: unknown): RemovedKey | null {
  if (!isRecord(v) || !hasExactly(v, ['publicKey', 'at'])) return null;
  const { publicKey, at } = v;
  if (typeof publicKey !== 'string' || !KEY_32.test(publicKey)) return null;
  if (!isTime(at)) return null;
  return { publicKey, at };
}

function parseList<T extends { publicKey: string }>(v: unknown, item: (x: unknown) => T | null): T[] | null {
  if (!Array.isArray(v)) return null;
  const out: T[] = [];
  const seen = new Set<string>();
  for (const x of v) {
    const parsed = item(x);
    if (!parsed || seen.has(parsed.publicKey)) return null;
    seen.add(parsed.publicKey);
    out.push(parsed);
  }
  return out;
}

/**
 * Strict: exactly the five fields, a room id of 32 base64url characters, a room
 * key and public keys of 32 bytes in base64url, an epoch of 1 or more, times as
 * non-negative integers, a non-empty email, and each key at most once per list.
 * Anything else gives null. Returns a fresh copy.
 */
export function parseAccess(value: unknown): ProjectAccess | null {
  if (!isRecord(value) || !hasExactly(value, ['roomId', 'roomKey', 'epoch', 'editors', 'removed'])) return null;
  const { roomId, roomKey, epoch } = value;
  if (typeof roomId !== 'string' || !ROOM_ID.test(roomId)) return null;
  if (typeof roomKey !== 'string' || !KEY_32.test(roomKey)) return null;
  if (typeof epoch !== 'number' || !Number.isSafeInteger(epoch) || epoch < 1) return null;
  const editors = parseList(value['editors'], parseEditor);
  const removed = parseList(value['removed'], parseRemoved);
  if (!editors || !removed) return null;
  return { roomId, roomKey, epoch, editors, removed };
}

/**
 * The eight presence colors: mid-tone hues that keep a contrast of at least 3.5:1
 * against both white and #1a1a1a, and differ in hue.
 */
export const PRESENCE_COLORS: readonly string[] = [
  '#d9480f', // orange
  '#2b8a3e', // green
  '#1c7ed6', // blue
  '#ae3ec9', // purple
  '#e03131', // red
  '#0c8599', // teal
  '#a66a00', // amber
  '#7950f2', // violet
];

/** One of 8 fixed colors, readable on light and dark. The same seed always gives the same color. */
export function presenceColor(seed: string): string {
  // FNV-1a over the UTF-16 code units.
  let h = 0x811c9dc5;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return PRESENCE_COLORS[h % PRESENCE_COLORS.length] ?? '#1c7ed6';
}
