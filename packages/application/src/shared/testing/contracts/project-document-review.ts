// The M4b cases of the ProjectDocumentPort contract: the review section
// (comments and track changes). Registered by projectDocumentContract.
//
// Text is edited through `options.editText`, the way an editor edits it (a
// local change of part of the text, so anchors move as they do while people
// type). Tracked edits are recorded as an editor binding records them: read
// beforeEdit(changes) before the edit, apply it, then record().
//
// That a document from before M4b reads as having no review data depends on
// the adapter's old format, so the adapter that has stored documents tests that
// with a state of its own (libs/collab-yjs). So do limits applied when reading
// another copy's data. The memory fake never ships, so no state in an old
// format of its exists.
import { expect } from 'vitest';
import { MAX_COMMENT_LENGTH, MAX_DELETED_TEXT_LENGTH, MAX_NAME_LENGTH, MAX_QUOTE_LENGTH, beforeEdit } from '@core/domain';
import type { FileTrackedChange, ProjectDocument, ProjectDocumentPort, ProjectSettings, TextEdit } from '../../ports/project-document';

const SETTINGS: ProjectSettings = { name: 'Thesis', mainFile: 'main.tex', engine: 'pdflatex' };

const R = {
  empty: 'review: a new document has no threads, no suggestions, and tracking off',
  start: 'review: startThread returns the thread with its first message, quote and range, and threads lists it',
  startBad: 'review: startThread throws for an empty or outside range and for a path that is no text file, changing nothing',
  typing: 'review: a thread follows typing before, inside, and exactly at the start and end of its range',
  detached: 'review: a thread whose text is all deleted is detached (range null), keeps its quote, and is listed last',
  files: 'review: threads and suggestions follow a rename of their file or folder, go with a removed file, and are per file',
  messages: 'review: reply, editMessage and deleteMessage; deleting the last message deletes the thread',
  resolve: 'review: setResolved and deleteThread',
  unknown: 'review: unknown thread, message and change ids throw and change nothing, also in a list',
  notText: 'review: comments, the switch, record and accept leave files, texts, versions and the document onChange alone',
  tracking: 'review: setTracking is one switch for the document, kept through encode, decode and updates',
  insert: 'review: typing a word with record gives one insertion; accept keeps the text, reject removes it and fires the document onChange',
  delete: 'review: backspacing a sentence gives one deletion in reading order; reject puts it back between the same neighbours',
  typedAt: 'review: text typed at a pending deletion goes after its removed text, as it comes back',
  threadBack: 'review: rejecting a deletion inside a commented stretch makes the thread cover the text again',
  twoAuthors: "review: text typed inside another author's insertion is its own suggestion; accepting the first leaves it",
  mixed: "review: deleting across someone's insertion and old text: the old part and the cut part are deletions; rejecting the cut part makes it pending again",
  list: 'review: accept and reject of a list are one change and one local update',
  persist: 'review: threads, messages, suggestions and the switch survive encode, decode, merge and applyUpdate',
  onChange: 'review: review.onChange fires with the paths concerned, for local changes and for changes from another copy',
  replies: 'review: merging two copies: concurrent replies are both there in time order; resolving while another replies keeps both',
  deleted: 'review: merging two copies: a thread deleted on one while replied to on the other is gone on both',
  acceptReject: 'review: merging two copies: accept on one and reject on the other end with the same text, as rejected, and no suggestion',
  limits: 'review: names, comment texts, quotes and kept deleted text are cut to their limits, never inside a surrogate pair',
} as const;

/** The names of the M4b cases, for `expectedFailures`. */
export const PROJECT_DOCUMENT_REVIEW_CASES: readonly string[] = Object.values(R);

type Factory = () => ProjectDocumentPort | Promise<ProjectDocumentPort>;
/** A local edit of a text file the way an editor makes one: `removedLength` characters at `from` replaced by `inserted`. */
export type EditText = (doc: ProjectDocument, path: string, from: number, removedLength: number, inserted: string) => void;

type ChangeEvent = { paths: ReadonlySet<string>; settings: boolean };

function docEvents(doc: ProjectDocument): ChangeEvent[] {
  const events: ChangeEvent[] = [];
  doc.onChange((e) => events.push({ paths: new Set(e.paths), settings: e.settings }));
  return events;
}

