// The ChatDocument contract (M4i): what MemoryChatDocument and the Yjs chat in
// libs/collab-yjs must both do. The rules of what is shown are the domain's
// chatView; these cases check that an adapter applies them to everything it
// holds, converges in any order, and compacts what it writes.
import { describe, expect, it } from 'vitest';
import { MAX_CHAT_MESSAGES, type ChatMessage } from '@core/domain';
import type { ChatDocument, ChatDocumentFactory } from '../../ports/chat-document';
import { registrar, utf8, type ContractOptions } from '../../shared/testing/contracts/helpers';

const T0 = 1_800_000_000_000;
const ADA = { id: 'ada@example.test', name: 'Ada' };
const BOB = { id: 'bob@example.test', name: 'Bob' };
const msg = (id: string, at: number, text = `text of ${id}`, author = ADA): ChatMessage => ({ id, author: { ...author }, at, text, editedAt: null });
const ids = (doc: ChatDocument) => doc.messages().map((m) => m.id);

const C = {
  post: 'post: a posted message is listed, oldest first, equal times by id; messages() is the same array until something changes',
  postTwice: 'post: an id the chat holds is not posted again',
  edit: 'edit: a new text and editedAt, author and time kept; an unknown id changes nothing',
  remove: 'remove: the message is gone, also when its post arrives later',
  events: "onChange: 'local' for post, edit and remove, 'remote' for applyUpdate and merge, nothing when nothing was added",
  updates: 'onUpdate: every local change, and the updates rebuild the chat on another copy; silent for applyUpdate and merge',
  anyOrder: 'updates: two copies exchanging their updates in every order end equal',
  vector: 'state vector: what a copy lacks is in encodeUpdateSince, and a copy that holds everything gets nothing new',
  badBytes: 'applyUpdate and encodeUpdateSince throw on bytes that are not theirs; authorsOf gives null',
  authors: 'authorsOf: the authors of the posts and edits an update carries, nothing for a removal, without applying it',
  encode: 'encode: compacted, with no trace of a removed message, at most 5,000 messages, the oldest dropped; decode reads it back',
  decode: 'decode: bytes it cannot read give an empty chat and never throw; canRead tells them apart',
  merge: 'merge: another saved chat is added, a removal on either side wins, merging twice changes nothing',
  limits: 'limits: a received message too long, empty, beyond its author’s rate or colliding with another version of its id is hidden on every copy alike',
  hostile: 'text: a message is stored and returned exactly as written',
  destroy: 'destroy: no listener is called afterwards',
} as const;

/** The names of the cases, for `expectedFailures`. */
export const CHAT_DOCUMENT_CASES: readonly string[] = Object.values(C);

/** Every update a copy sends, from now on. */
function collect(doc: ChatDocument): Uint8Array[] {
  const out: Uint8Array[] = [];
  doc.onUpdate((u) => out.push(u.slice()));
  return out;
}

function permutations<T>(items: readonly T[]): T[][] {
  if (items.length <= 1) return [[...items]];
  const out: T[][] = [];
  items.forEach((item, i) => {
    for (const rest of permutations([...items.slice(0, i), ...items.slice(i + 1)])) out.push([item, ...rest]);
  });
  return out;
}

/**
 * Registers the ChatDocumentFactory contract. `factory` is called at least
 * once per test; chats encoded by one factory must decode in another.
 */
