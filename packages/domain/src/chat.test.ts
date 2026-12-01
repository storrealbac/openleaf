import { describe, expect, it } from 'vitest';
import {
  MAX_CHAT_BYTES,
  MAX_CHAT_MESSAGES,
  chatMessageBytes,
  chatOrder,
  chatProblem,
  chatSegments,
  chatView,
  parseChatMessage,
  unread,
  withinRate,
  type ChatMessage,
  type ChatSegment,
} from './chat';

const msg = (id: string, at: number, text = `text ${id}`, author = 'ada@example.test', editedAt: number | null = null): ChatMessage => ({
  id,
  author: { id: author, name: author.split('@')[0] ?? author },
  at,
  text,
  editedAt,
});
const ids = (list: readonly ChatMessage[]) => list.map((m) => m.id);
const text = (t: string): ChatSegment => ({ kind: 'text', text: t });
const link = (t: string, href = t): ChatSegment => ({ kind: 'link', text: t, href });
const math = (tex: string, display = false): ChatSegment => ({ kind: 'math', tex, display });

describe('limits', () => {
  it('a message is 1 to 10,000 code units with something besides white space', () => {
    expect(chatProblem('')).toBe('empty');
    expect(chatProblem(' \n\t ')).toBe('empty');
    expect(chatProblem('x')).toBeNull();
    expect(chatProblem('x'.repeat(10_000))).toBeNull();
    expect(chatProblem('x'.repeat(10_001))).toBe('too-long');
    expect(chatProblem(' '.repeat(10_001))).toBe('too-long');
  });

  it('withinRate: fewer than 30 in the last minute and fewer than 300 in the last hour', () => {
    const now = 10_000_000;
    expect(withinRate([], now)).toBe(true);
    const minute = Array.from({ length: 29 }, (_, i) => now - i * 1000);
    expect(withinRate(minute, now)).toBe(true);
    expect(withinRate([...minute, now - 59_999], now)).toBe(false);
    // Exactly a minute ago no longer counts for the minute.
    expect(withinRate([...minute, now - 60_000], now)).toBe(true);
    const hour = Array.from({ length: 299 }, (_, i) => now - 60_000 - i * 10_000);
    expect(withinRate(hour, now)).toBe(true);
    expect(withinRate([...hour, now - 3_599_999], now)).toBe(false);
    expect(withinRate([...hour, now - 3_600_000], now)).toBe(true);
    // Later times do not count against an earlier message.
    expect(withinRate(Array.from({ length: 40 }, (_, i) => now + 1 + i), now)).toBe(true);
  });
});

describe('order and shape', () => {
  it('oldest first; equal times by id, never by arrival', () => {
    const list = [msg('b', 5), msg('a', 5), msg('c', 1)];
    expect(ids([...list].sort(chatOrder))).toEqual(['c', 'a', 'b']);
    expect(ids(chatView(list, []))).toEqual(['c', 'a', 'b']);
    expect(ids(chatView([...list].reverse(), []))).toEqual(['c', 'a', 'b']);
  });

  it('parseChatMessage takes exactly a well formed message and drops extra fields', () => {
    const m = msg('m1', 1);
    expect(parseChatMessage({ ...m, extra: '<script>' })).toEqual(m);
    expect(parseChatMessage({ ...m, editedAt: 4 })).toEqual({ ...m, editedAt: 4 });
    for (const bad of [
      null,
      'm1',
      { ...m, id: '' },
      { ...m, id: 'x'.repeat(201) },
      { ...m, at: -1 },
      { ...m, at: 1.5 },
      { ...m, text: 5 },
      { ...m, text: 'x'.repeat(10_001) },
      { ...m, editedAt: 'yesterday' },
      { ...m, author: { id: 'a' } },
      { ...m, author: { id: 'a', name: 'n'.repeat(201) } },
      { ...m, author: 'a' },
    ]) {
      expect(parseChatMessage(bad)).toBeNull();
    }
  });
});

