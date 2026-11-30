// The chat pane's model (app/features/chat/model.ts and hooks.ts chatConnection)
// and the story fake: days and groups, which messages are drawn, cutting a long
// message without breaking a link or a formula, which arrival is announced, the
// title and the counter, refusals in words, Enter while composing. The screen
// itself is tested as stories and end to end (tests/e2e/140 to 145).
import { ChatError, NotOwnMessageError, ReadOnlyProjectError, SIGNED_OUT_AUTHOR, type ChatMessage } from '@core/application';
import { MAX_CHAT_MESSAGE_LENGTH, chatSegments } from '@core/domain';
import { describe, expect, it } from 'vitest';
import { StoryChat } from '../app/features/chat/fakes';
import { chatConnection } from '../app/features/chat/hooks';
import {
  ArrivalWatcher,
  CHAT_PAGE,
  COUNT_FROM,
  GROUP_GAP_MS,
  badgeText,
  counter,
  cutSegments,
  dayKey,
  dayLabel,
  earlierAnchor,
  groupMessages,
  isSignedOutName,
  refusalOf,
  safeHref,
  sendsOnEnter,
  shortText,
  titleWithUnread,
  windowStart,
} from '../app/features/chat/model';

const NOW = Date.UTC(2026, 10, 29, 12, 0, 0);
const MIN = 60_000;
const DAY = 24 * 60 * MIN;
const ADA = { id: 'ada@example.test', name: 'Ada' };
const BOB = { id: 'bob@example.test', name: 'Bob' };

let n = 0;
function msg(author: { id: string; name: string }, at: number, text = 'hello'): ChatMessage {
  return { id: `m${String(++n).padStart(6, '0')}`, author, at, text, editedAt: null };
}

describe('groupMessages', () => {
  it('splits by day in the time zone, then by author and by a gap of five minutes', () => {
    const list = [
      msg(ADA, NOW - DAY), // yesterday
      msg(ADA, NOW - 30 * MIN),
      msg(ADA, NOW - 29 * MIN), // same group
      msg(ADA, NOW - 29 * MIN + GROUP_GAP_MS), // five minutes later: a new group
      msg(BOB, NOW - 10 * MIN),
      msg(ADA, NOW - 9 * MIN), // another author between: a new group
    ];
    const days = groupMessages(list, 'UTC');
    expect(days.map((d) => d.key)).toEqual(['2026-11-28', '2026-11-29']);
    expect(days[0]?.groups.map((g) => g.messages.length)).toEqual([1]);
    expect(days[1]?.groups.map((g) => [g.authorId, g.messages.length])).toEqual([
      [ADA.id, 2],
      [ADA.id, 1],
      [BOB.id, 1],
      [ADA.id, 1],
    ]);
    // A group keeps its first message's id as its key.
    expect(days[1]?.groups[0]?.key).toBe(list[1]?.id);
  });

  it('a message just after midnight starts a new day even from the same author a minute later', () => {
    const midnight = Date.UTC(2026, 10, 29, 0, 0, 0);
    const days = groupMessages([msg(ADA, midnight - MIN), msg(ADA, midnight)], 'UTC');
    expect(days).toHaveLength(2);
    // In another time zone the same two messages are one day.
    expect(groupMessages([msg(ADA, midnight - MIN), msg(ADA, midnight)], 'America/Santiago')).toHaveLength(1);
  });

  it('names today and yesterday, and dates other days', () => {
    expect(dayLabel(NOW - 60 * MIN, NOW, 'en', 'UTC').kind).toBe('today');
    expect(dayLabel(NOW - DAY, NOW, 'en', 'UTC').kind).toBe('yesterday');
    const older = dayLabel(NOW - 3 * DAY, NOW, 'en', 'UTC');
    expect(older.kind).toBe('date');
    expect(older.text).toContain('2026');
    expect(dayKey(NOW, 'UTC')).toBe('2026-11-29');
  });

  it('knows the signed-out author', () => {
    expect(isSignedOutName(SIGNED_OUT_AUTHOR)).toBe(true);
    expect(isSignedOutName('Ada')).toBe(false);
  });
});