export function chatDocumentContract(factory: () => ChatDocumentFactory | Promise<ChatDocumentFactory>, options?: ContractOptions): void {
  describe('ChatDocument contract', () => {
    const test = registrar(it, options, CHAT_DOCUMENT_CASES);

    test(C.post, async () => {
      const doc = (await factory()).create();
      expect(doc.messages()).toEqual([]);
      doc.post(msg('b', T0 + 5));
      doc.post(msg('c', T0));
      doc.post(msg('a', T0 + 5));
      expect(ids(doc)).toEqual(['c', 'a', 'b']);
      const first = doc.messages();
      expect(doc.messages()).toBe(first);
      expect(first[0]).toEqual(msg('c', T0));
      doc.post(msg('d', T0 + 9));
      expect(doc.messages()).not.toBe(first);
      doc.destroy();
    });

    test(C.postTwice, async () => {
      const doc = (await factory()).create();
      doc.post(msg('a', T0, 'first'));
      doc.post(msg('a', T0 + 1, 'second'));
      expect(doc.messages()).toEqual([msg('a', T0, 'first')]);
      doc.remove('a');
      doc.post(msg('a', T0, 'again'));
      expect(doc.messages()).toEqual([]);
      doc.destroy();
    });

    test(C.edit, async () => {
      const doc = (await factory()).create();
      doc.post(msg('a', T0, 'first'));
      doc.edit('a', 'second', T0 + 100);
      expect(doc.messages()).toEqual([{ ...msg('a', T0, 'second'), editedAt: T0 + 100 }]);
      const before = doc.messages();
      doc.edit('nope', 'x', T0 + 200);
      expect(doc.messages()).toBe(before);
      doc.destroy();
    });

    test(C.remove, async () => {
      const f = await factory();
      const a = f.create();
      const b = f.create();
      const updates = collect(a);
      a.post(msg('m', T0));
      a.post(msg('n', T0 + 1));
      b.remove('m');
      for (const u of updates) b.applyUpdate(u);
      a.remove('m');
      expect(ids(a)).toEqual(['n']);
      expect(ids(b)).toEqual(['n']);
      a.destroy();
      b.destroy();
    });

    test(C.events, async () => {
      const f = await factory();
      const a = f.create();
      const b = f.create();
      const updates = collect(a);
      const events: string[] = [];
      a.onChange((o) => events.push(`a:${o}`));
      b.onChange((o) => events.push(`b:${o}`));
      a.post(msg('m', T0));
      a.edit('m', 'edited', T0 + 1);
      a.remove('m');
      expect(events).toEqual(['a:local', 'a:local', 'a:local']);
      events.length = 0;
      for (const u of updates) b.applyUpdate(u);
      expect(events.length).toBeGreaterThan(0);
      expect(new Set(events)).toEqual(new Set(['b:remote']));
      events.length = 0;
      for (const u of updates) b.applyUpdate(u);
      const saved = f.create();
      saved.post(msg('s', T0 + 5));
      b.merge(saved.encode());
      expect(events).toEqual(['b:remote']);
      events.length = 0;
      b.merge(saved.encode());
      a.edit('gone', 'x', T0);
      expect(events).toEqual([]);
      for (const d of [a, b, saved]) d.destroy();
    });

    test(C.updates, async () => {
      const f = await factory();
      const a = f.create();
      const b = f.create();
      const fromA = collect(a);
      const fromB = collect(b);
      a.post(msg('m', T0));
      a.post(msg('n', T0 + 1, 'n', BOB));
      a.edit('m', 'edited', T0 + 2);
      a.remove('n');
      expect(fromA.length).toBe(4);
      for (const u of fromA) b.applyUpdate(u);
      expect(b.messages()).toEqual(a.messages());
      const saved = f.create();
      saved.post(msg('s', T0 + 3));
      b.merge(saved.encode());
      expect(fromB).toEqual([]);
      for (const d of [a, b, saved]) d.destroy();
    });

    test(C.anyOrder, async () => {
      const f = await factory();
      const a = f.create();
      const b = f.create();
      const fromA = collect(a);
      const fromB = collect(b);
      a.post(msg('a1', T0));
      b.post(msg('b1', T0, 'b1', BOB));
      a.post(msg('a2', T0 + 10));
      b.remove('a2');
      b.post(msg('b2', T0 + 10, 'b2', BOB));
      a.edit('a1', 'a1 edited', T0 + 20);
      const all = [...fromA, ...fromB];
      let expected: readonly ChatMessage[] | null = null;
      for (const order of permutations(all)) {
        const copy = f.create();
        for (const u of order) copy.applyUpdate(u);
        for (const u of order) copy.applyUpdate(u);
        expected ??= copy.messages();
        expect(copy.messages()).toEqual(expected);
        copy.destroy();
      }
      for (const u of fromB) a.applyUpdate(u);
      for (const u of fromA) b.applyUpdate(u);
      expect(a.messages()).toEqual(b.messages());
      expect(a.messages()).toEqual(expected);
      expect(ids(a)).toEqual(['a1', 'b1', 'b2']);
      a.destroy();
      b.destroy();
    });

    test(C.vector, async () => {
      const f = await factory();
      const a = f.create();
      const b = f.create();
      a.post(msg('a1', T0));
      b.post(msg('b1', T0 + 1, 'b1', BOB));
      b.applyUpdate(a.encodeUpdateSince(b.encodeStateVector()));
      a.applyUpdate(b.encodeUpdateSince(a.encodeStateVector()));
      expect(a.messages()).toEqual(b.messages());
      expect(ids(a)).toEqual(['a1', 'b1']);
      const before = b.messages();
      const events: string[] = [];
      b.onChange((o) => events.push(o));
      b.applyUpdate(a.encodeUpdateSince(b.encodeStateVector()));
      expect(b.messages()).toBe(before);
      expect(events).toEqual([]);
      a.destroy();
      b.destroy();
    });

    test(C.badBytes, async () => {
      const doc = (await factory()).create();
      for (const bad of [new Uint8Array(), utf8('not an update'), Uint8Array.of(0xff, 0xfe, 0x00, 0x13, 0x37)]) {
        expect(() => doc.applyUpdate(bad)).toThrow();
        expect(doc.authorsOf(bad)).toBeNull();
      }
      expect(() => doc.encodeUpdateSince(utf8('not a vector'))).toThrow();
      expect(doc.messages()).toEqual([]);
      doc.destroy();
    });

    test(C.authors, async () => {
      const f = await factory();
      const a = f.create();
      const b = f.create();
      const updates = collect(a);
      a.post(msg('m', T0));
      a.post(msg('n', T0 + 1, 'n', BOB));
      a.edit('n', 'edited', T0 + 2);
      a.remove('m');
      expect(updates.map((u) => b.authorsOf(u))).toEqual([[ADA.id], [BOB.id], [BOB.id], []]);
      expect(b.messages()).toEqual([]);
      a.destroy();
      b.destroy();
    });

    test(C.encode, async () => {
      const f = await factory();
      const doc = f.create();
      doc.post(msg('secret', T0, 'the removed text XYZZY', { id: 'carol@example.test', name: 'Carol Q' }));
      doc.post(msg('kept', T0 + 1));
      doc.edit('kept', 'kept, edited', T0 + 2);
      doc.remove('secret');
      const bytes = doc.encode();
      const raw = new TextDecoder('latin1').decode(bytes);
      for (const trace of ['XYZZY', 'carol@example.test', 'Carol Q', 'text of kept']) expect(raw).not.toContain(trace);
      const back = f.decode(bytes);
      expect(back.messages()).toEqual(doc.messages());
      // The removal survives the file: a late copy of the message stays hidden.
      back.post(msg('secret', T0, 'the removed text XYZZY'));
      expect(ids(back)).toEqual(['kept']);

      const many = f.create();
      for (let i = 0; i < MAX_CHAT_MESSAGES + 5; i++) many.post(msg(`m${String(i).padStart(5, '0')}`, T0 + i * 200_000, 'x', i % 2 === 0 ? ADA : BOB));
      const decoded = f.decode(many.encode());
      expect(decoded.messages()).toHaveLength(MAX_CHAT_MESSAGES);
      expect(decoded.messages()[0]?.id).toBe('m00005');
      for (const d of [doc, back, many, decoded]) d.destroy();
    });

    test(C.decode, async () => {
      const f = await factory();
      const empty = f.create();
      expect(f.canRead(empty.encode())).toBe(true);
      for (const bad of [new Uint8Array(), utf8('{"format":99}'), utf8('rubbish'), Uint8Array.of(0, 1, 2, 3, 250, 251)]) {
        expect(f.canRead(bad)).toBe(false);
        const doc = f.decode(bad);
        expect(doc.messages()).toEqual([]);
        doc.post(msg('a', T0));
        expect(ids(doc)).toEqual(['a']);
        doc.destroy();
      }
      empty.destroy();
    });

    test(C.merge, async () => {
      const f = await factory();
      const mine = f.create();
      const theirs = f.create();
      mine.post(msg('both', T0));
      theirs.applyUpdate(mine.encodeUpdateSince(theirs.encodeStateVector()));
      mine.post(msg('mine', T0 + 1));
      theirs.post(msg('theirs', T0 + 2, 'theirs', BOB));
      theirs.remove('both');
      mine.edit('both', 'edited here', T0 + 3);
      mine.merge(theirs.encode());
      expect(ids(mine)).toEqual(['mine', 'theirs']);
      const after = mine.messages();
      mine.merge(theirs.encode());
      expect(mine.messages()).toBe(after);
      // A fresh copy decoded from the same file merges with nothing new.
      const again = f.decode(mine.encode());
      again.merge(mine.encode());
      expect(again.messages()).toEqual(mine.messages());
      // Bytes it cannot read change nothing.
      mine.merge(utf8('rubbish'));
      expect(mine.messages()).toBe(after);
      for (const d of [mine, theirs, again]) d.destroy();
    });

    test(C.limits, async () => {
      const f = await factory();
      const a = f.create();
      const b = f.create();
      const updates = collect(a);
      // What a misbehaving client could put in: the document stores it, every copy hides it the same way.
      a.post(msg('long', T0, 'x'.repeat(10_001)));
      a.post(msg('empty', T0 + 1, '   '));
      for (let i = 0; i < 32; i++) a.post(msg(`r${String(i).padStart(2, '0')}`, T0 + 1_000 + i, 'fast', BOB));
      a.post({ ...msg('clash', T0 + 5), author: { ...BOB } });
      const c = f.create();
      c.post(msg('clash', T0 + 5, 'mine'));
      for (const u of updates) b.applyUpdate(u);
      for (const u of [...updates].reverse()) c.applyUpdate(u);
      b.applyUpdate(c.encodeUpdateSince(b.encodeStateVector()));
      a.applyUpdate(c.encodeUpdateSince(a.encodeStateVector()));
      for (const doc of [a, b, c]) {
        expect(ids(doc)).toEqual(Array.from({ length: 30 }, (_, i) => `r${String(i).padStart(2, '0')}`));
      }
      expect(f.decode(a.encode()).messages()).toEqual(a.messages());
      for (const d of [a, b, c]) d.destroy();
    });

    test(C.hostile, async () => {
      const f = await factory();
      const doc = f.create();
      const text = '<img src=x onerror=alert(1)> "quotes" ‮evil‬ 🎉 \\(x\\) $\\href{javascript:x}{y}$\n\ttab';
      doc.post(msg('h', T0, text, { id: 'eve@example.test', name: '<b>Eve</b>' }));
      const back = f.decode(doc.encode());
      expect(back.messages()).toEqual([msg('h', T0, text, { id: 'eve@example.test', name: '<b>Eve</b>' })]);
      doc.destroy();
      back.destroy();
    });

    test(C.destroy, async () => {
      const f = await factory();
      const doc = f.create();
      const other = f.create();
      const updates = collect(other);
      other.post(msg('m', T0));
      let calls = 0;
      doc.onChange(() => calls++);
      doc.onUpdate(() => calls++);
      doc.destroy();
      try {
        doc.applyUpdate(updates[0] ?? new Uint8Array());
      } catch {
        // An adapter may refuse work after destroy.
      }
      try {
        doc.post(msg('n', T0));
      } catch {
        // Likewise.
      }
      expect(calls).toBe(0);
      other.destroy();
    });
  });
}
