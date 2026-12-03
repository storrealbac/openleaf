import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CHAT_FUTURE_MS, type ChatMessage } from '@core/domain';
import type { Ports, ProjectSession } from '../../index';
import { ChatError, NotOwnMessageError, ReadOnlyProjectError } from '../../index';
import type { Account } from '../../shared/ports/auth';
import type { ChatDocument } from '../../features/chat/chat-document-port';
import {
  FakeArchive,
  FakeAuth,
  FakeCompiler,
  FakeCrypto,
  FakeSharing,
  MemoryChatDocumentFactory,
  MemoryProjectDocumentPort,
  MemoryProjectStore,
  MemoryRelayHub,
  MemoryRemoteStore,
  FakeReferenceSource,
  type MemoryProjectDocument,
} from '../../testing/index';
import { createApp } from '../create-app';
import { CHAT_PATH, decodeProjectFile, encodeProjectFile } from '../../shared/project-storage/project-file';
import { AUTOSAVE_DEBOUNCE_MS } from '../../features/project-save/api';
import { COMPILE_DEBOUNCE_MS } from '../../features/compile/api';
import { UPLOAD_DEBOUNCE_MS } from '../../features/drive-sync/sync';
import { inMemoryPorts } from '../../testing/in-memory-ports';

const tick = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const tex = (body: string) => `\\documentclass{article}\n\\begin{document}\n${body}\n\\end{document}\n`;
const ADA: Account = { email: 'Ada@Example.test', name: 'Ada Lovelace' };
const BOB: Account = { email: 'bob@example.test', name: null };

interface Device {
  ports: Ports;
  store: MemoryProjectStore;
  compiler: FakeCompiler;
  app: ReturnType<typeof createApp>;
}

function device(remote: MemoryRemoteStore, account: Account | null = ADA, prefix = 'p'): Device {
  const store = new MemoryProjectStore();
  const compiler = new FakeCompiler({ delayMs: 10 });
  let n = 0;
  const ports: Ports = {
    ...inMemoryPorts(),
    compiler,
    store,
    documents: new MemoryProjectDocumentPort(),
    chats: new MemoryChatDocumentFactory(),
    archive: new FakeArchive(),
    crypto: new FakeCrypto(),
    auth: account ? new FakeAuth({ signedIn: true, account }) : new FakeAuth(),
    remote,
    transport: new MemoryRelayHub({ relays: 0 }).transport(),
    sharing: new FakeSharing(),
    references: new FakeReferenceSource(),
    newId: () => `${prefix}${++n}`,
    now: () => Date.now(),
  };
  return { ports, store, compiler, app: createApp(ports) };
}

async function open(d: Device): Promise<ProjectSession> {
  const session = await d.app.openProject(await d.app.createProject('Paper'));
  session.setAutoCompile(false);
  (session.document as MemoryProjectDocument).setText('main.tex', tex('Body.'));
  return session;
}

const chatDoc = (s: ProjectSession): ChatDocument => (s as unknown as { chatPart: { doc: ChatDocument } }).chatPart.doc;
const theirs = (id: string, at: number, text: string, author = { id: 'bob@example.test', name: 'Bob' }): ChatMessage => ({ id, author, at, text, editedAt: null });
function arrives(s: ProjectSession, message: ChatMessage): void {
  const peer = new MemoryChatDocumentFactory().create();
  peer.post(message);
  chatDoc(s).applyUpdate(peer.encodeUpdateSince(new MemoryChatDocumentFactory().create().encodeStateVector()));
  peer.destroy();
}
const texts = (s: ProjectSession) => s.chat.messages().map((m) => m.text);

beforeEach(() => {
  vi.useFakeTimers({ now: 1_800_000_000_000 });
});
afterEach(() => {
  vi.useRealTimers();
});