describe('chatView: what every client shows', () => {
  it('a removed id is hidden, also when its message arrives after the removal', () => {
    expect(ids(chatView([msg('a', 1), msg('b', 2)], ['a']))).toEqual(['b']);
    expect(ids(chatView([msg('a', 1)], ['a', 'never-seen']))).toEqual([]);
  });

  it('an edit shows its latest version, whatever the order of the versions', () => {
    const original = msg('a', 1, 'first');
    const edit1 = { ...original, text: 'second', editedAt: 5 };
    const edit2 = { ...original, text: 'third', editedAt: 9 };
    for (const order of [[original, edit1, edit2], [edit2, original, edit1], [edit1, edit2, original]]) {
      expect(chatView(order, [])).toEqual([edit2]);
    }
  });

  it('versions of one id that disagree on author or time hide the id (a collision or a forgery)', () => {
    const a = msg('x', 1, 'by ada');
    const forged = { ...msg('x', 1, 'by bob', 'bob@example.test'), editedAt: 3 };
    expect(chatView([a, forged], [])).toEqual([]);
    expect(chatView([forged, a], [])).toEqual([]);
    expect(chatView([a, { ...a, at: 2, editedAt: 3 }, msg('y', 5)], []).map((m) => m.id)).toEqual(['y']);
  });

  it('a text that is empty or too long is not shown; an edit to one falls back to the last valid version', () => {
    const ok = msg('a', 1, 'fine');
    expect(chatView([msg('e', 1, '  ')], [])).toEqual([]);
    expect(chatView([msg('l', 1, 'x'.repeat(10_001))], [])).toEqual([]);
    expect(chatView([ok, { ...ok, text: '', editedAt: 4 }], [])).toEqual([ok]);
  });

  it('the rate goes by the messages’ own times: the 31st in a minute and the 301st in an hour are hidden, on every client alike', () => {
    const base = 50_000_000;
    const burst = Array.from({ length: 35 }, (_, i) => msg(`m${String(i).padStart(2, '0')}`, base + i * 100));
    const shown = chatView(burst, []);
    expect(shown).toHaveLength(30);
    expect(ids(shown)).toEqual(ids(burst.slice(0, 30)));
    expect(ids(chatView([...burst].reverse(), []))).toEqual(ids(shown));
    // Another author is not held back.
    expect(chatView([...burst, msg('bob', base + 500, 'hi', 'bob@example.test')], [])).toHaveLength(31);
    // A minute later the author may write again.
    expect(chatView([...burst, msg('later', base + 60_000)], [])).toHaveLength(31);
    const hour = Array.from({ length: 310 }, (_, i) => msg(`h${String(i).padStart(3, '0')}`, base + i * 10_000));
    expect(chatView(hour, [])).toHaveLength(300);
  });

  it('keeps the newest 5,000 messages, and the newest within 2 MB', () => {
    const many = Array.from({ length: MAX_CHAT_MESSAGES + 10 }, (_, i) => msg(`m${String(i).padStart(5, '0')}`, i * 200_000, 'x', `p${i % 50}@example.test`));
    const kept = chatView(many, []);
    expect(kept).toHaveLength(MAX_CHAT_MESSAGES);
    expect(kept[0]?.id).toBe('m00010');
    const big = Array.from({ length: 300 }, (_, i) => msg(`b${String(i).padStart(3, '0')}`, i * 200_000, 'y'.repeat(9_000), `p${i}@example.test`));
    const keptBig = chatView(big, []);
    const bytes = keptBig.reduce((n, m) => n + chatMessageBytes(m), 0);
    expect(bytes).toBeLessThanOrEqual(MAX_CHAT_BYTES);
    expect(bytes + chatMessageBytes(big[big.length - keptBig.length - 1] as ChatMessage)).toBeGreaterThan(MAX_CHAT_BYTES);
    expect(keptBig.at(-1)?.id).toBe('b299');
  });
});

describe('unread', () => {
  const list = [msg('a', 1, 'x', 'ada@example.test'), msg('b', 2, 'x', 'me@example.test'), msg('c', 3, 'x', 'bob@example.test'), msg('d', 3, 'x', 'bob@example.test')];
  it('counts what others wrote after the mark, never my own', () => {
    expect(unread(list, null, 'me@example.test')).toBe(3);
    expect(unread(list, { id: 'a', at: 1 }, 'me@example.test')).toBe(2);
    expect(unread(list, { id: 'c', at: 3 }, 'me@example.test')).toBe(1);
    expect(unread(list, { id: 'd', at: 3 }, 'me@example.test')).toBe(0);
    expect(unread(list, null, 'bob@example.test')).toBe(2);
    // A mark on a message that was removed since still divides by time and id.
    expect(unread(list, { id: 'bz', at: 2 }, 'me@example.test')).toBe(2);
  });
});

