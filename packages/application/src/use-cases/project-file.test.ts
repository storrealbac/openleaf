import { describe, expect, it } from 'vitest';
import type { Ports } from '../index';
import type { ArchiveEntry } from '../shared/ports/archive';
import {
  FakeArchive,
  FakeAuth,
  FakeSharing,
  MemoryRelayHub,
  FakeCompiler,
  FakeCrypto,
  MemoryProjectDocumentPort,
  MemoryProjectStore,
  MemoryRemoteStore,
  sha256Hex,
  FakeReferenceSource,
} from '../testing/index';
import { createApp } from './create-app';
import {
  ACCESS_PATH,
  BLOBS_DIR,
  CHAT_PATH,
  DOCUMENT_PATH,
  MANIFEST_PATH,
  NewerFormatError,
  NotAProjectFileError,
  decodeProjectFile,
  encodeProjectFile,
} from '../shared/project-storage/project-file';
import { inMemoryPorts } from '../testing/in-memory-ports';

const utf8 = (s: string) => new TextEncoder().encode(s);
const text = (b: Uint8Array | undefined) => (b ? new TextDecoder().decode(b) : '');
const bytesOf = (length: number, seed: number) => Uint8Array.from({ length }, (_, i) => (i * seed + 7) % 256);

const MAIN = '\\documentclass{article}\n\\begin{document}\nCaf\u00e9.\n\\end{document}\n';
/** "café\n" in windows-1252. */
const LATIN1 = Uint8Array.from([0x63, 0x61, 0x66, 0xe9, 0x0a]);

function filePorts() {
  return { archive: new FakeArchive(), documents: new MemoryProjectDocumentPort() };
}

/**
 * A project with a UTF-8 and a Latin-1 text, a current binary, a binary only
 * a labelled version uses, one only an unlabelled version uses, and a blob
 * nothing uses.
 */
function sample() {
  const ports = filePorts();
  const doc = ports.documents.create({ name: 'Paper', mainFile: 'main.tex', engine: 'pdflatex' });
  doc.createText('main.tex', MAIN);
  doc.createText('old.tex', 'caf\u00e9\n', 'windows-1252');
  const fig = bytesOf(300, 31);
  const figHash = sha256Hex(fig);
  doc.setBinary('img/fig.png', figHash, fig.length);

  const kept = bytesOf(200, 17);
  const keptHash = sha256Hex(kept);
  doc.setBinary('kept.png', keptHash, kept.length);
  doc.createVersion(1_000, 'draft 1');
  doc.remove('kept.png');

  const unlabelled = bytesOf(150, 13);
  const unlabelledHash = sha256Hex(unlabelled);
  doc.setBinary('auto.png', unlabelledHash, unlabelled.length);
  doc.createVersion(2_000);
  doc.remove('auto.png');

  const stray = bytesOf(100, 11);
  const strayHash = sha256Hex(stray);

  const blobs = new Map([
    [figHash, fig],
    [keptHash, kept],
    [unlabelledHash, unlabelled],
    [strayHash, stray],
  ]);
  return { ports, doc, blobs, fig, figHash, kept, keptHash, unlabelledHash, strayHash };
}

const byPath = (entries: readonly ArchiveEntry[]) => new Map(entries.map((e) => [e.path, e.bytes]));

