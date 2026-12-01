import { MAX_NAME_LENGTH } from './review';

export const MAX_CHAT_MESSAGE_LENGTH = 10_000;
export const MAX_CHAT_MESSAGES = 5_000;
export const MAX_CHAT_BYTES = 2_000_000;
export const CHAT_RATE = { perMinute: 30, perHour: 300 } as const;
export const CHAT_FUTURE_MS = 5 * 60_000;
export const MAX_CHAT_ID_LENGTH = 200;

export interface ChatMessage { id: string; author: { id: string; name: string }; at: number; text: string; editedAt: number | null }
export type ChatSegment =
  | { kind: 'text'; text: string }
  | { kind: 'link'; text: string; href: string }
  | { kind: 'math'; tex: string; display: boolean };

export function chatProblem(text: string): 'empty' | 'too-long' | null {
  if (text.length > MAX_CHAT_MESSAGE_LENGTH) return 'too-long';
  if (text.trim() === '') return 'empty';
  return null;
}

const MINUTE = 60_000;
const HOUR = 3_600_000;

export function withinRate(times: readonly number[], now: number): boolean {
  let minute = 0;
  let hour = 0;
  for (const t of times) {
    const age = now - t;
    if (age < 0 || age >= HOUR) continue;
    hour++;
    if (age < MINUTE) minute++;
    if (minute >= CHAT_RATE.perMinute || hour >= CHAT_RATE.perHour) return false;
  }
  return true;
}

export function chatOrder(a: { at: number; id: string }, b: { at: number; id: string }): number {
  if (a.at !== b.at) return a.at - b.at;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isTime = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
const isId = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= MAX_CHAT_ID_LENGTH;

export function parseChatMessage(value: unknown): ChatMessage | null {
  if (!isRecord(value)) return null;
  const { id, author, at, text, editedAt } = value;
  if (!isId(id) || !isTime(at) || typeof text !== 'string' || text.length > MAX_CHAT_MESSAGE_LENGTH) return null;
  if (editedAt !== null && !isTime(editedAt)) return null;
  if (!isRecord(author) || typeof author['id'] !== 'string' || author['id'].length > MAX_CHAT_ID_LENGTH) return null;
  const name = author['name'];
  if (typeof name !== 'string' || name.length > MAX_NAME_LENGTH) return null;
  return { id, author: { id: author['id'], name }, at, text, editedAt };
}

function utf8Length(s: string): number {
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    else if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length) {
      n += 4;
      i++;
    } else n += 3;
  }
  return n;
}

export function chatMessageBytes(m: ChatMessage): number {
  return utf8Length(m.id) + utf8Length(m.author.id) + utf8Length(m.author.name) + utf8Length(m.text) + 40;
}

export function chatView(versions: readonly ChatMessage[], removed: Iterable<string>): ChatMessage[] {
  const gone = new Set(removed);
  const byId = new Map<string, { anchor: ChatMessage; shown: ChatMessage | null; conflict: boolean }>();
  for (const v of versions) {
    if (gone.has(v.id)) continue;
    const valid = chatProblem(v.text) === null;
    const seen = byId.get(v.id);
    if (!seen) {
      byId.set(v.id, { anchor: v, shown: valid ? v : null, conflict: false });
      continue;
    }
    if (seen.anchor.at !== v.at || seen.anchor.author.id !== v.author.id) seen.conflict = true;
    else if (valid && (seen.shown === null || laterVersion(v, seen.shown))) seen.shown = v;
  }
  const shown: ChatMessage[] = [];
  for (const { shown: m, conflict } of byId.values()) if (m && !conflict) shown.push(m);
  shown.sort(chatOrder);

  const times = new Map<string, number[]>();
  const paced: ChatMessage[] = [];
  for (const m of shown) {
    let mine = times.get(m.author.id);
    if (!mine) {
      mine = [];
      times.set(m.author.id, mine);
    }
    if (!withinRate(recent(mine), m.at)) continue;
    mine.push(m.at);
    paced.push(m);
  }

  let bytes = 0;
  let first = paced.length;
  while (first > 0 && paced.length - first < MAX_CHAT_MESSAGES) {
    const m = paced[first - 1];
    if (!m) break;
    bytes += chatMessageBytes(m);
    if (bytes > MAX_CHAT_BYTES) break;
    first--;
  }
  return first === 0 ? paced : paced.slice(first);
}

function laterVersion(a: ChatMessage, b: ChatMessage): boolean {
  const ea = a.editedAt ?? -1;
  const eb = b.editedAt ?? -1;
  if (ea !== eb) return ea > eb;
  if (a.text !== b.text) return a.text > b.text;
  return a.author.name > b.author.name;
}

function recent(times: readonly number[]): readonly number[] {
  return times.length <= CHAT_RATE.perHour ? times : times.slice(times.length - CHAT_RATE.perHour);
}

export function unread(messages: readonly ChatMessage[], readUpTo: { id: string; at: number } | null, me: string): number {
  let n = 0;
  for (const m of messages) {
    if (m.author.id === me) continue;
    if (readUpTo && chatOrder(m, readUpTo) <= 0) continue;
    n++;
  }
  return n;
}

function endsLink(c: number): boolean {
  return c <= 0x20 || c === 0x7f || c === 0x22 || c === 0x27 || c === 0x3c || c === 0x3e || c === 0x5c || c === 0x60 || (c >= 0x80 && c <= 0x9f) || c === 0xa0 || c === 0x2028 || c === 0x2029 || c === 0x3000;
}
const TRAILING = new Set(['.', ',', ';', ':', '!', '?', ')', ']', '}', '*', '_', '~']);
const OPENER: Record<string, string> = { ')': '(', ']': '[', '}': '{' };
const WORD = /[\p{L}\p{N}_]/u;
const HOST_START = /[\p{L}\p{N}]/u;

