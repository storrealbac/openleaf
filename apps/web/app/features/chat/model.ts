// The chat pane's model (M4i), in plain TypeScript: how messages are grouped by
// day and author, which of them are drawn (the last page, then older pages), how
// a long message is cut without breaking a link or a formula, which arrival is
// announced, the page title with the unread count, and how a refusal is said in
// words. The screen is ChatPane.tsx; it is tested end to end
// (tests/e2e/140 to 145), this file by apps/web/test/chat.test.ts.
//
// A message's text is never HTML: ChatText.tsx draws the segments that
// chatSegments (@core/domain) cuts it into, as React text, real links (https:
// and mailto: only) and formulas.
import { ChatError, NotOwnMessageError, ReadOnlyProjectError, SIGNED_OUT_AUTHOR, type ChatMessage, type ChatSegment } from '@core/application';
import { MAX_CHAT_MESSAGE_LENGTH } from '@core/domain';

/** Messages drawn at first, and added per "Show earlier messages" (Overleaf's page). */
export const CHAT_PAGE = 50;
/** Messages of one author less than this far apart are one group (Overleaf's 5 minutes). */
export const GROUP_GAP_MS = 5 * 60_000;
/** A message longer than this many characters is cut, with a way to read all of it. */
export const CHAT_PREVIEW = 1_200;
/** The count of characters is shown from this length on. */
export const COUNT_FROM = MAX_CHAT_MESSAGE_LENGTH - 1_000;
/** The view counts as "at the bottom" within this many pixels of it. */
export const BOTTOM_SLACK_PX = 32;

// ---------------------------------------------------------------------------
// Days and groups

export interface ChatGroup {
  /** The first message's id: stable while the group grows. */
  key: string;
  authorId: string;
  authorName: string;
  at: number;
  messages: readonly ChatMessage[];
}

export interface ChatDay {
  /** YYYY-MM-DD in the time zone. */
  key: string;
  /** The first message's time, to name the day. */
  at: number;
  groups: readonly ChatGroup[];
}

const dayFormats = new Map<string, Intl.DateTimeFormat>();
function dayFormat(timeZone: string | undefined): Intl.DateTimeFormat {
  const key = timeZone ?? '';
  let f = dayFormats.get(key);
  if (!f) {
    f = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' });
    dayFormats.set(key, f);
  }
  return f;
}

/** The calendar day of a time, as YYYY-MM-DD, in the time zone (the browser's by default). */
export function dayKey(at: number, timeZone?: string): string {
  return dayFormat(timeZone).format(at);
}

/**
 * Messages (oldest first) by day, and within a day by author: one group while
 * the same author writes again within GROUP_GAP_MS of their previous message.
 */
export function groupMessages(messages: readonly ChatMessage[], timeZone?: string, gapMs = GROUP_GAP_MS): ChatDay[] {
  const days: { key: string; at: number; groups: ChatGroup[] }[] = [];
  let day: (typeof days)[number] | undefined;
  let group: { key: string; authorId: string; authorName: string; at: number; messages: ChatMessage[] } | undefined;
  let last: ChatMessage | undefined;
  for (const m of messages) {
    const key = dayKey(m.at, timeZone);
    if (!day || day.key !== key) {
      day = { key, at: m.at, groups: [] };
      days.push(day);
      group = undefined;
    }
    if (!group || !last || last.author.id !== m.author.id || m.at - last.at >= gapMs) {
      group = { key: m.id, authorId: m.author.id, authorName: m.author.name, at: m.at, messages: [] };
      day.groups.push(group);
    }
    group.messages.push(m);
    last = m;
  }
  return days;
}

/** The day's heading: today, yesterday, or the date. */
export function dayLabel(at: number, now: number, language: string, timeZone?: string): { kind: 'today' | 'yesterday' | 'date'; text: string } {
  const day = dayKey(at, timeZone);
  if (day === dayKey(now, timeZone)) return { kind: 'today', text: '' };
  if (day === dayKey(now - 24 * 3_600_000, timeZone)) return { kind: 'yesterday', text: '' };
  return { kind: 'date', text: new Intl.DateTimeFormat(language, { timeZone, dateStyle: 'full' }).format(at) };
}

/** A message's time of day, short. */
export function timeLabel(at: number, language: string, timeZone?: string): string {
  return new Intl.DateTimeFormat(language, { timeZone, timeStyle: 'short' }).format(at);
}

/** Whether a name is the one a signed-out session writes under (shown translated). */
export const isSignedOutName = (name: string): boolean => name === SIGNED_OUT_AUTHOR;

// ---------------------------------------------------------------------------
// Which messages are drawn

/**
 * Where the drawn messages start: at `firstId` when the user loaded earlier
 * pages (the anchor stays while new messages arrive), else the last `page`.
 * An anchor that is gone (removed) falls back to the last page.
 */