describe('the project file', () => {
  it('encode then decode gives the same document state and the referenced blobs', async () => {
    const s = sample();
    const state = s.doc.encode();
    const bytes = await encodeProjectFile(s.ports, { state, blobs: s.blobs, access: null, chat: null }, 5_000);
    const out = await decodeProjectFile(s.ports, bytes);
    expect(out.state).toEqual(state);
    expect(new Map(out.blobs)).toEqual(
      new Map([
        [s.figHash, s.fig],
        [s.keptHash, s.kept],
      ]),
    );
    const again = s.ports.documents.decode(out.state);
    expect(again.readText('old.tex')).toBe('caf\u00e9\n');
    expect(again.listVersions().map((v) => v.label)).toEqual(['draft 1', null]);
  });

  it('holds each current file at its path with its exact bytes, a Latin-1 file included, and the manifest', async () => {
    const s = sample();
    const state = s.doc.encode();
    const entries = byPath(await s.ports.archive.unzip(await encodeProjectFile(s.ports, { state, blobs: s.blobs, access: null, chat: null }, 5_000)));
    const plain = [...entries.keys()].filter((p) => !p.startsWith('.project/')).sort();
    expect(plain).toEqual(['img/fig.png', 'main.tex', 'old.tex']);
    expect(entries.get('main.tex')).toEqual(utf8(MAIN));
    expect(entries.get('old.tex')).toEqual(LATIN1);
    expect(entries.get('img/fig.png')).toEqual(s.fig);
    expect(entries.get(DOCUMENT_PATH)).toEqual(state);
    expect(JSON.parse(text(entries.get(MANIFEST_PATH)))).toEqual({
      format: 1,
      name: 'Paper',
      mainFile: 'main.tex',
      engine: 'pdflatex',
      savedAt: 5_000,
    });
  });

  it('keeps a blob only a labelled version uses under .project/blobs/, and does not repeat current binaries there', async () => {
    const s = sample();
    const entries = byPath(await s.ports.archive.unzip(await encodeProjectFile(s.ports, { state: s.doc.encode(), blobs: s.blobs, access: null, chat: null }, 0)));
    const blobPaths = [...entries.keys()].filter((p) => p.startsWith(BLOBS_DIR));
    expect(blobPaths).toEqual([`${BLOBS_DIR}${s.keptHash}`]);
    expect(entries.get(`${BLOBS_DIR}${s.keptHash}`)).toEqual(s.kept);
  });

  it('leaves out a blob that no file and no labelled version uses', async () => {
    const s = sample();
    const entries = await s.ports.archive.unzip(await encodeProjectFile(s.ports, { state: s.doc.encode(), blobs: s.blobs, access: null, chat: null }, 0));
    for (const hash of [s.strayHash, s.unlabelledHash]) {
      expect(entries.some((e) => e.path.includes(hash))).toBe(false);
      const content = s.blobs.get(hash);
      expect(entries.some((e) => content !== undefined && e.bytes.length === content.length && e.bytes.every((b, i) => b === content[i]))).toBe(false);
    }
  });

  it('adds nothing beside the project\'s own files: no latexmkrc, even for XeLaTeX', async () => {
    const ports = filePorts();
    const doc = ports.documents.create({ name: 'X', mainFile: 'main.tex', engine: 'xelatex' });
    doc.createText('main.tex', MAIN);
    const state = doc.encode();
    const bytes = await encodeProjectFile(ports, { state, blobs: new Map(), access: null, chat: null }, 0);
    const paths = (await ports.archive.unzip(bytes)).map((e) => e.path).sort();
    expect(paths).toEqual([DOCUMENT_PATH, MANIFEST_PATH, 'main.tex'].sort());
    expect((await decodeProjectFile(ports, bytes)).state).toEqual(state);
  });

  it('refuses to encode when a current binary has no content', async () => {
    const s = sample();
    const blobs = new Map(s.blobs);
    blobs.delete(s.figHash);
    await expect(encodeProjectFile(s.ports, { state: s.doc.encode(), blobs, access: null, chat: null }, 0)).rejects.toThrow('img/fig.png');
  });
});

