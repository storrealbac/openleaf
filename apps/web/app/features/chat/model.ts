import { ChatError, NotOwnMessageError, ReadOnlyProjectError, SIGNED_OUT_AUTHOR, type ChatMessage, type ChatSegment } from '@core/application';
import { MAX_CHAT_MESSAGE_LENGTH } from '@core/domain';

export const CHAT_PAGE = 50;
export const GROUP_GAP_MS = 5 * 60_000;
export const CHAT_PREVIEW = 1_200;
export const COUNT_FROM = MAX_CHAT_MESSAGE_LENGTH - 1_000;
export const BOTTOM_SLACK_PX = 32;

export interface ChatGroup {
  key: string;
  authorId: string;
  authorName: string;
  at: number;
  messages: readonly ChatMessage[];
}

export interface ChatDay {
  key: string;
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

export function dayKey(at: number, timeZone?: string): string {
  return dayFormat(timeZone).format(at);
}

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

export function dayLabel(at: number, now: number, language: string, timeZone?: string): { kind: 'today' | 'yesterday' | 'date'; text: string } {
  const day = dayKey(at, timeZone);
  if (day === dayKey(now, timeZone)) return { kind: 'today', text: '' };
  if (day === dayKey(now - 24 * 3_600_000, timeZone)) return { kind: 'yesterday', text: '' };
  return { kind: 'date', text: new Intl.DateTimeFormat(language, { timeZone, dateStyle: 'full' }).format(at) };
}

export function timeLabel(at: number, language: string, timeZone?: string): string {
  return new Intl.DateTimeFormat(language, { timeZone, timeStyle: 'short' }).format(at);
}

export const isSignedOutName = (name: string): boolean => name === SIGNED_OUT_AUTHOR;

export function windowStart(messages: readonly ChatMessage[], firstId: string | null, page = CHAT_PAGE): number {
  if (firstId !== null) {
    const at = messages.findIndex((m) => m.id === firstId);
    if (at >= 0) return at;
  }
  return Math.max(0, messages.length - page);
}

export function earlierAnchor(messages: readonly ChatMessage[], start: number, page = CHAT_PAGE): string | null {
  const next = Math.max(0, start - page);
  return messages[next]?.id ?? null;
}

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

export function safeHref(href: string): string | null {
  const lower = href.slice(0, 8).toLowerCase();
  return lower === 'https://' || lower.startsWith('mailto:') ? href : null;
}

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

export function titleWithUnread(title: string, unread: number): string {
  return unread > 0 ? `(${unread > 99 ? '99+' : unread}) ${title}` : title;
}

export const BADGE_LIMIT = 99;

export function badgeText(unread: number): string {
  return unread > BADGE_LIMIT ? `${BADGE_LIMIT}+` : String(unread);
}

export function counter(length: number): { show: boolean; over: number } {
  return { show: length >= COUNT_FROM, over: Math.max(0, length - MAX_CHAT_MESSAGE_LENGTH) };
}

export type Refusal = 'empty' | 'too-long' | 'too-fast' | 'unreadable' | 'no-author' | 'read-only' | 'not-own' | 'other';

export function refusalOf(error: unknown): Refusal {
  if (error instanceof ChatError) return error.reason;
  if (error instanceof ReadOnlyProjectError) return 'read-only';
  if (error instanceof NotOwnMessageError) return 'not-own';
  return 'other';
}

export function sendsOnEnter(e: { key: string; shiftKey: boolean; isComposing?: boolean; keyCode?: number }): boolean {
  return e.key === 'Enter' && !e.shiftKey && e.isComposing !== true && e.keyCode !== 229;
}

export function shortText(text: string, max = 200): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  if (flat.length <= max) return flat;
  const points = Array.from(flat);
  return points.length > max ? `${points.slice(0, max).join('')}…` : flat;
}
