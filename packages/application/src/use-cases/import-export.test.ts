import { describe, expect, it, vi } from 'vitest';
import type { CompileState, Ports } from '../index';
import { ENGINE_REPLACED_MESSAGE, isEngineReplacedMessage } from '../index';
import type { ArchiveEntry } from '../ports/archive';
import {
  FakeArchive,
  FakeCompiler,
  FakeCrypto,
  MemoryProjectDocumentPort,
  MemoryProjectStore,
  sha256Hex,
  FakeAuth,
  FakeSharing,
  MemoryRelayHub,
  MemoryRemoteStore,
  FakeReferenceSource,
} from '../testing/index';
import { createApp } from './create-app';

const utf8 = (s: string) => new TextEncoder().encode(s);
const text = (b: Uint8Array | undefined) => (b ? new TextDecoder().decode(b) : '');
const LATIN1 = Uint8Array.from([0x63, 0x61, 0x66, 0xe9, 0x0a]);
const PNG = Uint8Array.from({ length: 2048 }, (_, i) => (i * 31 + 7) % 256);
const MAIN = '\\documentclass{article}\n\\begin{document}\n\\input{sec/a}\n\\end{document}\n';

function setup() {
  const store = new MemoryProjectStore();
  const archive = new FakeArchive();
  let n = 0;
  const ports: Ports = {
    compiler: new FakeCompiler(),
    store,
    documents: new MemoryProjectDocumentPort(),
    archive,
    crypto: new FakeCrypto(),
    auth: new FakeAuth(),
    remote: new MemoryRemoteStore(),
    newId: () => `id${++n}`,
    transport: new MemoryRelayHub({ relays: 0 }).transport(),
    sharing: new FakeSharing(),
    references: new FakeReferenceSource(),
    now: () => 1_000 + n,
  };
  return { ports, store, archive, app: createApp(ports) };
}

const byPath = (entries: readonly ArchiveEntry[]) =>
  new Map([...entries].sort((a, b) => (a.path < b.path ? -1 : 1)).map((e) => [e.path, e.bytes]));