describe('the access list in the project file', () => {
  const KEY = (c: string) => c.repeat(42) + 'A';
  const access = {
    roomId: 'r'.repeat(32),
    roomKey: KEY('k'),
    epoch: 2,
    editors: [{ publicKey: KEY('e'), email: 'ada@example.test', addedAt: 10 }],
    removed: [{ publicKey: KEY('x'), at: 5 }],
  };

  it('is written to .project/access.json and read back', async () => {
    const s = sample();
    const bytes = await encodeProjectFile(s.ports, { state: s.doc.encode(), blobs: s.blobs, access, chat: null }, 0);
    const entries = byPath(await s.ports.archive.unzip(bytes));
    expect(JSON.parse(text(entries.get(ACCESS_PATH)))).toEqual(access);
    expect((await decodeProjectFile(s.ports, bytes)).access).toEqual(access);
  });

  it('is absent when sharing is off, and an absent file reads as null', async () => {
    const s = sample();
    const bytes = await encodeProjectFile(s.ports, { state: s.doc.encode(), blobs: s.blobs, access: null, chat: null }, 0);
    expect(byPath(await s.ports.archive.unzip(bytes)).has(ACCESS_PATH)).toBe(false);
    expect((await decodeProjectFile(s.ports, bytes)).access).toBeNull();
  });

  it('a malformed access.json makes the file not a project file', async () => {
    const s = sample();
    const entries = await s.ports.archive.unzip(await encodeProjectFile(s.ports, { state: s.doc.encode(), blobs: s.blobs, access: null, chat: null }, 0));
    for (const bad of ['not json', '{}', JSON.stringify({ ...access, epoch: 0 }), JSON.stringify({ ...access, extra: 1 })]) {
      const zip = await s.ports.archive.zip([...entries, { path: ACCESS_PATH, bytes: utf8(bad) }]);
      await expect(decodeProjectFile(s.ports, zip)).rejects.toBeInstanceOf(NotAProjectFileError);
    }
  });
});

describe('the chat part (M4i)', () => {
  it('is written to .project/chat.bin byte for byte and read back as it is', async () => {
    const s = sample();
    const chat = bytesOf(500, 7);
    const bytes = await encodeProjectFile(s.ports, { state: s.doc.encode(), blobs: s.blobs, access: null, chat }, 0);
    expect(byPath(await s.ports.archive.unzip(bytes)).get(CHAT_PATH)).toEqual(chat);
    const out = await decodeProjectFile(s.ports, bytes);
    expect(out.chat).toEqual(chat);
    // The chat is not a project file, and the document is unchanged by it.
    expect(out.state).toEqual(s.doc.encode());
  });

  it('a file saved before chat existed has no chat part and reads as null; null writes none', async () => {
    const s = sample();
    const bytes = await encodeProjectFile(s.ports, { state: s.doc.encode(), blobs: s.blobs, access: null, chat: null }, 0);
    expect(byPath(await s.ports.archive.unzip(bytes)).has(CHAT_PATH)).toBe(false);
    expect((await decodeProjectFile(s.ports, bytes)).chat).toBeNull();
  });

  it('a chat part the reader cannot interpret is returned unchanged, never refused', async () => {
    const { ports, entries } = await validEntries();
    const future = utf8('{"chat format": 9, "something": "newer"}');
    const out = await decodeProjectFile(ports, await ports.archive.zip([...entries, { path: CHAT_PATH, bytes: future }]));
    expect(out.chat).toEqual(future);
  });

  it('another unknown .project/ entry is ignored by the reader (and so not written again)', async () => {
    const { ports, entries } = await validEntries();
    const out = await decodeProjectFile(ports, await ports.archive.zip([...entries, { path: '.project/unknown.bin', bytes: utf8('x') }]));
    expect(out.chat).toBeNull();
    const again = byPath(await ports.archive.unzip(await encodeProjectFile(ports, out, 0)));
    expect(again.has('.project/unknown.bin')).toBe(false);
  });
});

async function validEntries() {
  const s = sample();
  const bytes = await encodeProjectFile(s.ports, { state: s.doc.encode(), blobs: s.blobs, access: null, chat: null }, 0);
  return { ports: s.ports, entries: await s.ports.archive.unzip(bytes) };
}