function reviewEvents(doc: ProjectDocument): string[][] {
  const events: string[][] = [];
  doc.review.onChange((e) => events.push([...e.paths].sort()));
  return events;
}

function collect(doc: ProjectDocument): Uint8Array[] {
  const updates: Uint8Array[] = [];
  doc.onLocalUpdate((u) => updates.push(u.slice()));
  return updates;
}

/** Everything the review section shows, comparable with toEqual. */
function reviewState(doc: ProjectDocument) {
  return { threads: doc.review.threads(), changes: doc.review.changes(), tracking: doc.review.isTracking() };
}

function textOf(doc: ProjectDocument, c: FileTrackedChange | undefined): string {
  if (!c) throw new Error('no such change');
  return c.kind === 'insert' ? doc.readText(c.path).slice(c.range.from, c.range.to) : c.text;
}

/** What the suite sees of each suggestion: kind, author, text. */
const shown = (doc: ProjectDocument, path?: string) => doc.review.changes(path).map((c) => [c.kind, c.author, textOf(doc, c)]);

export function reviewCases(test: (name: string, fn: () => Promise<void>) => void, factory: Factory, editText: EditText | undefined): void {
  const edit: EditText = (doc, path, from, removedLength, inserted) => {
    if (!editText) throw new Error('the review cases need options.editText');
    editText(doc, path, from, removedLength, inserted);
  };
  /** A tracked edit, recorded as an editor binding records it. */
  const tracked = (doc: ProjectDocument, path: string, author: string, at: number, from: number, removedLength: number, inserted: string): void => {
    const before = beforeEdit(doc.review.changes(path), from, removedLength);
    const removed = doc.readText(path).slice(from, from + removedLength);
    edit(doc, path, from, removedLength, inserted);
    const e: TextEdit = { from, removed, inserted, before };
    doc.review.record(path, e, author, at);
  };
  /** Types `text` one character at a time. */
  const type = (doc: ProjectDocument, path: string, author: string, at: number, from: number, text: string): void => {
    for (let i = 0; i < text.length; i++) tracked(doc, path, author, at + i, from + i, 0, text.charAt(i));
  };
  const fresh = async (text = 'The quick brown fox.'): Promise<{ port: ProjectDocumentPort; doc: ProjectDocument }> => {
    const port = await factory();
    const doc = port.create(SETTINGS);
    doc.createText('main.tex', text);
    return { port, doc };
  };

  test(R.empty, async () => {
    const { port, doc } = await fresh();
    expect(reviewState(doc)).toEqual({ threads: [], changes: [], tracking: false });
    expect(reviewState(port.decode(doc.encode()))).toEqual({ threads: [], changes: [], tracking: false });
  });

  test(R.start, async () => {
    const { doc } = await fresh();
    doc.createText('other.tex', 'Other.');
    // Untrusted text, kept as given.
    const t = doc.review.startThread('main.tex', { from: 4, to: 9 }, '<b>Ada</b>', 1000, 'Is "quick" right?\n‮');
    expect(t).toEqual({
      id: expect.any(String),
      path: 'main.tex',
      range: { from: 4, to: 9 },
      quote: 'quick',
      resolved: false,
      messages: [{ id: expect.any(String), author: '<b>Ada</b>', at: 1000, text: 'Is "quick" right?\n‮', edited: false }],
    });
    expect(doc.review.threads()).toEqual([t]);
    expect(doc.review.threads('main.tex')).toEqual([t]);
    expect(doc.review.threads('other.tex')).toEqual([]);
    const earlier = doc.review.startThread('main.tex', { from: 0, to: 3 }, 'Bob', 2000, 'The?');
    const other = doc.review.startThread('other.tex', { from: 0, to: 5 }, 'Bob', 500, 'Other?');
    // In text order, by path.
    expect(doc.review.threads().map((x) => x.id)).toEqual([earlier.id, t.id, other.id]);
    expect(doc.review.threads('main.tex').map((x) => x.id)).toEqual([earlier.id, t.id]);
  });

  test(R.startBad, async () => {
    const { doc } = await fresh('short');
    doc.setBinary('fig.png', 'a'.repeat(64), 1);
    const updates = collect(doc);
    expect(() => doc.review.startThread('main.tex', { from: 2, to: 2 }, 'Ada', 1, 'x')).toThrow();
    expect(() => doc.review.startThread('main.tex', { from: 3, to: 9 }, 'Ada', 1, 'x')).toThrow();
    expect(() => doc.review.startThread('main.tex', { from: -1, to: 2 }, 'Ada', 1, 'x')).toThrow();
    expect(() => doc.review.startThread('main.tex', { from: 3, to: 1 }, 'Ada', 1, 'x')).toThrow();
    expect(() => doc.review.startThread('fig.png', { from: 0, to: 1 }, 'Ada', 1, 'x')).toThrow();
    expect(() => doc.review.startThread('missing.tex', { from: 0, to: 1 }, 'Ada', 1, 'x')).toThrow();
    expect(doc.review.threads()).toEqual([]);
    expect(updates).toEqual([]);
  });

  test(R.typing, async () => {
    const { doc } = await fresh('The quick brown fox.');
    const t = doc.review.startThread('main.tex', { from: 4, to: 9 }, 'Ada', 1, 'quick?');
    const range = () => doc.review.threads()[0]?.range;
    edit(doc, 'main.tex', 0, 0, 'Oh. ');            // before
    expect(range()).toEqual({ from: 8, to: 13 });
    edit(doc, 'main.tex', 10, 0, 'ii');             // inside: "quiick" -> grows
    expect(doc.readText('main.tex')).toBe('Oh. The quiiick brown fox.');
    expect(range()).toEqual({ from: 8, to: 15 });
    edit(doc, 'main.tex', 8, 0, '[');               // exactly at its start: outside
    expect(range()).toEqual({ from: 9, to: 16 });
    edit(doc, 'main.tex', 16, 0, ']');              // exactly at its end: outside
    expect(doc.readText('main.tex')).toBe('Oh. The [quiiick] brown fox.');
    expect(range()).toEqual({ from: 9, to: 16 });
    edit(doc, 'main.tex', 20, 6, '');               // after
    expect(range()).toEqual({ from: 9, to: 16 });
    edit(doc, 'main.tex', 10, 2, '');               // deleting part of it shrinks it
    expect(range()).toEqual({ from: 9, to: 14 });
    expect(doc.review.threads()[0]).toMatchObject({ id: t.id, quote: 'quick' });
  });

  test(R.detached, async () => {
    const { doc } = await fresh('One two three four.');
    const two = doc.review.startThread('main.tex', { from: 4, to: 7 }, 'Ada', 1, 'two?');
    const four = doc.review.startThread('main.tex', { from: 14, to: 18 }, 'Ada', 2, 'four?');
    edit(doc, 'main.tex', 3, 0, 'x');
    edit(doc, 'main.tex', 4, 4, '');                // " two" goes
    expect(doc.readText('main.tex')).toBe('Onex three four.');
    expect(doc.review.threads()).toEqual([
      expect.objectContaining({ id: four.id, range: { from: 11, to: 15 } }),
      expect.objectContaining({ id: two.id, range: null, quote: 'two' }),
    ]);
    // Typing where it was does not bring it back.
    edit(doc, 'main.tex', 4, 0, 'TWO');
    expect(doc.review.threads().find((x) => x.id === two.id)?.range).toBeNull();
  });

  test(R.files, async () => {
    const { doc } = await fresh('Main text.');
    doc.createText('sec/a.tex', 'Section A.');
    doc.createText('b.tex', 'File B.');
    doc.review.setTracking(true);
    const ta = doc.review.startThread('sec/a.tex', { from: 0, to: 7 }, 'Ada', 1, 'A?');
    const tb = doc.review.startThread('b.tex', { from: 0, to: 4 }, 'Ada', 2, 'B?');
    type(doc, 'sec/a.tex', 'Ada', 10, 10, ' More.');
    type(doc, 'b.tex', 'Bob', 20, 7, '!');
    type(doc, 'main.tex', 'Bob', 30, 0, '> ');
    expect(doc.review.changes('sec/a.tex').map((c) => c.path)).toEqual(['sec/a.tex']);
    expect(doc.review.changes().map((c) => c.path)).toEqual(['b.tex', 'main.tex', 'sec/a.tex']);

    doc.rename('sec', 'chapters');
    expect(doc.review.threads('chapters/a.tex')).toEqual([{ ...ta, path: 'chapters/a.tex' }]);
    expect(doc.review.threads('sec/a.tex')).toEqual([]);
    expect(shown(doc, 'chapters/a.tex')).toEqual([['insert', 'Ada', ' More.']]);
    doc.rename('b.tex', 'c.tex');
    expect(doc.review.threads('c.tex').map((x) => x.id)).toEqual([tb.id]);
    expect(doc.review.changes('c.tex').map((c) => c.path)).toEqual(['c.tex']);

    doc.remove('c.tex');
    expect(doc.review.threads().map((x) => x.id)).toEqual([ta.id]);
    expect(doc.review.changes().map((c) => c.path)).toEqual(['chapters/a.tex', 'main.tex']);
    // A new file at the path has none of them.
    doc.createText('c.tex', 'File B.');
    expect(doc.review.threads('c.tex')).toEqual([]);
    expect(doc.review.changes('c.tex')).toEqual([]);
    // Nor does the file brought back from a version: they went with it.
    const v = doc.createVersion(1000, 'with a');
    doc.remove('chapters');
    doc.restoreVersionFile(v.id, 'chapters/a.tex');
    expect(doc.readText('chapters/a.tex')).toBe('Section A. More.');
    expect(doc.review.threads()).toEqual([]);
    expect(doc.review.changes('chapters/a.tex')).toEqual([]);
  });

  test(R.messages, async () => {
    const { doc } = await fresh();
    const t = doc.review.startThread('main.tex', { from: 4, to: 9 }, 'Ada', 1000, 'First.');
    const r1 = doc.review.reply(t.id, 'Bob', 2000, 'Second.');
    expect(r1).toEqual({ id: expect.any(String), author: 'Bob', at: 2000, text: 'Second.', edited: false });
    const r2 = doc.review.reply(t.id, 'Ada', 3000, 'Third.');
    expect(doc.review.threads()[0]?.messages.map((m) => m.text)).toEqual(['First.', 'Second.', 'Third.']);
    doc.review.editMessage(t.id, r1.id, 'Second, edited.');
    expect(doc.review.threads()[0]?.messages[1]).toEqual({ ...r1, text: 'Second, edited.', edited: true });
    doc.review.deleteMessage(t.id, r1.id);
    expect(doc.review.threads()[0]?.messages.map((m) => m.id)).toEqual([t.messages[0]?.id, r2.id]);
    doc.review.deleteMessage(t.id, t.messages[0]?.id ?? '');
    doc.review.deleteMessage(t.id, r2.id);
    expect(doc.review.threads()).toEqual([]);
    expect(() => doc.review.reply(t.id, 'Ada', 4000, 'Too late.')).toThrow();
  });

  test(R.resolve, async () => {
    const { doc } = await fresh();
    const a = doc.review.startThread('main.tex', { from: 0, to: 3 }, 'Ada', 1, 'A');
    const b = doc.review.startThread('main.tex', { from: 4, to: 9 }, 'Ada', 2, 'B');
    doc.review.setResolved(a.id, true);
    expect(doc.review.threads().map((x) => [x.id, x.resolved])).toEqual([
      [a.id, true],
      [b.id, false],
    ]);
    doc.review.setResolved(a.id, false);
    expect(doc.review.threads()[0]?.resolved).toBe(false);
    doc.review.deleteThread(a.id);
    expect(doc.review.threads().map((x) => x.id)).toEqual([b.id]);
  });

  test(R.unknown, async () => {
    const { doc } = await fresh();
    doc.review.setTracking(true);
    const t = doc.review.startThread('main.tex', { from: 0, to: 3 }, 'Ada', 1, 'A');
    type(doc, 'main.tex', 'Ada', 2, 3, '!');
    const change = doc.review.changes()[0]?.id ?? '';
    const before = { state: reviewState(doc), text: doc.readText('main.tex') };
    const updates = collect(doc);
    expect(() => doc.review.reply('nope', 'Ada', 1, 'x')).toThrow();
    expect(() => doc.review.editMessage(t.id, 'nope', 'x')).toThrow();
    expect(() => doc.review.editMessage('nope', t.messages[0]?.id ?? '', 'x')).toThrow();
    expect(() => doc.review.deleteMessage(t.id, 'nope')).toThrow();
    expect(() => doc.review.setResolved('nope', true)).toThrow();
    expect(() => doc.review.deleteThread('nope')).toThrow();
    expect(() => doc.review.accept('nope')).toThrow();
    expect(() => doc.review.reject('nope')).toThrow();
    expect(() => doc.review.accept([change, 'nope'])).toThrow();
    expect(() => doc.review.reject([change, 'nope'])).toThrow();
    expect({ state: reviewState(doc), text: doc.readText('main.tex') }).toEqual(before);
    expect(updates).toEqual([]);
  });

  test(R.notText, async () => {
    const { doc } = await fresh();
    const v1 = doc.createVersion(1000, undefined, 'Ada');
    const files = new Map(doc.listFiles());
    const text = doc.readText('main.tex');
    const events = docEvents(doc);
    const t = doc.review.startThread('main.tex', { from: 4, to: 9 }, 'Ada', 1, 'A');
    doc.review.reply(t.id, 'Bob', 2, 'B');
    doc.review.setResolved(t.id, true);
    doc.review.setTracking(true);
    expect(events).toEqual([]);
    // An edit fires it, its record does not.
    tracked(doc, 'main.tex', 'Ada', 3, 0, 0, 'A ');
    expect(events).toHaveLength(1);
    doc.review.accept(doc.review.changes()[0]?.id ?? '');
    expect(events).toHaveLength(1);
    expect(new Map(doc.listFiles())).toEqual(files);
    expect(doc.readText('main.tex')).toBe(`A ${text}`);
    doc.createText('main.tex', text);
    expect(doc.listVersions()).toEqual([v1]);
    expect(doc.createVersion(2000)).toEqual(v1);
    expect(doc.readVersion(v1.id).files.get('main.tex')).toMatchObject({ text });
  });

  test(R.tracking, async () => {
    const { port, doc } = await fresh();
    const updates = collect(doc);
    doc.review.setTracking(true);
    expect(doc.review.isTracking()).toBe(true);
    expect(updates).toHaveLength(1);
    const copy = port.decode(doc.encode());
    expect(copy.review.isTracking()).toBe(true);
    copy.review.setTracking(false);
    const other = (await factory()).decode(doc.encode());
    other.applyUpdate(copy.updateSince(other.stateVector()));
    expect(other.review.isTracking()).toBe(false);
    doc.merge(copy.encode());
    expect(doc.review.isTracking()).toBe(false);
  });

  test(R.insert, async () => {
    const { doc } = await fresh('The fox.');
    doc.review.setTracking(true);
    type(doc, 'main.tex', 'Ada', 100, 4, 'quick ');
    expect(doc.readText('main.tex')).toBe('The quick fox.');
    expect(doc.review.changes()).toEqual([{ id: expect.any(String), kind: 'insert', path: 'main.tex', range: { from: 4, to: 10 }, author: 'Ada', at: 100 }]);
    const id = doc.review.changes()[0]?.id ?? '';
    const events = docEvents(doc);
    doc.review.accept(id);
    expect(doc.review.changes()).toEqual([]);
    expect(doc.readText('main.tex')).toBe('The quick fox.');
    expect(events).toEqual([]);

    type(doc, 'main.tex', 'Bob', 200, 10, 'brown ');
    const bob = doc.review.changes()[0]?.id ?? '';
    events.length = 0;
    doc.review.reject(bob);
    expect(doc.readText('main.tex')).toBe('The quick fox.');
    expect(doc.review.changes()).toEqual([]);
    expect(events).toEqual([{ paths: new Set(['main.tex']), settings: false }]);
  });

  test(R.delete, async () => {
    const original = 'Keep this. Drop this sentence. And this stays.';
    const { doc } = await fresh(original);
    doc.review.setTracking(true);
    const start = 11;
    const end = start + 'Drop this sentence. '.length;
    for (let at = end; at > start; at--) tracked(doc, 'main.tex', 'Ada', 1000 + at, at - 1, 1, '');
    expect(doc.readText('main.tex')).toBe('Keep this. And this stays.');
    expect(doc.review.changes()).toEqual([
      { id: expect.any(String), kind: 'delete', path: 'main.tex', position: 11, text: 'Drop this sentence. ', author: 'Ada', at: expect.any(Number) },
    ]);
    // Others type around it, then it is rejected.
    edit(doc, 'main.tex', 10, 0, '<');
    edit(doc, 'main.tex', 12, 0, '>');
    expect(doc.readText('main.tex')).toBe('Keep this.< >And this stays.');
    const events = docEvents(doc);
    doc.review.reject(doc.review.changes()[0]?.id ?? '');
    expect(doc.readText('main.tex')).toBe('Keep this.< Drop this sentence. >And this stays.');
    expect(doc.review.changes()).toEqual([]);
    expect(events).toEqual([{ paths: new Set(['main.tex']), settings: false }]);
    // Forward-deleting through it gives the same record.
    const f = (await fresh(original)).doc;
    for (let i = start; i < end; i++) tracked(f, 'main.tex', 'Ada', 1000 + i, start, 1, '');
    expect(f.review.changes()).toEqual([expect.objectContaining({ kind: 'delete', position: 11, text: 'Drop this sentence. ', author: 'Ada' })]);
  });

  test(R.typedAt, async () => {
    const { doc } = await fresh('abcdef');
    tracked(doc, 'main.tex', 'Ada', 1, 2, 2, '');
    edit(doc, 'main.tex', 2, 0, 'XY');
    expect(doc.readText('main.tex')).toBe('abXYef');
    expect(doc.review.changes()).toEqual([expect.objectContaining({ kind: 'delete', position: 2, text: 'cd' })]);
    doc.review.reject(doc.review.changes()[0]?.id ?? '');
    expect(doc.readText('main.tex')).toBe('abcdXYef');
  });

  test(R.threadBack, async () => {
    const { doc } = await fresh('One two three.');
    const t = doc.review.startThread('main.tex', { from: 4, to: 13 }, 'Ada', 1, 'two three?');
    tracked(doc, 'main.tex', 'Bob', 2, 4, 9, '');
    expect(doc.review.threads()[0]?.range).toBeNull();
    doc.review.reject(doc.review.changes()[0]?.id ?? '');
    expect(doc.readText('main.tex')).toBe('One two three.');
    expect(doc.review.threads()).toEqual([expect.objectContaining({ id: t.id, range: { from: 4, to: 13 } })]);
  });

  test(R.twoAuthors, async () => {
    const { doc } = await fresh('A B.');
    type(doc, 'main.tex', 'Ada', 10, 2, 'big red ');
    type(doc, 'main.tex', 'Bob', 20, 6, 'very ');
    expect(doc.readText('main.tex')).toBe('A big very red B.');
    expect(shown(doc)).toEqual([
      ['insert', 'Ada', 'big '],
      ['insert', 'Bob', 'very '],
      ['insert', 'Ada', 'red '],
    ]);
    const ada = doc.review.changes().filter((c) => c.author === 'Ada').map((c) => c.id);
    doc.review.accept(ada);
    expect(shown(doc)).toEqual([['insert', 'Bob', 'very ']]);
    doc.review.reject(doc.review.changes().map((c) => c.id));
    expect(doc.readText('main.tex')).toBe('A big red B.');
    // The other order: rejecting Ada's removes her text only.
    const { doc: d2 } = await fresh('A B.');
    type(d2, 'main.tex', 'Ada', 10, 2, 'big red ');
    type(d2, 'main.tex', 'Bob', 20, 6, 'very ');
    d2.review.reject(d2.review.changes().filter((c) => c.author === 'Ada').map((c) => c.id));
    expect(d2.readText('main.tex')).toBe('A very B.');
    expect(shown(d2)).toEqual([['insert', 'Bob', 'very ']]);
  });

  test(R.mixed, async () => {
    const { doc } = await fresh('Old text here.');
    type(doc, 'main.tex', 'Bob', 10, 9, 'new ');
    expect(doc.readText('main.tex')).toBe('Old text new here.');
    tracked(doc, 'main.tex', 'Ada', 20, 4, 9, '');
    expect(doc.readText('main.tex')).toBe('Old here.');
    expect(doc.review.changes()).toEqual([
      expect.objectContaining({ kind: 'delete', author: 'Ada', position: 4, text: 'text ' }),
      expect.objectContaining({ kind: 'delete', author: 'Ada', position: 4, text: 'new ', insertion: { id: expect.any(String), author: 'Bob', at: 10 } }),
    ]);
    const cut = doc.review.changes()[1]?.id ?? '';
    doc.review.reject(cut);
    expect(doc.readText('main.tex')).toBe('Old new here.');
    expect(shown(doc)).toEqual([
      ['delete', 'Ada', 'text '],
      ['insert', 'Bob', 'new '],
    ]);
    doc.review.reject(doc.review.changes().map((c) => c.id));
    expect(doc.readText('main.tex')).toBe('Old text here.');
    expect(doc.review.changes()).toEqual([]);
  });

  test(R.list, async () => {
    const { port, doc } = await fresh('one two three');
    type(doc, 'main.tex', 'Ada', 1, 3, ' and');
    tracked(doc, 'main.tex', 'Ada', 2, 8, 4, '');
    type(doc, 'main.tex', 'Bob', 3, 8, '3');
    expect(doc.readText('main.tex')).toBe('one and 3three');
    const copy = port.decode(doc.encode());
    const ids = doc.review.changes().map((c) => c.id);
    expect(ids).toHaveLength(3);
    const updates = collect(doc);
    const events = docEvents(doc);
    doc.review.reject(ids);
    expect(doc.readText('main.tex')).toBe('one two three');
    expect(updates).toHaveLength(1);
    expect(events).toHaveLength(1);
    for (const u of updates) copy.applyUpdate(u);
    expect(copy.readText('main.tex')).toBe('one two three');
    expect(copy.review.changes()).toEqual([]);
  });

  test(R.persist, async () => {
    const { port, doc } = await fresh('The quick brown fox.');
    const base = port.decode(doc.encode());
    doc.review.setTracking(true);
    const t = doc.review.startThread('main.tex', { from: 4, to: 9 }, 'Ada', 1, 'quick?');
    doc.review.reply(t.id, 'Bob', 2, 'yes');
    doc.review.setResolved(t.id, true);
    type(doc, 'main.tex', 'Ada', 3, 20, ' Yes.');
    tracked(doc, 'main.tex', 'Bob', 4, 10, 6, '');
    const state = reviewState(doc);
    expect(state.changes).toHaveLength(2);

    expect(reviewState((await factory()).decode(doc.encode()))).toEqual(state);
    const merged = (await factory()).decode(base.encode());
    merged.merge(doc.encode());
    expect(reviewState(merged)).toEqual(state);
    expect(merged.readText('main.tex')).toBe(doc.readText('main.tex'));
    const updated = (await factory()).decode(base.encode());
    updated.applyUpdate(doc.updateSince(updated.stateVector()));
    expect(reviewState(updated)).toEqual(state);
    // And what these copies do next reaches the first.
    updated.review.accept(state.changes.map((c) => c.id));
    doc.applyUpdate(updated.updateSince(doc.stateVector()));
    expect(doc.review.changes()).toEqual([]);
  });

  test(R.onChange, async () => {
    const { port, doc } = await fresh();
    doc.createText('b.tex', 'Bee.');
    const copy = port.decode(doc.encode());
    const local = reviewEvents(doc);
    const remote = reviewEvents(copy);
    const updates = collect(doc);
    const t = doc.review.startThread('b.tex', { from: 0, to: 3 }, 'Ada', 1, 'B?');
    doc.review.reply(t.id, 'Ada', 2, 'More.');
    doc.review.setTracking(true);
    tracked(doc, 'main.tex', 'Ada', 3, 0, 0, 'X');
    expect(local).toEqual([['b.tex'], ['b.tex'], [], ['main.tex']]);
    for (const u of updates) copy.applyUpdate(u);
    expect(new Set(remote.flat())).toEqual(new Set(['b.tex', 'main.tex']));
    expect(reviewState(copy)).toEqual(reviewState(doc));
    remote.length = 0;
    const other = port.decode(doc.encode());
    other.review.setResolved(t.id, true);
    copy.merge(other.encode());
    expect(remote).toEqual([['b.tex']]);
    expect(copy.review.threads('b.tex')[0]?.resolved).toBe(true);
    // Plain typing elsewhere is no review change.
    local.length = 0;
    edit(doc, 'b.tex', 4, 0, '!');
    expect(local).toEqual([]);
  });

  test(R.replies, async () => {
    const { port, doc: a } = await fresh();
    const t = a.review.startThread('main.tex', { from: 4, to: 9 }, 'Ada', 1000, 'First.');
    const b = port.decode(a.encode());
    a.review.reply(t.id, 'Ada', 3000, 'From A, later.');
    b.review.reply(t.id, 'Bob', 2000, 'From B, earlier.');
    a.review.setResolved(t.id, true);
    b.review.reply(t.id, 'Bob', 4000, 'B again.');
    const ua = a.updateSince(b.stateVector());
    const ub = b.updateSince(a.stateVector());
    a.applyUpdate(ub);
    b.applyUpdate(ua);
    for (const d of [a, b]) {
      const thread = d.review.threads()[0];
      expect(thread?.resolved).toBe(true);
      expect(thread?.messages.map((m) => m.text)).toEqual(['First.', 'From B, earlier.', 'From A, later.', 'B again.']);
    }
    expect(reviewState(a)).toEqual(reviewState(b));
  });

  test(R.deleted, async () => {
    const { port, doc: a } = await fresh();
    const t = a.review.startThread('main.tex', { from: 4, to: 9 }, 'Ada', 1000, 'First.');
    const keep = a.review.startThread('main.tex', { from: 0, to: 3 }, 'Ada', 1000, 'Kept.');
    const b = port.decode(a.encode());
    a.review.deleteThread(t.id);
    // B writes more, later, to the same records: a deletion still wins.
    b.review.reply(t.id, 'Bob', 2000, 'Reply to a deleted thread.');
    b.review.setResolved(t.id, true);
    b.review.setResolved(t.id, false);
    b.review.editMessage(keep.id, keep.messages[0]?.id ?? '', 'Kept, edited.');
    a.review.deleteMessage(keep.id, keep.messages[0]?.id ?? '');
    b.review.editMessage(keep.id, keep.messages[0]?.id ?? '', 'Kept, edited again.');
    b.review.setResolved(keep.id, true);
    a.merge(b.encode());
    b.merge(a.encode());
    expect(a.review.threads()).toEqual([]);
    expect(b.review.threads()).toEqual([]);
  });

  test(R.acceptReject, async () => {
    for (const kind of ['insert', 'delete'] as const) {
      const { port, doc: a } = await fresh('one two three');
      if (kind === 'insert') type(a, 'main.tex', 'Ada', 1, 3, ' and');
      else tracked(a, 'main.tex', 'Ada', 1, 3, 4, '');
      const b = port.decode(a.encode());
      const id = a.review.changes()[0]?.id ?? '';
      a.review.accept(id);
      b.review.reject(id);
      const ua = a.updateSince(b.stateVector());
      const ub = b.updateSince(a.stateVector());
      a.applyUpdate(ub);
      b.applyUpdate(ua);
      for (const d of [a, b]) {
        expect(d.readText('main.tex'), kind).toBe('one two three');
        expect(d.review.changes(), kind).toEqual([]);
      }
    }
  });

  test(R.limits, async () => {
    const { port, doc } = await fresh(`${'q'.repeat(MAX_QUOTE_LENGTH - 1)}🎉 and more text after the quote`);
    const name = `${'N'.repeat(MAX_NAME_LENGTH - 1)}🎉tail`;
    const long = `${'C'.repeat(MAX_COMMENT_LENGTH - 1)}🎉tail`;
    const t = doc.review.startThread('main.tex', { from: 0, to: MAX_QUOTE_LENGTH + 10 }, name, 1, long);
    expect(t.quote).toBe('q'.repeat(MAX_QUOTE_LENGTH - 1));
    expect(t.messages[0]?.author).toBe('N'.repeat(MAX_NAME_LENGTH - 1));
    expect(t.messages[0]?.text).toBe('C'.repeat(MAX_COMMENT_LENGTH - 1));
    const r = doc.review.reply(t.id, 'A'.repeat(MAX_NAME_LENGTH * 3), 2, 'R'.repeat(MAX_COMMENT_LENGTH * 2));
    expect([r.author.length, r.text.length]).toEqual([MAX_NAME_LENGTH, MAX_COMMENT_LENGTH]);
    doc.review.editMessage(t.id, r.id, 'E'.repeat(MAX_COMMENT_LENGTH + 5));
    expect(doc.review.threads()[0]?.messages[1]?.text.length).toBe(MAX_COMMENT_LENGTH);

    const big = 'x'.repeat(MAX_DELETED_TEXT_LENGTH + 50);
    doc.createText('big.tex', `${big}!`);
    tracked(doc, 'big.tex', 'B'.repeat(MAX_NAME_LENGTH + 1), 3, 0, big.length, '');
    const d = doc.review.changes('big.tex')[0];
    expect(d?.kind === 'delete' ? d.text.length : -1).toBe(MAX_DELETED_TEXT_LENGTH);
    expect(d?.author.length).toBe(MAX_NAME_LENGTH);
    const copy = port.decode(doc.encode());
    expect(reviewState(copy)).toEqual(reviewState(doc));
  });
}