describe('which messages are drawn', () => {
  const list = Array.from({ length: 5_000 }, (_, i) => msg(i % 2 ? ADA : BOB, NOW - (5_000 - i) * MIN));

  it('the last page at first', () => {
    expect(windowStart(list, null)).toBe(5_000 - CHAT_PAGE);
    expect(windowStart(list.slice(0, 10), null)).toBe(0);
  });

  it('one page earlier per step, kept by its anchor while messages arrive', () => {
    const first = windowStart(list, null);
    const anchor = earlierAnchor(list, first);
    expect(windowStart(list, anchor)).toBe(first - CHAT_PAGE);
    const more = [...list, msg(BOB, NOW)];
    expect(windowStart(more, anchor)).toBe(first - CHAT_PAGE);
    // Down to the first message, and no further.
    expect(earlierAnchor(list, 10)).toBe(list[0]?.id);
  });

  it('an anchor that was removed falls back to the last page', () => {
    expect(windowStart(list, 'gone')).toBe(5_000 - CHAT_PAGE);
  });
});

describe('cutSegments', () => {
  it('keeps short messages whole', () => {
    const segments = chatSegments('See https://example.org and $x$.');
    expect(cutSegments(segments, 100)).toEqual({ segments, cut: false });
  });

  it('cuts text, and leaves out a link or a formula that would cross the limit', () => {
    const text = `${'a'.repeat(10)} https://example.org/${'b'.repeat(50)} tail`;
    const cut = cutSegments(chatSegments(text), 20);
    expect(cut.cut).toBe(true);
    expect(cut.segments).toEqual([{ kind: 'text', text: `${'a'.repeat(10)} ` }]);
    const math = cutSegments(chatSegments(`${'a'.repeat(5)} $${'x'.repeat(30)}$`), 10);
    expect(math.segments).toEqual([{ kind: 'text', text: 'aaaaa ' }]);
  });

  it('never cuts inside a surrogate pair', () => {
    const cut = cutSegments([{ kind: 'text', text: 'ab😀cd' }], 3);
    expect(cut.segments).toEqual([{ kind: 'text', text: 'ab' }]);
  });
});

describe('Review Focus 5: what can become a link', () => {
  it('only https: and mailto: are links; the hostile message is text', () => {
    const hostile = '<img src=x onerror=alert(1)> javascript:alert(1) [x](javascript:alert(1)) data:text/html,x $\\href{javascript:alert(1)}{x}$ https://ok.example/';
    const segments = chatSegments(hostile);
    const links = segments.filter((s) => s.kind === 'link');
    expect(links.map((s) => s.href)).toEqual(['https://ok.example/']);
    const math = segments.filter((s) => s.kind === 'math');
    expect(math.map((s) => s.tex)).toEqual(['\\href{javascript:alert(1)}{x}']);
    // Everything is kept, character for character.
    const back = segments.map((s) => (s.kind === 'math' ? `$${s.tex}$` : s.text)).join('');
    expect(back).toBe(hostile);
  });

  it('safeHref lets through https: and mailto: only', () => {
    expect(safeHref('https://example.org')).toBe('https://example.org');
    expect(safeHref('HTTPS://example.org')).toBe('HTTPS://example.org');
    expect(safeHref('mailto:a@b.test')).toBe('mailto:a@b.test');
    for (const bad of ['javascript:alert(1)', 'http://example.org', 'data:text/html,x', ' https://x', 'vbscript:x']) expect(safeHref(bad)).toBeNull();
  });
});

describe('ArrivalWatcher', () => {
  it('announces nothing on the first look, then the newest message by someone else, once', () => {
    const w = new ArrivalWatcher();
    const a = msg(BOB, NOW - 3 * MIN);
    expect(w.next([a], ADA.id)).toBeNull();
    const b = msg(BOB, NOW - 2 * MIN, 'one');
    const c = msg(BOB, NOW - MIN, 'two');
    expect(w.next([a, b, c], ADA.id)).toBe(c);
    expect(w.next([a, b, c], ADA.id)).toBeNull();
  });

  it('never announces my own message, nor an edit', () => {
    const w = new ArrivalWatcher();
    const a = msg(BOB, NOW - 3 * MIN);
    w.next([a], ADA.id);
    expect(w.next([a, msg(ADA, NOW)], ADA.id)).toBeNull();
    expect(w.next([{ ...a, text: 'edited', editedAt: NOW }], ADA.id)).toBeNull();
  });
});

