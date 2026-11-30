// The Yjs chat beyond the shared contract (test/contract.test.ts): what the
// room relies on (authorsOf, origins), the saved format, and that the live
// document drops the text of what was edited or removed.
import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { MemoryChatDocumentFactory } from '@core/application/fakes';
import type { ChatMessage } from '@core/domain';
import { CHAT_FILE_FORMAT, CHAT_FILE_MARKER, UNREADABLE_AUTHOR, YjsChatDocument, YjsChatDocuments } from '../src/chat';
import { createYjsChats } from '../src/index';

const T0 = 1_800_000_000_000;
const ADA = { id: 'ada@example.test', name: 'Ada' };
const BOB = { id: 'bob@example.test', name: 'Bob' };
const CAROL = { id: 'carol@example.test', name: 'Carol' };
const msg = (id: string, at: number, text = `text of ${id}`, author = ADA): ChatMessage => ({ id, author: { ...author }, at, text, editedAt: null });
const ids = (doc: YjsChatDocument) => doc.messages().map((m) => m.id);
const latin1 = (bytes: Uint8Array) => new TextDecoder('latin1').decode(bytes);

function collect(doc: YjsChatDocument): Uint8Array[] {
  const out: Uint8Array[] = [];
  doc.onUpdate((u) => out.push(u.slice()));
  return out;
}

/** The update of one transaction on a bare Y.Doc: what a misbehaving client could send. */
function rawUpdate(write: (doc: Y.Doc) => void): Uint8Array {
  const doc = new Y.Doc();
  const got: { update: Uint8Array | null } = { update: null };
  doc.on('update', (u: Uint8Array) => {
    got.update = u;
  });
  doc.transact(() => write(doc));
  doc.destroy();
  if (!got.update) throw new Error('the write changed nothing');
  return got.update;
}

/** A saved chat file around the state of a bare Y.Doc. */
function fileOf(write: (doc: Y.Doc) => void, format = CHAT_FILE_FORMAT): Uint8Array {
  const doc = new Y.Doc();
  write(doc);
  const update = Y.encodeStateAsUpdate(doc);
  doc.destroy();
  const out = new Uint8Array(CHAT_FILE_MARKER.length + 1 + update.length);
  out.set(CHAT_FILE_MARKER, 0);
  out[CHAT_FILE_MARKER.length] = format;
  out.set(update, CHAT_FILE_MARKER.length + 1);
  return out;
}