describe('ProjectChat on one device', () => {
  it('post: the account as author (email in lower case), an id from the app, the time; oldest first', async () => {
    const d = device(new MemoryRemoteStore());
    const s = await open(d);
    s.chat.post('Hello');
    await tick(1_000);
    s.chat.post('Hello');
    const [first, second] = s.chat.messages();
    expect(first).toEqual({ id: expect.stringMatching(/^p\d+$/), author: { id: 'ada@example.test', name: 'Ada Lovelace' }, at: 1_800_000_000_000, text: 'Hello', editedAt: null });
    expect(second?.id).not.toBe(first?.id);
    expect(second?.at).toBe(1_800_000_001_000);
    expect(s.chat.messages()).toBe(s.chat.messages());
    expect(s.chat.canPost()).toBe(true);
    await s.close();
  });

  it('the name falls back to the email, and signed out to the neutral word with an empty id', async () => {
    const b = await open(device(new MemoryRemoteStore(), BOB));
    b.chat.post('x');
    expect(b.chat.messages()[0]?.author).toEqual({ id: 'bob@example.test', name: 'bob@example.test' });
    await b.close();
    const out = await open(device(new MemoryRemoteStore(), null));
    out.chat.post('y');
    expect(out.chat.messages()[0]?.author).toEqual({ id: '', name: 'Anonymous' });
    await out.close();
  });

  it('post refuses an empty or too long text and too many too fast with ChatError, and nothing changes', async () => {
    const s = await open(device(new MemoryRemoteStore()));
    let calls = 0;
    s.chat.onChange(() => calls++);
    const reason = (f: () => void) => {
      try {
        f();
      } catch (e) {
        return e instanceof ChatError ? e.reason : String(e);
      }
      return null;
    };
    expect(reason(() => s.chat.post('   \n'))).toBe('empty');
    expect(reason(() => s.chat.post('x'.repeat(10_001)))).toBe('too-long');
    expect(calls).toBe(0);
    for (let i = 0; i < 30; i++) s.chat.post(`m${i}`);
    expect(reason(() => s.chat.post('one too many'))).toBe('too-fast');
    expect(s.chat.messages()).toHaveLength(30);
    await tick(60_000);
    s.chat.post('a minute later');
    expect(s.chat.messages()).toHaveLength(31);
    await s.close();
  });

  it('edit: the author only; remove: any message; a removed id changes nothing', async () => {
    const s = await open(device(new MemoryRemoteStore()));
    s.chat.post('mine');
    const mine = s.chat.messages()[0]?.id ?? '';
    chatDoc(s).post(theirs('b1', Date.now() + 1, 'from bob'));
    await tick(1_000);
    s.chat.edit(mine, 'mine, edited');
    expect(s.chat.messages()[0]).toMatchObject({ text: 'mine, edited', editedAt: Date.now(), at: 1_800_000_000_000 });
    expect(() => s.chat.edit('b1', 'not mine')).toThrow(NotOwnMessageError);
    expect(() => s.chat.edit(mine, '')).toThrow(ChatError);
    expect(texts(s)).toEqual(['mine, edited', 'from bob']);
    s.chat.remove('b1');
    s.chat.remove(mine);
    expect(s.chat.messages()).toEqual([]);
    s.chat.edit(mine, 'again');
    s.chat.remove(mine);
    expect(s.chat.messages()).toEqual([]);
    await s.close();
  });

  it('an edit made after the clock was set back is the text shown (chat cx11)', async () => {
    const s = await open(device(new MemoryRemoteStore()));
    s.chat.post('first');
    const id = s.chat.messages()[0]?.id ?? '';
    await tick(120_000);
    s.chat.edit(id, 'second');
    vi.setSystemTime(Date.now() - 60_000);
    s.chat.edit(id, 'third');
    expect(texts(s)).toEqual(['third']);
    await s.close();
  });

  it('a viewer reads, and post, edit and remove throw ReadOnlyProjectError before anything changes, is saved or sent', async () => {
    const remote = new MemoryRemoteStore();
    const owner = await open(device(remote));
    owner.chat.post('From the owner.');
    await owner.linkToRemote();
    const remoteId = remote.files()[0]?.meta.remoteId ?? '';
    await owner.close();
    remote.setCanEdit(remoteId, false);
    const v = device(remote, BOB, 'v');
    const s = await v.app.openProject(await v.app.openRemoteProject(remoteId));
    s.setAutoCompile(false);
    await tick(AUTOSAVE_DEBOUNCE_MS);
    expect(s.getRole()).toBe('viewer');
    expect(texts(s)).toEqual(['From the owner.']);
    expect(s.chat.canPost()).toBe(false);
    const saves = v.store.saves;
    const sent: Uint8Array[] = [];
    chatDoc(s).onUpdate((u) => sent.push(u));
    const id = s.chat.messages()[0]?.id ?? '';
    for (const attempt of [() => s.chat.post('x'), () => s.chat.edit(id, 'x'), () => s.chat.remove(id)]) expect(attempt).toThrow(ReadOnlyProjectError);
    await tick(AUTOSAVE_DEBOUNCE_MS + UPLOAD_DEBOUNCE_MS);
    expect(texts(s)).toEqual(['From the owner.']);
    expect(v.store.saves).toBe(saves);
    expect(sent).toEqual([]);
    await s.close();
  });

  it('sharing off: the chat is saved on the device with the project and is there after reopening', async () => {
    const d = device(new MemoryRemoteStore());
    const s = await open(d);
    s.chat.post('kept on the device');
    await s.close();
    const again = await d.app.openProject(s.id);
    expect(texts(again)).toEqual(['kept on the device']);
    expect(again.getSyncState()).toEqual({ status: 'local-only' });
    await again.close();
  });

  it('a chat-only change is not content: no compile, no version, no file change; saved by the same autosave', async () => {
    const d = device(new MemoryRemoteStore());
    const s = await open(d);
    s.setAutoCompile(true);
    s.createVersion('before the chat');
    await tick(COMPILE_DEBOUNCE_MS + AUTOSAVE_DEBOUNCE_MS + 1_000);
    const runs = d.compiler.runs.length;
    const versions = s.history.list().length;
    let fileEvents = 0;
    s.document.onChange(() => fileEvents++);
    let historyEvents = 0;
    s.history.onChange(() => historyEvents++);
    const saves = d.store.saves;
    s.chat.post('just chatting');
    expect(s.getSaveState().status).toBe('unsaved');
    await tick(AUTOSAVE_DEBOUNCE_MS - 10);
    expect(d.store.saves).toBe(saves);
    await tick(20);
    expect(d.store.saves).toBe(saves + 1);
    await tick(COMPILE_DEBOUNCE_MS + 10 * 60_000 + 1_000);
    expect(d.compiler.runs.length).toBe(runs);
    expect(s.history.list()).toHaveLength(versions);
    expect(fileEvents).toBe(0);
    expect(historyEvents).toBe(0);
    await s.close();
  });

  it("unread: others' messages after this device's mark, never my own; the mark is kept by the store, not in the chat", async () => {
    const d = device(new MemoryRemoteStore());
    const s = await open(d);
    await tick(0);
    s.chat.post('mine');
    expect(s.chat.unread()).toBe(0);
    chatDoc(s).post(theirs('b1', Date.now() + 1, 'one'));
    chatDoc(s).post(theirs('b2', Date.now() + 2, 'two'));
    expect(s.chat.unread()).toBe(2);
    let calls = 0;
    s.chat.onChange(() => calls++);
    const sent: Uint8Array[] = [];
    chatDoc(s).onUpdate((u) => sent.push(u));
    const saves = d.store.saves;
    s.chat.markRead();
    expect(s.chat.unread()).toBe(0);
    expect(calls).toBe(1);
    expect(sent).toEqual([]);
    expect(d.store.saves).toBe(saves);
    await tick(0);
    expect(await d.store.readMark(s.id)).toEqual({ id: 'b2', at: Date.now() + 2 });
    chatDoc(s).post(theirs('b3', Date.now() + 3, 'three'));
    expect(s.chat.unread()).toBe(1);
    await tick(AUTOSAVE_DEBOUNCE_MS);
    await s.close();
    const again = await d.app.openProject(s.id);
    await tick(0);
    expect(again.chat.unread()).toBe(1);
    await again.close();
  });

  it('a message that arrives with the pane closed is unread also when it is dated before the mark, once, until the pane shows it (chat cx5, cx6)', async () => {
    const d = device(new MemoryRemoteStore());
    const s = await open(d);
    await tick(0);
    arrives(s, theirs('b2', Date.now() + 60_000, 'ahead'));
    s.chat.markRead();
    expect(s.chat.unread()).toBe(0);
    await tick(0);
    arrives(s, theirs('b0', Date.now() - 30_000, 'written offline'));
    expect(s.chat.unread()).toBe(1);
    arrives(s, theirs('b1', Date.now(), 'now'));
    expect(s.chat.unread()).toBe(2);
    arrives(s, theirs('b1', Date.now(), 'now'));
    arrives(s, theirs('b3', Date.now() + 61_000, 'after the mark'));
    expect(s.chat.unread()).toBe(3);
    s.chat.remove('b0');
    expect(s.chat.unread()).toBe(2);
    let calls = 0;
    s.chat.onChange(() => calls++);
    s.chat.markRead();
    expect(s.chat.unread()).toBe(0);
    expect(calls).toBe(1);
    s.chat.markRead();
    expect(calls).toBe(1);
    arrives(s, theirs('b4', Date.now() - 1, 'earlier still'));
    expect(s.chat.unread()).toBe(1);
    calls = 0;
    s.chat.markRead();
    expect(s.chat.unread()).toBe(0);
    expect(calls).toBe(1);
    await tick(0);
    expect(await d.store.readMark(s.id)).toEqual({ id: 'b3', at: Date.now() + 61_000 });
    await s.close();
  });

  it("a reply counts also when the reader's own clock was ahead of it (chat cx7)", async () => {
    const d = device(new MemoryRemoteStore());
    d.ports.now = () => Date.now() + 120_000;
    const s = await open(d);
    await tick(0);
    s.chat.post('a question');
    s.chat.markRead();
    await tick(1_000);
    arrives(s, theirs('b1', Date.now(), 'the answer'));
    expect(texts(s)).toEqual(['the answer', 'a question']);
    expect(s.chat.unread()).toBe(1);
    s.chat.markRead();
    expect(s.chat.unread()).toBe(0);
    arrives(s, theirs('a1', Date.now() - 1, 'from my other device', { id: 'ada@example.test', name: 'Ada Lovelace' }));
    expect(s.chat.unread()).toBe(0);
    await s.close();
  });

  it('a reply is placed after the message it answers also when that one was sent from a clock ahead of this device', async () => {
    const s = await open(device(new MemoryRemoteStore()));
    arrives(s, theirs('b1', Date.now() + 30_000, 'a question'));
    s.chat.post('the answer');
    s.chat.post('and one more');
    expect(texts(s)).toEqual(['a question', 'the answer', 'and one more']);
    expect(s.chat.messages().map((m) => m.at - Date.now())).toEqual([30_000, 30_001, 30_002]);
    await tick(60_000);
    s.chat.post('a minute later');
    expect(s.chat.messages().at(-1)?.at).toBe(Date.now());
    arrives(s, theirs('b2', Date.now() + CHAT_FUTURE_MS, 'at the limit'));
    s.chat.post('still shown');
    expect(texts(s).slice(-2).sort()).toEqual(['at the limit', 'still shown']);
    await s.close();
  });

  it('a tab whose copy lacks what another tab read does not take its own mark back (chat cx8)', async () => {
    const d = device(new MemoryRemoteStore());
    const s = await open(d);
    await tick(0);
    arrives(s, theirs('one', Date.now(), 'one'));
    s.chat.markRead();
    await tick(AUTOSAVE_DEBOUNCE_MS);
    await s.close();
    await d.store.setReadMark(s.id, { id: 'two', at: Date.now() + 5 });
    const again = await d.app.openProject(s.id);
    await tick(0);
    expect(again.chat.unread()).toBe(0);
    again.chat.markRead();
    arrives(again, theirs('two', Date.now() + 5, 'two'));
    expect(again.chat.unread()).toBe(0);
    arrives(again, theirs('three', Date.now() + 6, 'three'));
    expect(again.chat.unread()).toBe(1);
    await again.close();
  });

  it('a message that arrives before the stored mark was read counts when it is dated before that mark', async () => {
    const d = device(new MemoryRemoteStore());
    const s = await open(d);
    await tick(AUTOSAVE_DEBOUNCE_MS);
    await s.close();
    let answer = (_: { id: string; at: number } | null): void => {};
    d.store.readMark = () => new Promise((resolve) => (answer = resolve));
    const again = await d.app.openProject(s.id);
    arrives(again, theirs('early', Date.now() - 10, 'early'));
    arrives(again, theirs('later', Date.now() + 10, 'later'));
    expect(again.chat.unread()).toBe(0);
    answer({ id: 'mark', at: Date.now() });
    await tick(0);
    expect(again.chat.unread()).toBe(2);
    again.chat.markRead();
    expect(again.chat.unread()).toBe(0);
    await again.close();
  });

  it('what another tab read counts no more once the stored mark is read again; what came in late here still does (chat cx9)', async () => {
    const d = device(new MemoryRemoteStore());
    const s = await open(d);
    await tick(0);
    arrives(s, theirs('b1', Date.now(), 'one'));
    s.chat.markRead();
    await tick(0);
    arrives(s, theirs('late', Date.now() - 1, 'late'));
    arrives(s, theirs('b2', Date.now() + 2, 'two'));
    arrives(s, theirs('b3', Date.now() + 3, 'three'));
    expect(s.chat.unread()).toBe(3);
    await d.store.setReadMark(s.id, { id: 'b2', at: Date.now() + 2 });
    expect(s.chat.unread()).toBe(3);
    let calls = 0;
    s.chat.onChange(() => calls++);
    s.chat.rereadMark();
    await tick(0);
    expect(s.chat.unread()).toBe(2);
    expect(calls).toBe(1);
    s.chat.rereadMark();
    await tick(0);
    expect(calls).toBe(1);
    s.chat.markRead();
    expect(s.chat.unread()).toBe(0);
    d.store.readMark = () => Promise.reject(new Error('the database is gone'));
    s.chat.rereadMark();
    await tick(0);
    expect(s.chat.unread()).toBe(0);
    await s.close();
  });

  it('a message dated more than five minutes ahead is not shown until its time, and is kept', async () => {
    const s = await open(device(new MemoryRemoteStore()));
    chatDoc(s).post(theirs('future', Date.now() + CHAT_FUTURE_MS + 60_000, 'from the future'));
    chatDoc(s).post(theirs('now', Date.now(), 'now'));
    expect(texts(s)).toEqual(['now']);
    await tick(60_001);
    expect(texts(s)).toEqual(['now', 'from the future']);
    await s.close();
  });

  it('close(): no listener is called and nothing of the chat is left', async () => {
    const s = await open(device(new MemoryRemoteStore()));
    s.chat.post('x');
    let calls = 0;
    s.chat.onChange(() => calls++);
    const doc = chatDoc(s);
    await s.close();
    expect(doc.messages()).toEqual([]);
    doc.post(theirs('late', Date.now(), 'late'));
    expect(calls).toBe(0);
    expect(() => s.chat.post('after close')).toThrow('closed');
  });
});