describe('importZip', () => {
  it('uses planImport, stores binaries by sha256 and sets main file and engine', async () => {
    const { app, archive, store, ports } = setup();
    const zip = await archive.zip([
      { path: 'proj/main.tex', bytes: utf8(MAIN.replace('\\begin', '\\usepackage{fontspec}\n\\begin')) },
      { path: 'proj\\sec\\a.tex', bytes: utf8('Section A.\n') },
      { path: 'proj/fig.png', bytes: PNG },
      { path: 'proj/old.tex', bytes: LATIN1 },
      { path: '__MACOSX/proj/._main.tex', bytes: Uint8Array.from([0, 5, 22, 7]) },
      { path: 'proj/.DS_Store', bytes: Uint8Array.from([0, 0, 0, 1]) },
    ]);
    const { id, skipped } = await app.importZip('Imported', zip);
    expect([...skipped].sort()).toEqual(['__MACOSX/proj/._main.tex', 'proj/.DS_Store']);

    const stored = await store.load(id);
    expect(stored?.meta).toMatchObject({ id, name: 'Imported' });
    const doc = ports.documents.decode(stored?.state ?? new Uint8Array());
    expect(doc.getSettings()).toEqual({ name: 'Imported', mainFile: 'main.tex', engine: 'xelatex' });
    const files = doc.listFiles();
    expect([...files.keys()].sort()).toEqual(['fig.png', 'main.tex', 'old.tex', 'sec/a.tex']);
    expect(files.get('sec/a.tex')).toEqual({ kind: 'text', encoding: 'utf-8' });
    expect(files.get('fig.png')).toEqual({ kind: 'binary', hash: sha256Hex(PNG), size: PNG.length });
    expect(files.get('old.tex')).toEqual({ kind: 'text', encoding: 'windows-1252' });
    expect(doc.readText('old.tex')).toBe('café\n');
    expect([...(stored?.blobs.keys() ?? [])]).toEqual([sha256Hex(PNG)]);
    expect(stored?.blobs.get(sha256Hex(PNG))).toEqual(PNG);
    expect(stored?.meta.sizeBytes).toBeGreaterThanOrEqual(PNG.length);
  });

  it('imports a project with no main file, which then compiles to no-main-file', async () => {
    const { app, archive } = setup();
    const { id } = await app.importZip('Notes', await archive.zip([{ path: 'notes.tex', bytes: utf8('plain') }]));
    const session = await app.openProject(id);
    expect(session.document.getSettings().mainFile).toBe('');
    const states: string[] = [];
    session.onCompileState((s) => states.push(s.status === 'done' ? s.outcome : s.status));
    session.compileNow();
    await session.close();
    expect(states).toEqual(['no-main-file']);
  });

  it.each(['lualatex', 'luatex', 'luahbtex', 'lualatex-dev'])(
    'imports a project whose main file asks for %s: the request is stored, and it compiles with XeLaTeX with one note',
    async (program) => {
      const { app, archive, ports, store } = setup();
      const main = `% !TEX program = ${program}\n\\documentclass{article}\n\\begin{document}\nHello from Lua.\n\\end{document}\n`;
      const { id } = await app.importZip('Lua', await archive.zip([{ path: 'main.tex', bytes: utf8(main) }]));
      const stored = await store.load(id);
      const doc = ports.documents.decode(stored?.state ?? new Uint8Array());
      expect(doc.getSettings().engine).toBe('lualatex');

      const session = await app.openProject(id);
      const done: Extract<CompileState, { status: 'done' }>[] = [];
      session.onCompileState((s) => {
        if (s.status === 'done') done.push(s);
      });
      session.compileNow();
      await vi.waitFor(() => expect(done).toHaveLength(1));
      await session.close();
      const compiler = ports.compiler as FakeCompiler;
      expect(compiler.runs[0]?.tool).toBe('xelatex');
      expect(done[0]?.outcome).toBe('ok');
      expect(done[0]?.diagnostics.filter((d) => isEngineReplacedMessage(d.message))).toEqual([
        { severity: 'warning', file: null, line: null, message: ENGINE_REPLACED_MESSAGE },
      ]);
    },
  );

  it('keeps today\'s reading of a magic comment that names no engine: ignored', async () => {
    const { app, archive, ports, store } = setup();
    const main = '% !TEX program = context\n\\documentclass{article}\\begin{document}x\\end{document}';
    const { id } = await app.importZip('Other', await archive.zip([{ path: 'main.tex', bytes: utf8(main) }]));
    const doc = ports.documents.decode((await store.load(id))?.state ?? new Uint8Array());
    expect(doc.getSettings().engine).toBe('pdflatex');
  });
});