describe('refusals', () => {
  it('a plain zip gives NotAProjectFileError', async () => {
    const ports = filePorts();
    const zip = await ports.archive.zip([{ path: 'main.tex', bytes: utf8(MAIN) }]);
    await expect(decodeProjectFile(ports, zip)).rejects.toBeInstanceOf(NotAProjectFileError);
  });

  it('bytes that are not a zip give NotAProjectFileError', async () => {
    await expect(decodeProjectFile(filePorts(), utf8('not a zip at all'))).rejects.toBeInstanceOf(NotAProjectFileError);
  });

  it('"format": 2 gives NewerFormatError', async () => {
    const { ports, entries } = await validEntries();
    const manifest = { format: 2, name: 'Paper', mainFile: 'main.tex', engine: 'pdflatex', savedAt: 0 };
    const changed = entries.map((e) => (e.path === MANIFEST_PATH ? { path: e.path, bytes: utf8(JSON.stringify(manifest)) } : e));
    const error = await decodeProjectFile(ports, await ports.archive.zip(changed)).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(NewerFormatError);
    expect(error).not.toBeInstanceOf(NotAProjectFileError);
  });

  it('a newer format is refused even when its document does not decode here', async () => {
    const { ports, entries } = await validEntries();
    const changed = entries.map((e) => {
      if (e.path === MANIFEST_PATH) return { path: e.path, bytes: utf8('{"format": 7}') };
      if (e.path === DOCUMENT_PATH) return { path: e.path, bytes: utf8('a state of the future') };
      return e;
    });
    await expect(decodeProjectFile(ports, await ports.archive.zip(changed))).rejects.toBeInstanceOf(NewerFormatError);
  });

  it('a corrupt document.bin gives NotAProjectFileError', async () => {
    const { ports, entries } = await validEntries();
    const changed = entries.map((e) => (e.path === DOCUMENT_PATH ? { path: e.path, bytes: utf8('{"v": 2, "files": [') } : e));
    await expect(decodeProjectFile(ports, await ports.archive.zip(changed))).rejects.toBeInstanceOf(NotAProjectFileError);
  });

  it('a missing or broken manifest gives NotAProjectFileError', async () => {
    const { ports, entries } = await validEntries();
    const without = entries.filter((e) => e.path !== MANIFEST_PATH);
    await expect(decodeProjectFile(ports, await ports.archive.zip(without))).rejects.toBeInstanceOf(NotAProjectFileError);
    const broken = entries.map((e) => (e.path === MANIFEST_PATH ? { path: e.path, bytes: utf8('{"format": "one"}') } : e));
    await expect(decodeProjectFile(ports, await ports.archive.zip(broken))).rejects.toBeInstanceOf(NotAProjectFileError);
  });

  it('a project file missing a current binary\'s content gives NotAProjectFileError', async () => {
    const { ports, entries } = await validEntries();
    const without = entries.filter((e) => e.path !== 'img/fig.png');
    await expect(decodeProjectFile(ports, await ports.archive.zip(without))).rejects.toBeInstanceOf(NotAProjectFileError);
  });

  it('none of them becomes a project when opened from the remote store', async () => {
    const { entries } = await validEntries();
    const archive = new FakeArchive();
    const remote = new MemoryRemoteStore();
    const store = new MemoryProjectStore();
    let n = 0;
    const ports: Ports = {
      ...inMemoryPorts(),
      compiler: new FakeCompiler(),
      store,
      documents: new MemoryProjectDocumentPort(),
      archive,
      crypto: new FakeCrypto(),
      auth: new FakeAuth(),
      remote,
      newId: () => `id${++n}`,
      transport: new MemoryRelayHub({ relays: 0 }).transport(),
      sharing: new FakeSharing(),
      references: new FakeReferenceSource(),
      now: () => 1_000,
    };
    const app = createApp(ports);
    const swap = (path: string, bytes: Uint8Array) => archive.zip(entries.map((e) => (e.path === path ? { path, bytes } : e)));
    const cases: [string, Uint8Array, new (...args: never[]) => Error][] = [
      ['plain.texproj', await archive.zip([{ path: 'main.tex', bytes: utf8(MAIN) }]), NotAProjectFileError],
      ['newer.texproj', await swap(MANIFEST_PATH, utf8('{"format": 2}')), NewerFormatError],
      ['corrupt.texproj', await swap(DOCUMENT_PATH, utf8('garbage')), NotAProjectFileError],
      ['junk.texproj', utf8('junk'), NotAProjectFileError],
    ];
    for (const [name, bytes, errorClass] of cases) {
      const meta = remote.seed(name, bytes);
      await expect(app.openRemoteProject(meta.remoteId)).rejects.toBeInstanceOf(errorClass);
    }
    expect(await app.listProjects()).toEqual([]);
    expect(store.saves).toBe(0);
    expect(n).toBe(0);
  });
});