describe('the chat in the project file and in a Drive merge', () => {
  it('goes into the file as .project/chat.bin; a chat-only change is uploaded; two devices merge their chats through Drive', async () => {
    const remote = new MemoryRemoteStore();
    const a = device(remote, ADA, 'a');
    const sa = await open(a);
    sa.chat.post('first, by Ada');
    await sa.linkToRemote();
    const remoteId = remote.files()[0]?.meta.remoteId ?? '';
    const file = await decodeProjectFile(a.ports, remote.file(remoteId)?.bytes ?? new Uint8Array());
    expect(file.chat).not.toBeNull();

    const b = device(remote, BOB, 'b');
    const sb = await b.app.openProject(await b.app.openRemoteProject(remoteId));
    sb.setAutoCompile(false);
    await tick(0);
    expect(texts(sb)).toEqual(['first, by Ada']);
    sb.chat.post('by Bob');
    await tick(1_000);
    sa.chat.post('second, by Ada');
    const uploads = remote.uploads;
    await tick(AUTOSAVE_DEBOUNCE_MS + UPLOAD_DEBOUNCE_MS + 1_000);
    expect(remote.uploads).toBeGreaterThan(uploads);
    await sa.syncNow();
    await sb.syncNow();
    await sa.syncNow();
    expect(texts(sa)).toEqual(['first, by Ada', 'by Bob', 'second, by Ada']);
    expect(sb.chat.messages()).toEqual(sa.chat.messages());
    sb.chat.remove(sa.chat.messages()[0]?.id ?? '');
    await sb.syncNow();
    await sa.syncNow();
    expect(texts(sa)).toEqual(['by Bob', 'second, by Ada']);
    const saved = (await decodeProjectFile(a.ports, remote.file(remoteId)?.bytes ?? new Uint8Array())).chat;
    expect(new TextDecoder().decode(saved ?? new Uint8Array())).not.toContain('first, by Ada');
    expect(sa.getSyncState().status).toBe('synced');
    await sa.close();
    await sb.close();
  });

  it('an edit of an edit made on a device whose clock is ahead is the text every copy ends with (chat cx10)', async () => {
    const remote = new MemoryRemoteStore();
    const laptop = device(remote, ADA, 'l');
    laptop.ports.now = () => Date.now() + 120_000;
    const onLaptop = await open(laptop);
    onLaptop.chat.post('first');
    const id = onLaptop.chat.messages()[0]?.id ?? '';
    await tick(60_000);
    onLaptop.chat.edit(id, 'second');
    expect(onLaptop.chat.messages()[0]?.editedAt).toBe(Date.now() + 120_000);
    await onLaptop.linkToRemote();
    const other = device(remote, ADA, 'o');
    const s = await other.app.openProject(await other.app.openRemoteProject(remote.files()[0]?.meta.remoteId ?? ''));
    s.setAutoCompile(false);
    await tick(0);
    expect(texts(s)).toEqual(['second']);
    await tick(60_000);
    s.chat.edit(id, 'third');
    await s.syncNow();
    await onLaptop.syncNow();
    expect(texts(s)).toEqual(['third']);
    expect(texts(onLaptop)).toEqual(['third']);
    await s.close();
    await onLaptop.close();
  });

  it('Review Focus 3: a file from before chat opens with an empty chat; an unreadable chat part opens empty and is kept byte for byte', async () => {
    const remote = new MemoryRemoteStore();
    const maker = device(remote);
    const doc = maker.ports.documents.create({ name: 'Old', mainFile: 'main.tex', engine: 'pdflatex' });
    doc.createText('main.tex', tex('Old.'));
    const old = remote.seed('Old.texproj', await encodeProjectFile(maker.ports, { state: doc.encode(), blobs: new Map(), access: null, chat: null }, 0));
    const newer = new TextEncoder().encode('{"kind":"openleaf-chat","format":2,"from the future":true}');
    const future = remote.seed('Future.texproj', await encodeProjectFile(maker.ports, { state: doc.encode(), blobs: new Map(), access: null, chat: newer }, 0));
    doc.destroy();

    const d = device(remote);
    const first = await d.app.openProject(await d.app.openRemoteProject(old.remoteId));
    first.setAutoCompile(false);
    expect(first.chat.messages()).toEqual([]);
    expect(first.chat.canPost()).toBe(true);
    await first.close();

    const second = await d.app.openProject(await d.app.openRemoteProject(future.remoteId));
    second.setAutoCompile(false);
    await tick(0);
    expect(second.chat.messages()).toEqual([]);
    expect(second.chat.canPost()).toBe(false);
    expect(() => second.chat.post('x')).toThrow(ChatError);
    (second.document as MemoryProjectDocument).setText('main.tex', tex('Changed by an older tab.'));
    await tick(AUTOSAVE_DEBOUNCE_MS + UPLOAD_DEBOUNCE_MS + 1_000);
    await second.syncNow();
    const bytes = remote.file(future.remoteId)?.bytes ?? new Uint8Array();
    const entries = new Map((await d.ports.archive.unzip(bytes)).map((e) => [e.path, e.bytes]));
    expect(new TextDecoder().decode(entries.get('main.tex'))).toBe(tex('Changed by an older tab.'));
    expect(entries.get(CHAT_PATH)).toEqual(newer);
    expect((await d.store.load(second.id))?.chat).toEqual(newer);
    await second.close();
  });
});