describe('YjsChatDocument', () => {
  it('is what createYjsChats makes, in a Y.Doc of its own', () => {
    const f = createYjsChats();
    const a = f.create();
    const b = f.create();
    expect(a).toBeInstanceOf(YjsChatDocument);
    expect(b).toBeInstanceOf(YjsChatDocument);
    if (a instanceof YjsChatDocument && b instanceof YjsChatDocument) expect(a.ydoc).not.toBe(b.ydoc);
    a.destroy();
    b.destroy();
  });

  describe('authorsOf', () => {
    it('names both authors of an update that mixes two, without applying it', () => {
      const f = new YjsChatDocuments();
      const a = f.create();
      const b = f.create();
      const updates = collect(a);
      a.post(msg('m', T0));
      a.post(msg('n', T0 + 1, 'n', BOB));
      expect(updates).toHaveLength(2);
      const mixed = Y.mergeUpdates(updates);
      expect([...(b.authorsOf(mixed) ?? [])].sort()).toEqual([ADA.id, BOB.id]);
      // An answer from a copy that holds both: the same two.
      expect([...(b.authorsOf(a.encodeUpdateSince(b.encodeStateVector())) ?? [])].sort()).toEqual([ADA.id, BOB.id]);
      expect(b.messages()).toEqual([]);
      expect(b.encodeStateVector()).toEqual(f.create().encodeStateVector());
      a.destroy();
      b.destroy();
    });

    it('names an entry it cannot read as nobody, alone or beside a message', () => {
      const doc = new YjsChatDocuments().create();
      const good = { id: 'm', author: { ...ADA }, at: T0, text: 'hello', editedAt: null };
      const cases: [string, Uint8Array, readonly string[]][] = [
        ['an object that is no message', rawUpdate((d) => d.getArray('chat').push([{ hello: 1 }])), [UNREADABLE_AUTHOR]],
        ['a number', rawUpdate((d) => d.getArray('chat').push([42])), [UNREADABLE_AUTHOR]],
        ['a string', rawUpdate((d) => d.getArray('chat').push(['text'])), [UNREADABLE_AUTHOR]],
        ['a message whose time is a string', rawUpdate((d) => d.getArray('chat').push([{ ...good, at: String(T0) }])), [UNREADABLE_AUTHOR]],
        ['an id too long', rawUpdate((d) => d.getArray('chat').push([{ ...good, id: 'x'.repeat(201) }])), [UNREADABLE_AUTHOR]],
        ['a removal of no id', rawUpdate((d) => d.getArray('chat').push([{ removed: 5 }])), [UNREADABLE_AUTHOR]],
        ['a message in a map', rawUpdate((d) => d.getMap('chat-map').set('k', good)), [UNREADABLE_AUTHOR]],
        ['text in another root', rawUpdate((d) => d.getText('other').insert(0, 'hi')), [UNREADABLE_AUTHOR]],
        ['a nested type', rawUpdate((d) => d.getArray('chat').push([new Y.Map()])), [UNREADABLE_AUTHOR]],
        ['a message beside junk', rawUpdate((d) => d.getArray('chat').push([good, { junk: true }])), [ADA.id, UNREADABLE_AUTHOR]],
        ['a removal', rawUpdate((d) => d.getArray('chat').push([{ removed: 'm' }])), []],
      ];
      for (const [name, update, expected] of cases) {
        expect({ name, authors: doc.authorsOf(update) }).toEqual({ name, authors: expected });
      }
      // The room compares in lower case: nobody's email lower-cases to it.
      expect(UNREADABLE_AUTHOR.toLowerCase()).toBe(UNREADABLE_AUTHOR);
      expect(UNREADABLE_AUTHOR).toContain('\u0000');
      expect(doc.messages()).toEqual([]);
      doc.destroy();
    });

    it('names nobody for a deletion only', () => {
      const f = new YjsChatDocuments();
      const a = f.create();
      a.post(msg('m', T0));
      const before = a.encodeStateVector();
      const raw = new Y.Doc();
      Y.applyUpdate(raw, a.encodeUpdateSince(new Uint8Array([0])));
      const got: { deletion: Uint8Array | null } = { deletion: null };
      raw.on('update', (u: Uint8Array) => {
        got.deletion = u;
      });
      raw.getArray('chat').delete(0, 1);
      expect(got.deletion).not.toBeNull();
      expect(a.authorsOf(got.deletion ?? new Uint8Array())).toEqual([]);
      expect(a.encodeStateVector()).toEqual(before);
      raw.destroy();
      a.destroy();
    });
  });

  describe('origins', () => {
    it('sends what post, edit and remove did, and never what applyUpdate or merge brought', () => {
      const f = new YjsChatDocuments();
      const a = f.create();
      const b = f.create();
      const fromA = collect(a);
      const fromB = collect(b);
      a.post(msg('a1', T0, 'from Ada'));
      for (const u of fromA) b.applyUpdate(u);
      const saved = f.create();
      saved.post(msg('c1', T0 + 1, 'from Carol', CAROL));
      b.merge(saved.encode());
      expect(ids(b)).toEqual(['a1', 'c1']);
      expect(fromB).toEqual([]);
      // Bob's own post goes out alone: what b holds of Ada and Carol is not in it.
      b.post(msg('b1', T0 + 2, 'from Bob', BOB));
      expect(fromB).toHaveLength(1);
      expect(b.authorsOf(fromB[0] ?? new Uint8Array())).toEqual([BOB.id]);
      // What merge added reaches a peer through an answer (whose authors the room does not check).
      a.applyUpdate(b.encodeUpdateSince(a.encodeStateVector()));
      expect(ids(a)).toEqual(['a1', 'c1', 'b1']);
      expect(fromA).toHaveLength(1);
      for (const d of [a, b, saved]) d.destroy();
    });

    it("tells onChange 'local' from 'remote', once per change", () => {
      const f = new YjsChatDocuments();
      const a = f.create();
      const b = f.create();
      const fromA = collect(a);
      const seen: string[] = [];
      b.onChange((o) => seen.push(o));
      a.post(msg('m', T0));
      a.post(msg('n', T0 + 1));
      b.applyUpdate(Y.mergeUpdates(fromA));
      expect(seen).toEqual(['remote']);
      seen.length = 0;
      b.edit('m', 'edited', T0 + 2);
      b.remove('n');
      expect(seen).toEqual(['local', 'local']);
      a.destroy();
      b.destroy();
    });
  });

  describe('convergence', () => {
    it('two post at the same moment while a third is offline; all three end equal (Review Focus 1)', () => {
      const f = new YjsChatDocuments();
      const [a, b, c] = [f.create(), f.create(), f.create()];
      const fromA = collect(a);
      const fromB = collect(b);
      a.post(msg('a1', T0, 'hello from Ada'));
      b.post(msg('b1', T0, 'hello from Bob', BOB));
      c.post(msg('c1', T0 + 5, 'written offline', CAROL));
      c.remove('a1');
      for (const u of fromA) b.applyUpdate(u);
      for (const u of fromB) a.applyUpdate(u);
      a.post(msg('a2', T0 + 10));
      for (const u of fromA.slice(1)) b.applyUpdate(u);
      // Carol comes back: each side asks for what it lacks by state vector.
      c.applyUpdate(a.encodeUpdateSince(c.encodeStateVector()));
      a.applyUpdate(c.encodeUpdateSince(a.encodeStateVector()));
      b.applyUpdate(c.encodeUpdateSince(b.encodeStateVector()));
      for (const d of [a, b, c]) expect(ids(d)).toEqual(['b1', 'c1', 'a2']);
      expect(b.messages()).toEqual(a.messages());
      expect(c.messages()).toEqual(a.messages());
      for (const d of [a, b, c]) d.destroy();
    });

    it('two copies decoded from one file share no Yjs history, and show each message once', () => {
      const f = new YjsChatDocuments();
      const origin = f.create();
      origin.post(msg('m', T0));
      origin.post(msg('n', T0 + 1, 'n', BOB));
      origin.remove('n');
      const file = origin.encode();
      const x = f.decode(file);
      const y = f.decode(file);
      x.applyUpdate(y.encodeUpdateSince(x.encodeStateVector()));
      y.applyUpdate(x.encodeUpdateSince(y.encodeStateVector()));
      expect(x.ydoc.getArray('chat').length).toBe(4);
      expect(ids(x)).toEqual(['m']);
      expect(y.messages()).toEqual(x.messages());
      // The file again adds nothing: every version and removal in it is held.
      const events: string[] = [];
      x.onChange((o) => events.push(o));
      x.merge(file);
      expect(events).toEqual([]);
      expect(f.decode(x.encode()).messages()).toEqual(origin.messages());
      for (const d of [origin, x, y]) d.destroy();
    });
  });

  describe('what the live document keeps', () => {
    it('drops the text of an edited version and of a removed message', () => {
      const doc = new YjsChatDocuments().create();
      doc.post(msg('e', T0, 'first draft QWERTY'));
      doc.edit('e', 'second draft', T0 + 1);
      doc.post(msg('r', T0 + 2, 'removed text XYZZY', CAROL));
      doc.remove('r');
      const state = latin1(Y.encodeStateAsUpdate(doc.ydoc));
      expect(state).not.toContain('QWERTY');
      expect(state).not.toContain('XYZZY');
      expect(state).not.toContain(CAROL.id);
      expect(state).toContain('second draft');
      expect(doc.ydoc.getArray('chat').toArray()).toEqual([
        { id: 'e', author: ADA, at: T0, text: 'second draft', editedAt: T0 + 1 },
        { removed: 'r' },
      ]);
      doc.destroy();
    });

    it('writes nothing for a post that is not a message as a receiver reads it', () => {
      const doc = new YjsChatDocuments().create();
      const sent = collect(doc);
      doc.post({ ...msg('x', T0), id: '' });
      doc.post({ ...msg('y', T0), text: 'x'.repeat(10_001) });
      doc.post({ ...msg('z', T0), at: -1 });
      expect(sent).toEqual([]);
      expect(doc.ydoc.getArray('chat').length).toBe(0);
      doc.destroy();
    });
  });

  describe('the saved format', () => {
    it('starts with the marker and the format byte, and canRead accepts only that', () => {
      const f = new YjsChatDocuments();
      const doc = f.create();
      doc.post(msg('m', T0));
      const bytes = doc.encode();
      expect([...bytes.subarray(0, CHAT_FILE_MARKER.length)]).toEqual([...CHAT_FILE_MARKER]);
      expect(bytes[CHAT_FILE_MARKER.length]).toBe(CHAT_FILE_FORMAT);
      expect(f.canRead(bytes)).toBe(true);

      const newer = bytes.slice();
      newer[CHAT_FILE_MARKER.length] = CHAT_FILE_FORMAT + 1;
      const cut = bytes.slice(0, bytes.length - 3);
      const memory = new MemoryChatDocumentFactory();
      const memoryChat = memory.create();
      memoryChat.post(msg('m', T0));
      const rejected: [string, Uint8Array][] = [
        ['a newer format', newer],
        ['the marker and format alone', bytes.slice(0, CHAT_FILE_MARKER.length + 1)],
        ['a cut-off file', cut],
        ['a bare Yjs update', Y.encodeStateAsUpdate(doc.ydoc)],
        ['the in-memory chat', memoryChat.encode()],
        ['the marker and garbage', Uint8Array.from([...CHAT_FILE_MARKER, CHAT_FILE_FORMAT, 0xff, 0xfe, 0x13])],
      ];
      for (const [name, b] of rejected) {
        expect({ name, readable: f.canRead(b) }).toEqual({ name, readable: false });
        const decoded = f.decode(b);
        expect(decoded.messages()).toEqual([]);
        decoded.destroy();
      }
      memoryChat.destroy();
      doc.destroy();
    });

    it('reads every entry of a file through parseChatMessage, dropping what is not one', () => {
      const f = new YjsChatDocuments();
      const good = { id: 'ok', author: { ...ADA }, at: T0, text: 'fine', editedAt: null };
      const file = fileOf((d) =>
        d.getArray('chat').push([good, { hello: 1 }, 7, { ...good, id: 'bad', at: 'soon' }, { removed: 'gone' }, { removed: 12 }, { ...good, id: 'extra', script: '<x>' }]),
      );
      expect(f.canRead(file)).toBe(true);
      const doc = f.decode(file);
      // Equal times: by id.
      expect(doc.messages()).toEqual([{ ...good, id: 'extra' }, good]);
      expect(doc.messages()[0]).not.toHaveProperty('script');
      // The removal it read is kept: a late copy stays hidden.
      doc.post(msg('gone', T0 + 1));
      expect(ids(doc)).toEqual(['extra', 'ok']);
      doc.destroy();
    });

    it('decodes into a copy with a Yjs client of its own, whose changes go out as usual', () => {
      const f = new YjsChatDocuments();
      const origin = f.create();
      origin.post(msg('m', T0));
      const copy = f.decode(origin.encode());
      const sent = collect(copy);
      expect(copy.ydoc.clientID).not.toBe(origin.ydoc.clientID);
      copy.post(msg('n', T0 + 1));
      expect(sent).toHaveLength(1);
      expect(copy.authorsOf(sent[0] ?? new Uint8Array())).toEqual([ADA.id]);
      origin.destroy();
      copy.destroy();
    });
  });

  it('destroy frees the Y.Doc and every listener', () => {
    const f = new YjsChatDocuments();
    const doc = f.create();
    const other = f.create();
    const fromOther = collect(other);
    other.post(msg('m', T0));
    const seen = { destroyed: false };
    doc.ydoc.on('destroy', () => {
      seen.destroyed = true;
    });
    let calls = 0;
    doc.onChange(() => calls++);
    doc.onUpdate(() => calls++);
    doc.destroy();
    expect(seen.destroyed).toBe(true);
    doc.applyUpdate(fromOther[0] ?? new Uint8Array());
    doc.post(msg('n', T0));
    doc.edit('m', 'x', T0);
    doc.remove('m');
    doc.merge(other.encode());
    expect(calls).toBe(0);
    expect(doc.messages()).toEqual([]);
    // Listeners added afterwards are not kept either.
    doc.onChange(() => calls++);
    expect(calls).toBe(0);
    other.destroy();
  });
});