describe('title, badge, counter, refusals, keys', () => {
  it('puts the unread count first in the title, and nothing when all is read', () => {
    expect(titleWithUnread('Thesis · App', 3)).toBe('(3) Thesis · App');
    expect(titleWithUnread('Thesis · App', 0)).toBe('Thesis · App');
    expect(titleWithUnread('Thesis · App', 120)).toBe('(99+) Thesis · App');
    expect(badgeText(7)).toBe('7');
    expect(badgeText(100)).toBe('99+');
  });

  it('shows the count near the limit, and by how much a text is over it', () => {
    expect(counter(COUNT_FROM - 1)).toEqual({ show: false, over: 0 });
    expect(counter(COUNT_FROM)).toEqual({ show: true, over: 0 });
    expect(counter(MAX_CHAT_MESSAGE_LENGTH + 5)).toEqual({ show: true, over: 5 });
  });

  it('says why something was refused', () => {
    expect(refusalOf(new ChatError('too-fast', 'x'))).toBe('too-fast');
    expect(refusalOf(new ChatError('unreadable', 'x'))).toBe('unreadable');
    expect(refusalOf(new ReadOnlyProjectError('x'))).toBe('read-only');
    expect(refusalOf(new NotOwnMessageError('x'))).toBe('not-own');
    expect(refusalOf(new Error('x'))).toBe('other');
  });

  it('sends on Enter, not on Shift+Enter, not while an input method composes', () => {
    expect(sendsOnEnter({ key: 'Enter', shiftKey: false })).toBe(true);
    expect(sendsOnEnter({ key: 'Enter', shiftKey: true })).toBe(false);
    expect(sendsOnEnter({ key: 'Enter', shiftKey: false, isComposing: true })).toBe(false);
    expect(sendsOnEnter({ key: 'Enter', shiftKey: false, keyCode: 229 })).toBe(false);
    expect(sendsOnEnter({ key: 'a', shiftKey: false })).toBe(false);
  });

  it('shortens an announcement to one line', () => {
    expect(shortText('a\n\n b')).toBe('a b');
    expect(shortText('x'.repeat(300), 10)).toBe(`${'x'.repeat(10)}…`);
  });
});

describe('chatConnection', () => {
  it('alone when not shared, live in the room, waiting otherwise', () => {
    expect(chatConnection({ status: 'off' }, true)).toBe('alone');
    expect(chatConnection({ status: 'off' }, false)).toBe('alone');
    expect(chatConnection({ status: 'live', relaysOpen: 1, relayCount: 2, peers: [], saver: 'me' }, true)).toBe('live');
    expect(chatConnection({ status: 'live', relaysOpen: 1, relayCount: 2, peers: [], saver: 'me' }, false)).toBe('waiting');
    expect(chatConnection({ status: 'connecting' }, true)).toBe('waiting');
    expect(chatConnection({ status: 'unreachable', reason: 'no-relay' }, true)).toBe('waiting');
    expect(chatConnection({ status: 'access-lost' }, true)).toBe('waiting');
  });
});

describe('StoryChat (the stories’ ProjectChat)', () => {
  it('follows the session’s rules: viewers read, only the author edits, the limits hold', () => {
    const viewer = new StoryChat({ me: ADA, role: 'viewer', now: () => NOW });
    expect(viewer.canPost()).toBe(false);
    expect(() => viewer.post('hi')).toThrow(ReadOnlyProjectError);

    const bobs = msg(BOB, NOW - MIN);
    const chat = new StoryChat({ me: ADA, messages: [bobs], now: () => NOW, readUpTo: null });
    expect(chat.unread()).toBe(1);
    const before = chat.messages();
    expect(chat.messages()).toBe(before);
    chat.post('mine');
    expect(chat.messages()).not.toBe(before);
    expect(chat.unread()).toBe(1);
    chat.markRead();
    expect(chat.unread()).toBe(0);
    expect(() => chat.edit(bobs.id, 'x')).toThrow(NotOwnMessageError);
    expect(() => chat.post('   ')).toThrow(ChatError);
    expect(() => chat.post('x'.repeat(MAX_CHAT_MESSAGE_LENGTH + 1))).toThrow(ChatError);
    chat.remove(bobs.id);
    expect(chat.messages().map((m) => m.text)).toEqual(['mine']);

    const unreadable = new StoryChat({ me: ADA, unreadable: true, now: () => NOW });
    expect(unreadable.canPost()).toBe(false);
    expect(() => unreadable.post('hi')).toThrow(ChatError);
  });
});