function startsWithCi(text: string, at: number, prefix: string): boolean {
  return text.length - at >= prefix.length && text.slice(at, at + prefix.length).toLowerCase() === prefix;
}

const MAX_MAIL_LENGTH = 254;
const MAIL = /^[^@]+@[^@.][^@]*$/;

function linkAt(text: string, i: number): { end: number; href: string } | null {
  const scheme = startsWithCi(text, i, 'https://') ? 'https://' : startsWithCi(text, i, 'mailto:') ? 'mailto:' : null;
  if (!scheme) return null;
  if (i > 0 && WORD.test(text.charAt(i - 1))) return null;
  const from = i + scheme.length;
  if (scheme === 'https://' && !HOST_START.test(text.charAt(from))) return null;
  const limit = scheme === 'mailto:' ? Math.min(text.length, from + MAX_MAIL_LENGTH + 1) : text.length;
  let end = from;
  while (end < limit && !endsLink(text.charCodeAt(end))) end++;
  if (scheme === 'mailto:' && end - from > MAX_MAIL_LENGTH) return null;
  const brackets = new Map<string, number>();
  for (let k = from; k < end; k++) {
    const ch = text.charAt(k);
    if (ch === '(' || ch === ')' || ch === '[' || ch === ']' || ch === '{' || ch === '}') brackets.set(ch, (brackets.get(ch) ?? 0) + 1);
  }
  while (end > from) {
    const last = text.charAt(end - 1);
    if (!TRAILING.has(last)) break;
    const opener = OPENER[last];
    if (opener !== undefined) {
      if ((brackets.get(opener) ?? 0) >= (brackets.get(last) ?? 0)) break;
      brackets.set(last, (brackets.get(last) ?? 0) - 1);
    }
    end--;
  }
  const rest = text.slice(from, end);
  if (rest === '' || (scheme === 'mailto:' && !MAIL.test(rest))) return null;
  return { end, href: scheme + rest };
}

const isSpace = (c: string): boolean => c === ' ' || c === '\t' || c === '\r' || c === '\n' || c === '\f' || c === '\v';
const isDigit = (c: string): boolean => c >= '0' && c <= '9';

export function chatSegments(text: string): ChatSegment[] {
  const out: ChatSegment[] = [];
  let buffer = '';
  let textFrom = 0;
  const flushTo = (end: number): void => {
    buffer += text.slice(textFrom, end);
    if (buffer !== '') out.push({ kind: 'text', text: buffer });
    buffer = '';
  };
  const missingFrom = new Map<string, { from: number; stop: number }>();
  let lineEnd = -1;
  const endOfLine = (i: number): number => {
    if (i >= lineEnd) {
      const n = text.indexOf('\n', i);
      lineEnd = n === -1 ? text.length : n;
    }
    return lineEnd;
  };
  const found = new Map<string, { from: number; at: number }>();
  const nextIndex = (close: string, from: number): number => {
    const last = found.get(close);
    if (last && from >= last.from && from <= last.at) return last.at;
    const at = text.indexOf(close, from);
    const result = at === -1 ? Infinity : at;
    found.set(close, { from, at: result });
    return result;
  };
  const closer = (close: string, from: number, ok: (at: number) => boolean): number => {
    const stop = endOfLine(from);
    const missing = missingFrom.get(close);
    if (missing !== undefined && missing.from <= from && missing.stop === stop) return -1;
    let at = nextIndex(close, from);
    while (at + close.length <= stop) {
      if (ok(at)) return at;
      at = nextIndex(close, at + 1);
    }
    missingFrom.set(close, { from, stop });
    return -1;
  };

  let i = 0;
  while (i < text.length) {
    const c = text.charAt(i);
    if (c === 'h' || c === 'H' || c === 'm' || c === 'M') {
      const link = linkAt(text, i);
      if (link) {
        flushTo(i);
        out.push({ kind: 'link', text: text.slice(i, link.end), href: link.href });
        i = textFrom = link.end;
        continue;
      }
    } else if (c === '\\') {
      const next = text.charAt(i + 1);
      if (next === '$') {
        buffer += text.slice(textFrom, i) + '$';
        i += 2;
        textFrom = i;
        continue;
      }
      if (next === '(' || next === '[') {
        const close = next === '(' ? '\\)' : '\\]';
        const end = closer(close, i + 2, () => true);
        if (end !== -1 && text.slice(i + 2, end).trim() !== '') {
          flushTo(i);
          out.push({ kind: 'math', tex: text.slice(i + 2, end), display: next === '[' });
          i = textFrom = end + 2;
          continue;
        }
      }
    } else if (c === '$') {
      if (text.charAt(i + 1) === '$') {
        const end = closer('$$', i + 2, () => true);
        if (end !== -1 && text.slice(i + 2, end).trim() !== '') {
          flushTo(i);
          out.push({ kind: 'math', tex: text.slice(i + 2, end), display: true });
          i = textFrom = end + 2;
          continue;
        }
        i += 2;
        continue;
      }
      const after = text.charAt(i + 1);
      if (after !== '' && !isSpace(after)) {
        const end = closer('$', i + 1, (at) => at > i + 1 && !isSpace(text.charAt(at - 1)) && text.charAt(at - 1) !== '\\' && !isDigit(text.charAt(at + 1)) && text.charAt(at + 1) !== '$');
        if (end !== -1) {
          flushTo(i);
          out.push({ kind: 'math', tex: text.slice(i + 1, end), display: false });
          i = textFrom = end + 1;
          continue;
        }
      }
    }
    i++;
  }
  flushTo(text.length);
  return out;
}