export function windowStart(messages: readonly ChatMessage[], firstId: string | null, page = CHAT_PAGE): number {
  if (firstId !== null) {
    const at = messages.findIndex((m) => m.id === firstId);
    if (at >= 0) return at;
  }
  return Math.max(0, messages.length - page);
}

/** The anchor after "Show earlier messages": one page before `start`. */
export function earlierAnchor(messages: readonly ChatMessage[], start: number, page = CHAT_PAGE): string | null {
  const next = Math.max(0, start - page);
  return messages[next]?.id ?? null;
}

// ---------------------------------------------------------------------------
// Long messages

/**
 * The segments of a message up to about `max` characters: whole segments while
 * they fit; a text segment that crosses the limit is cut (never inside a
 * surrogate pair); a link or a formula that crosses it is left out, so neither
 * is ever drawn broken.
 */
export function cutSegments(segments: readonly ChatSegment[], max = CHAT_PREVIEW): { segments: readonly ChatSegment[]; cut: boolean } {
  let used = 0;
  const out: ChatSegment[] = [];
  for (const s of segments) {
    const length = s.kind === 'math' ? s.tex.length : s.text.length;
    if (used + length <= max) {
      out.push(s);
      used += length;
      continue;
    }
    if (s.kind === 'text') {
      let end = max - used;
      const c = s.text.charCodeAt(end - 1);
      if (end > 0 && c >= 0xd800 && c <= 0xdbff) end--;
      if (end > 0) out.push({ kind: 'text', text: s.text.slice(0, end) });
    }
    return { segments: out, cut: true };
  }
  return { segments, cut: false };
}

/** Only these schemes are ever drawn as links (chatSegments makes no others; this checks again). */
export function safeHref(href: string): string | null {
  const lower = href.slice(0, 8).toLowerCase();
  return lower === 'https://' || lower.startsWith('mailto:') ? href : null;
}

// ---------------------------------------------------------------------------
// Arrivals

/**
 * Which new message is announced: the newest message by someone else that was
 * not there the last time (the first look sees everything as old). One's own
 * messages, edits and messages loaded from earlier pages are never announced.
 */
export class ArrivalWatcher {
  private seen: Set<string> | null = null;

  next(messages: readonly ChatMessage[], me: string | null): ChatMessage | null {
    if (this.seen === null) {
      this.seen = new Set(messages.map((m) => m.id));
      return null;
    }
    let arrival: ChatMessage | null = null;
    for (const m of messages) {
      if (this.seen.has(m.id)) continue;
      this.seen.add(m.id);
      if (m.author.id !== me) arrival = m;
    }
    return arrival;
  }
}

// ---------------------------------------------------------------------------
// The page title, the counter, the refusals, the keys

/** The window's title with the unread count first ("(3) "), or as it is when nothing is unread. */
export function titleWithUnread(title: string, unread: number): string {
  return unread > 0 ? `(${unread > 99 ? '99+' : unread}) ${title}` : title;
}

/** The highest unread count shown as a number; above it the badge and the button's name say "more than". */
export const BADGE_LIMIT = 99;

/** The count on the top bar's button: up to 99, then "99+". */
export function badgeText(unread: number): string {
  return unread > BADGE_LIMIT ? `${BADGE_LIMIT}+` : String(unread);
}

/** The counter under the text box: shown near the limit, and by how much a text is over it. */
export function counter(length: number): { show: boolean; over: number } {
  return { show: length >= COUNT_FROM, over: Math.max(0, length - MAX_CHAT_MESSAGE_LENGTH) };
}

export type Refusal = 'empty' | 'too-long' | 'too-fast' | 'unreadable' | 'no-author' | 'read-only' | 'not-own' | 'other';

/** Why a post, an edit or a removal did not happen, as the key of its words. */
export function refusalOf(error: unknown): Refusal {
  if (error instanceof ChatError) return error.reason;
  if (error instanceof ReadOnlyProjectError) return 'read-only';
  if (error instanceof NotOwnMessageError) return 'not-own';
  return 'other';
}

/**
 * Enter sends; Shift+Enter breaks the line; nothing is sent while an input
 * method is composing (the Enter that confirms a word).
 */
export function sendsOnEnter(e: { key: string; shiftKey: boolean; isComposing?: boolean; keyCode?: number }): boolean {
  return e.key === 'Enter' && !e.shiftKey && e.isComposing !== true && e.keyCode !== 229;
}

/** The first `max` characters (code points) of `text`, for an announcement. */
export function shortText(text: string, max = 200): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  if (flat.length <= max) return flat;
  const points = Array.from(flat);
  return points.length > max ? `${points.slice(0, max).join('')}…` : flat;
}