describe('exportZip', () => {
  it('import, export, import gives the same paths and bytes', async () => {
    const { app, archive } = setup();
    const original: ArchiveEntry[] = [
      { path: 'main.tex', bytes: utf8(MAIN) },
      { path: 'sec/a.tex', bytes: utf8('Ünïcödé text, 你好.\r\nCRLF kept.\n') },
      { path: 'refs.bib', bytes: utf8('@book{k, title={T}}\n') },
      { path: 'fig.png', bytes: PNG },
      { path: 'old.tex', bytes: LATIN1 },
      { path: 'bom.tex', bytes: Uint8Array.from([0xef, 0xbb, 0xbf, 0x41]) },
      { path: 'empty.png', bytes: new Uint8Array() },
    ];
    const first = await app.importZip('Round', await archive.zip(original));
    const exported = await (await app.openProject(first.id)).exportZip();
    const entries = await archive.unzip(exported);
    expect(byPath(entries)).toEqual(byPath(original));

    const second = await app.importZip('Round 2', exported);
    const again = await archive.unzip(await (await app.openProject(second.id)).exportZip());
    expect(byPath(again)).toEqual(byPath(original));
  });

  it('holds no chat (M4i): the export is the project files only', async () => {
    const { app, archive } = setup();
    const { id } = await app.importZip('Chatty', await archive.zip([{ path: 'main.tex', bytes: utf8(MAIN) }]));
    const session = await app.openProject(id);
    session.chat.post('a chat message XYZZY');
    expect(session.chat.messages()).toHaveLength(1);
    const entries = await archive.unzip(await session.exportZip());
    expect(entries.map((e) => e.path)).toEqual(['main.tex']);
    for (const e of entries) expect(text(e.bytes)).not.toContain('XYZZY');
    await session.close();
  });

  it('adds a latexmkrc when the engine is not pdfLaTeX and the project has none', async () => {
    const { app, archive } = setup();
    const main = '\\documentclass{article}\n\\usepackage{fontspec}\n\\begin{document}x\\end{document}\n';
    const { id } = await app.importZip('Xe', await archive.zip([{ path: 'main.tex', bytes: utf8(main) }]));
    const entries = byPath(await archive.unzip(await (await app.openProject(id)).exportZip()));
    expect([...entries.keys()]).toEqual(['latexmkrc', 'main.tex']);
    expect(text(entries.get('latexmkrc'))).toContain('$pdf_mode = 5;');

    // Importing the export again keeps the engine, even without the fontspec hint.
    const plain = '\\documentclass{article}\\begin{document}x\\end{document}';
    const rc = entries.get('latexmkrc') ?? new Uint8Array();
    const { id: id2 } = await app.importZip('Xe2', await archive.zip([{ path: 'main.tex', bytes: utf8(plain) }, { path: 'latexmkrc', bytes: rc }]));
    const s2 = await app.openProject(id2);
    expect(s2.document.getSettings().engine).toBe('xelatex');
  });

  it('follows an engine changed after import', async () => {
    const { app, archive } = setup();
    const id = await app.createProject('Xe');
    const session = await app.openProject(id);
    session.document.setSettings({ engine: 'xelatex' });
    const entries = byPath(await archive.unzip(await session.exportZip()));
    expect(text(entries.get('latexmkrc'))).toContain('$pdf_mode = 5;');
    await session.close();
  });

  it('exports a project that asks for LuaLaTeX as it is compiled: with XeLaTeX', async () => {
    const { app, archive } = setup();
    const id = await app.createProject('Lua');
    const session = await app.openProject(id);
    session.document.setSettings({ engine: 'lualatex' });
    const entries = byPath(await archive.unzip(await session.exportZip()));
    expect(text(entries.get('latexmkrc'))).toContain('$pdf_mode = 5;');
    expect(session.document.getSettings().engine).toBe('lualatex');
    await session.close();
  });

  it('keeps the project\'s own latexmkrc and adds none for pdfLaTeX', async () => {
    const { app, archive } = setup();
    const own = utf8('$pdf_mode = 4; # mine\n');
    const { id } = await app.importZip(
      'Own',
      await archive.zip([{ path: 'main.tex', bytes: utf8(MAIN) }, { path: 'sec/a.tex', bytes: utf8('a') }, { path: '.latexmkrc', bytes: own }]),
    );
    const entries = byPath(await archive.unzip(await (await app.openProject(id)).exportZip()));
    expect([...entries.keys()].sort()).toEqual(['.latexmkrc', 'main.tex', 'sec/a.tex']);
    expect(entries.get('.latexmkrc')).toEqual(own);

    const pdf = await app.createProject('Pdf');
    const plain = byPath(await archive.unzip(await (await app.openProject(pdf)).exportZip()));
    expect([...plain.keys()]).toEqual(['main.tex']);
  });

  it('writes an edited windows-1252 file back in windows-1252', async () => {
    const { app, archive } = setup();
    const { id } = await app.importZip('Latin', await archive.zip([{ path: 'main.tex', bytes: utf8(MAIN) }, { path: 'old.tex', bytes: LATIN1 }]));
    const session = await app.openProject(id);
    session.document.createText('old.tex', 'café crème\n', 'windows-1252');
    const entries = byPath(await archive.unzip(await session.exportZip()));
    expect([...(entries.get('old.tex') ?? [])]).toEqual([0x63, 0x61, 0x66, 0xe9, 0x20, 0x63, 0x72, 0xe8, 0x6d, 0x65, 0x0a]);
    await session.close();
  });

  it('exports a binary added in the session byte for byte', async () => {
    const { app, archive } = setup();
    const session = await app.openProject(await app.createProject('Bin'));
    await session.addBinary('figs/photo.jpg', PNG);
    const entries = byPath(await archive.unzip(await session.exportZip()));
    expect(entries.get('figs/photo.jpg')).toEqual(PNG);
    await session.close();
  });
});