describe('chatSegments', () => {
  it('plain text is one text segment', () => {
    expect(chatSegments('hello there')).toEqual([text('hello there')]);
    expect(chatSegments('')).toEqual([]);
  });

  it('links: https and mailto only, ending before trailing punctuation', () => {
    expect(chatSegments('see https://example.org/a?b=1.')).toEqual([text('see '), link('https://example.org/a?b=1'), text('.')]);
    expect(chatSegments('(https://example.org/x_(y)), ok')).toEqual([text('('), link('https://example.org/x_(y)'), text('), ok')]);
    expect(chatSegments('mail mailto:ada@example.test!')).toEqual([text('mail '), link('mailto:ada@example.test'), text('!')]);
    expect(chatSegments('HTTPS://Example.org')).toEqual([link('HTTPS://Example.org', 'https://Example.org')]);
    for (const t of ['http://example.org', 'javascript:alert(1)', 'data:text/html,x', 'ftp://x', 'xhttps://example.org', 'https://', 'https://.', 'mailto:nobody', 'vbscript:x']) {
      expect(chatSegments(t).every((s) => s.kind === 'text')).toBe(true);
    }
  });

  it('a link never holds a space, a quote or an angle bracket', () => {
    const segs = chatSegments('https://example.org/"onmouseover=x <https://a.example/b> \'https://c.example/\' https://d.example/e f');
    const links = segs.filter((s): s is Extract<ChatSegment, { kind: 'link' }> => s.kind === 'link');
    expect(links.map((l) => l.href)).toEqual(['https://example.org/', 'https://a.example/b', 'https://c.example/', 'https://d.example/e']);
    for (const l of links) expect(l.href).not.toMatch(/[\s"'<>]/);
  });

  it('formulas: the four delimiters, both on one line', () => {
    expect(chatSegments('so $x^2$ and \\(y\\)')).toEqual([text('so '), math('x^2'), text(' and '), math('y')]);
    expect(chatSegments('$$\\int f$$ then \\[a=b\\]')).toEqual([math('\\int f', true), text(' then '), math('a=b', true)]);
    expect(chatSegments('$x\ny$')).toEqual([text('$x\ny$')]);
    expect(chatSegments('\\(a\nb\\)')).toEqual([text('\\(a\nb\\)')]);
    expect(chatSegments('$$a\nb$$')).toEqual([text('$$a\nb$$')]);
    expect(chatSegments('$$ $$')).toEqual([text('$$ $$')]);
  });

  it('a dollar amount is text', () => {
    expect(chatSegments('$5 and $6')).toEqual([text('$5 and $6')]);
    expect(chatSegments('it costs $5, or $ 6 $')).toEqual([text('it costs $5, or $ 6 $')]);
    expect(chatSegments('price \\$x\\$ here')).toEqual([text('price $x$ here')]);
    expect(chatSegments('$a$5')).toEqual([text('$a$5')]);
  });

  it('Review Focus 5: a hostile message gives no element, script or link', () => {
    const hostile = '<img src=x onerror=alert(1)> javascript:alert(document.cookie) ' + 'w'.repeat(9_000) + ' $\\href{javascript:alert(1)}{x}$';
    const segs = chatSegments(hostile);
    expect(segs.some((s) => s.kind === 'link')).toBe(false);
    expect(segs).toEqual([text(`<img src=x onerror=alert(1)> javascript:alert(document.cookie) ${'w'.repeat(9_000)} `), math('\\href{javascript:alert(1)}{x}')]);
    // Nothing is lost or added: the text of the segments rebuilds the message.
    const rebuilt = segs.map((s) => (s.kind === 'math' ? `$${s.tex}$` : s.text)).join('');
    expect(rebuilt).toBe(hostile);
  });

  it('Review Focus 5: of a hostile message that also holds an https link, only that link is a link', () => {
    const hostile = '<img src=x onerror=alert(1)> javascript:alert(1) [x](javascript:alert(1)) data:text/html,x $\\href{javascript:alert(1)}{x}$ https://ok.example/';
    const segs = chatSegments(hostile);
    expect(segs.filter((s) => s.kind === 'link').map((s) => s.href)).toEqual(['https://ok.example/']);
    expect(segs.filter((s) => s.kind === 'math').map((s) => s.tex)).toEqual(['\\href{javascript:alert(1)}{x}']);
    // Everything is kept, character for character.
    const rebuilt = segs.map((s) => (s.kind === 'math' ? `$${s.tex}$` : s.text)).join('');
    expect(rebuilt).toBe(hostile);
  });

  it('runs in linear time on a megabyte of hostile text', () => {
    const patterns = ['$a ', '\\(', '$$x', 'https://a', '\\[', 'mailto:', '$', 'https://a.b/(((((('];
    for (const p of patterns) {
      const oneLine = p.repeat(Math.ceil(1_000_000 / p.length));
      const lines = `${p}\n`.repeat(Math.ceil(1_000_000 / (p.length + 1)));
      for (const t of [oneLine, lines]) {
        const start = performance.now();
        chatSegments(t);
        expect(performance.now() - start).toBeLessThan(1_500);
      }
    }
  });

  it('never throws, and the segments rebuild any text', () => {
    let seed = 7;
    const rand = () => {
      seed ^= seed << 13;
      seed ^= seed >>> 17;
      seed ^= seed << 5;
      return (seed >>> 0) / 0x1_0000_0000;
    };
    const alphabet = ['$', '\\', '(', ')', '[', ']', 'h', 'https://x.y', 'mailto:a@b', ' ', '\n', 'a', '5', '.', '"', '<', '\uD83D', '\uDE00'];
    for (let n = 0; n < 2_000; n++) {
      let t = '';
      const len = Math.floor(rand() * 30);
      for (let i = 0; i < len; i++) t += alphabet[Math.floor(rand() * alphabet.length)] ?? '';
      const segs = chatSegments(t);
      for (const s of segs) if (s.kind === 'link') expect(s.href).toMatch(/^(https:\/\/|mailto:)[^\s"'<>]+$/);
      const rebuilt = segs.map((s) => (s.kind === 'text' ? s.text : s.kind === 'link' ? s.text : null));
      if (!segs.some((s) => s.kind === 'math') && !t.includes('\\$')) expect(rebuilt.join('')).toBe(t);
    }
  });
});
