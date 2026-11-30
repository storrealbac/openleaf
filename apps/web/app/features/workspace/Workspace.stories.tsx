import type { CompileState, PdfBox, ProjectLocate, ProjectSession } from '@core/application';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import type { ScriptedCompilerOptions, ScriptedRun } from '../../composition/fakes';
import { fakeServices } from '../../composition/selftest';
import type { Services } from '../../composition/services';
import { useWorkspaceStore } from '../../state/workspace';
import { EditorSettingsStore } from '../editor-aids/settings';
import { STORY_NOW, storyDrive, withApp } from '../story-support';
import { Workspace } from './Workspace';

const MAIN = String.raw`\documentclass{article}
\usepackage{amsmath}
\title{Notes on Quokkas}
\author{Ada Marlow}
\begin{document}
\maketitle

\section{Introduction}
Quokkas live on Rottnest Island.
\input{chapters/habitat}

\section{Results}
\begin{equation}
  e^{i\pi} + 1 = 0
\end{equation}
\end{document}
`;

const sampleUrl = new URL('./fixtures/sample.pdf', import.meta.url);

async function samplePdf(): Promise<Uint8Array> {
  return new Uint8Array(await (await fetch(sampleUrl)).arrayBuffer());
}

type Wanted = (s: CompileState) => boolean;

/** A project in a fake app, opened, compiled with the script until `wanted` holds. */
async function openWith(
  script: (pdf: Uint8Array) => ScriptedCompilerOptions,
  wanted: Wanted,
  edit?: (session: ProjectSession) => void,
  files: Record<string, string> = { 'main.tex': MAIN, 'chapters/habitat.tex': 'They are mostly nocturnal.\n' },
): Promise<{ services: Services; session: ProjectSession }> {
  const pdf = await samplePdf();
  const services = fakeServices(script(pdf), () => STORY_NOW);
  const id = await services.app.createProject('Notes on Quokkas');
  const session = await services.app.openProject(id);
  const main = files['main.tex'];
  if (main === undefined) session.document.remove('main.tex');
  for (const [path, text] of Object.entries(files)) session.document.createText(path, text);
  session.setAutoCompile(false);
  await new Promise<void>((resolve) => {
    const off = session.onCompileState((s) => {
      if (!wanted(s)) return;
      off();
      resolve();
    });
    session.compileNow();
  });
  if (edit) {
    await new Promise<void>((resolve) => {
      const off = session.onCompileState((s) => {
        if (s.status !== 'done') return;
        off();
        resolve();
      });
      edit(session);
      session.compileNow();
    });
  }
  useWorkspaceStore.getState().reset(null);
  return { services, session };
}

/**
 * A compiled project saved to a fake Google Drive, then brought to a Drive state:
 * synced; the token expired and an upload asked for one; the Drive file deleted.
 */
async function openInDrive(state: 'synced' | 'needs-sign-in' | 'remote-gone' | 'viewer'): Promise<{ services: Services; session: ProjectSession }> {
  const pdf = await samplePdf();
  const drive = storyDrive();
  const services = fakeServices({ runs: [ok(pdf)] }, () => STORY_NOW, drive);
  const id = await services.app.createProject('Notes on Quokkas');
  const session = await services.app.openProject(id);
  session.document.createText('main.tex', MAIN);
  session.document.createText('chapters/habitat.tex', 'They are mostly nocturnal.\n');
  session.setAutoCompile(false);
  await new Promise<void>((resolve) => {
    const off = session.onCompileState((s) => {
      if (s.status !== 'done') return;
      off();
      resolve();
    });
    session.compileNow();
  });
  await session.flush();
  await session.linkToRemote();
  if (state === 'needs-sign-in') {
    drive.auth.expire();
    session.document.createText('chapters/habitat.tex', 'They are mostly nocturnal, and curious.\n');
    await session.flush();
    await session.syncNow();
  } else if (state === 'viewer') {
    // The file is now shared with this account to read only: the next answer from Drive says so.
    const file = drive.remote.files()[0];
    if (file) drive.remote.setCanEdit(file.meta.remoteId, false);
    await session.syncNow();
  } else if (state === 'remote-gone') {
    const file = drive.remote.files()[0];
    if (file) drive.remote.removeBehind(file.meta.remoteId);
    await session.syncNow();
  } else {
    await session.syncNow();
  }
  useWorkspaceStore.getState().reset(null);
  return { services, session };
}

/** Editor settings kept in memory for one story's session: the defaults, and nothing read from or written to this browser. */
const storyStores = new WeakMap<ProjectSession, EditorSettingsStore>();
function storyStore(session: ProjectSession): EditorSettingsStore {
  let store = storyStores.get(session);
  if (!store) {
    store = new EditorSettingsStore(null);
    storyStores.set(session, store);
  }
  return store;
}

const ok = (pdf: Uint8Array): ScriptedRun => ({ kind: 'ok', pdf, ms: 412 });
const done = (outcome: string): Wanted => (s) => s.status === 'done' && s.outcome === outcome;

const meta = {
  title: 'App/Workspace',
  tags: ['feature'],
  parameters: { layout: 'fullscreen' },
  decorators: [withApp({ path: '/p/story' })],
  render: (_args, context) => {
    const { session, editorSettings } = context.loaded as { session: ProjectSession; editorSettings?: EditorSettingsStore };
    // Located marks and "nothing found" notes are held, so a screenshot never catches one going.
    // Editor settings: the story's own (never this browser's), the defaults unless the story sets some.
    return (
      <Workspace
        session={session}
        now={() => STORY_NOW}
        timeZone="UTC"
        testMarkDurationMs={Number.POSITIVE_INFINITY}
        testNoticeMs={Number.POSITIVE_INFINITY}
        editorSettingsStore={editorSettings ?? storyStore(session)}
      />
    );
  },
} satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

async function pageDrawn(canvasElement: HTMLElement) {
  await waitFor(() => expect(canvasElement.ownerDocument.querySelector('[data-slot="pdf-page"][data-page="1"][data-rendered]')).not.toBeNull(), { timeout: 10_000 });
}

/** First visit: the engine is downloading. */
export const FirstRunDownloading: Story = {
  loaders: [() => openWith(() => ({ warmUp: { loadedBytes: 9_800_000, totalBytes: 24_900_000 }, hangWarmUp: true, runs: [] }), (s) => s.status === 'loading-engine')],
};

/** Compiled: the PDF is shown, the status says up to date. */
export const UpToDate: Story = {
  loaders: [() => openWith((pdf) => ({ runs: [ok(pdf)] }), done('ok'))],
  play: async ({ canvasElement }) => {
    await pageDrawn(canvasElement);
  },
};

/** A LaTeX error after a good compile: the last good PDF stays, marked stale; the log is open. */
export const LatexErrorStalePdf: Story = {
  loaders: [
    () =>
      openWith(
        (pdf) => ({ runs: [ok(pdf), ok(pdf), { kind: 'latex-error', line: 9, message: 'Undefined control sequence.' }] }),
        done('ok'),
        (session) => session.document.createText('main.tex', MAIN.replace('Quokkas live', '\\foo Quokkas live')),
      ),
  ],
  play: async ({ canvasElement }) => {
    const doc = canvasElement.ownerDocument;
    await waitFor(() => expect(doc.querySelector('[data-slot="pdf-banner"]')).not.toBeNull(), { timeout: 5000 });
    await userEvent.click(doc.querySelector<HTMLElement>('[data-slot="compile-status"]') ?? canvasElement);
    await waitFor(() => expect(doc.querySelector('[data-slot="compile-log"] ul')).not.toBeNull(), { timeout: 5000 });
    await pageDrawn(canvasElement);
  },
};

/**
 * A project saved when Openleaf offered LuaLaTeX: it compiles with XeLaTeX, the engine select shows XeLaTeX, and the log
 * (opened here) says once, as a warning, why.
 */
export const AsksForLuaLatex: Story = {
  loaders: [
    () =>
      openWith(
        (pdf) => ({ runs: [ok(pdf), ok(pdf)] }),
        done('ok'),
        (session) => session.document.setSettings({ engine: 'lualatex' }),
      ),
  ],
  play: async ({ canvasElement }) => {
    const doc = canvasElement.ownerDocument;
    // Engine names are the same in every language; the note is translated, so it is found by its place.
    await waitFor(() => expect(within(canvasElement).getAllByRole('combobox').some((c) => c.textContent?.trim() === 'XeLaTeX')).toBe(true));
    await userEvent.click(doc.querySelector<HTMLElement>('[data-slot="compile-status"]') ?? canvasElement);
    await waitFor(() => expect(doc.querySelectorAll('[data-slot="compile-log"] ul li')).toHaveLength(1), { timeout: 5000 });
    await pageDrawn(canvasElement);
  },
};

/** No .tex file has \documentclass. */
export const NoMainFile: Story = {
  loaders: [() => openWith((pdf) => ({ runs: [ok(pdf)] }), done('no-main-file'), undefined, { 'notes.tex': 'Just some notes, no document class.\n' })],
};

/** A TeX Live file could not be downloaded: network error with a retry. */
export const NetworkError: Story = {
  loaders: [() => openWith(() => ({ runs: [{ kind: 'network-error' }] }), done('network-error'))],
};

/** The command palette (Ctrl+K). */
export const CommandPaletteOpen: Story = {
  loaders: [() => openWith((pdf) => ({ runs: [ok(pdf)] }), done('ok'))],
  play: async ({ canvasElement }) => {
    await pageDrawn(canvasElement);
    await userEvent.keyboard('{Control>}k{/Control}');
    await expect(await within(canvasElement.ownerDocument.body).findByRole('dialog')).toBeVisible();
  },
};

/** The History control: the history takes the place of the editor and the PDF. */
export const HistoryOpen: Story = {
  loaders: [
    () =>
      openWith((pdf) => ({ runs: [ok(pdf)] }), done('ok'), (session) => {
        session.history.create('Before the results');
        session.document.createText('main.tex', MAIN.replace('Quokkas live', 'Quokkas mostly live'));
      }),
  ],
  play: async ({ canvasElement }) => {
    await pageDrawn(canvasElement);
    const doc = canvasElement.ownerDocument;
    const open = doc.querySelector<HTMLElement>('[data-slot="history-open"]');
    if (!open) throw new Error('no History control');
    await userEvent.click(open);
    await waitFor(() => expect(doc.querySelector('[data-slot="history"]')).not.toBeNull());
    await expect(open).toHaveAttribute('aria-pressed', 'true');
    await expect(doc.querySelector('[data-slot="workspace-panes"]')).not.toBeVisible();
  },
};

const syncShows = (status: string) => async ({ canvasElement }: { canvasElement: HTMLElement }) => {
  await waitFor(() => expect(canvasElement.ownerDocument.querySelector('[data-slot="save-state"]')?.getAttribute('data-sync')).toBe(status), { timeout: 5000 });
  await pageDrawn(canvasElement);
};

/** A project saved to Google Drive and in step with it. */
export const DriveSynced: Story = {
  loaders: [() => openInDrive('synced')],
  play: syncShows('synced'),
};

/** The sign-in ended: the status and the banner ask to sign in; editing goes on. */
export const DriveNeedsSignIn: Story = {
  loaders: [() => openInDrive('needs-sign-in')],
  play: syncShows('needs-sign-in'),
};

/** The Drive file was deleted: the banner offers to save it as a new file. */
export const DriveFileGone: Story = {
  loaders: [() => openInDrive('remote-gone')],
  play: syncShows('error'),
};

/** Shared with this account as a viewer: the editor is read-only and says so; no file, engine or name can be changed. */
export const Viewer: Story = {
  loaders: [() => openInDrive('viewer')],
  play: async ({ canvasElement }) => {
    await waitFor(() => expect(canvasElement.ownerDocument.querySelector('[data-slot="read-only"]')).not.toBeNull(), { timeout: 5000 });
    await pageDrawn(canvasElement);
  },
};

// ---------------------------------------------------------------------------------------
// Compile tools (M4d). The scripted compiler writes no SyncTeX data, so the stories that
// find a place give the session a stand-in locate (the rest of the session is the real one).

/** A paragraph near the top of the sample's first page, in PDF points from the bottom left. */
const BOX: PdfBox = { page: 1, x: 72, y: 560, width: 468, height: 64 };

type Answers = { toPdf: PdfBox | null; toSource: { path: string; line: number; column: number | null } | null };

function withLocate(session: ProjectSession, answers: Answers): ProjectSession {
  const locate: ProjectLocate = { available: () => true, onChange: () => () => undefined, toPdf: () => answers.toPdf, toSource: () => answers.toSource };
  return new Proxy(session, {
    get(target, key) {
      if (key === 'locate') return locate;
      const value: unknown = Reflect.get(target, key, target);
      return typeof value === 'function' ? (value as (...a: unknown[]) => unknown).bind(target) : value;
    },
  });
}

async function located(answers: Answers): Promise<{ services: Services; session: ProjectSession }> {
  const { services, session } = await openWith((pdf) => ({ runs: [ok(pdf)] }), done('ok'));
  return { services, session: withLocate(session, answers) };
}

/** Puts the cursor in the visible editor's line holding `text` and presses "show in PDF" (Ctrl+Alt+Enter). */
async function showInPdfFrom(canvasElement: HTMLElement, text: string) {
  const doc = canvasElement.ownerDocument;
  let line: HTMLElement | undefined;
  await waitFor(() => {
    line = [...doc.querySelectorAll<HTMLElement>('[data-editor-path]:not([hidden]) .cm-line')].find((l) => l.textContent?.includes(text));
    expect(line).toBeDefined();
  });
  if (!line) return;
  await userEvent.click(line);
  await userEvent.keyboard('{Control>}{Alt>}{Enter}{/Alt}{/Control}');
}

/** TeX went on past an error and wrote a new PDF: it is shown, not greyed, and says it has errors. */
export const PdfWithErrors: Story = {
  loaders: [
    () =>
      openWith(
        (pdf) => ({ runs: [ok(pdf), ok(pdf), { kind: 'latex-error', line: 9, message: 'Undefined control sequence.', pdf }] }),
        done('ok'),
        (session) => session.document.createText('main.tex', MAIN.replace('Quokkas live', '\\foo Quokkas live')),
      ),
  ],
  play: async ({ canvasElement }) => {
    const doc = canvasElement.ownerDocument;
    await waitFor(() => expect(doc.querySelector('[data-slot="pdf-banner"][data-kind="errors"]')).not.toBeNull(), { timeout: 5000 });
    await expect(doc.querySelector('[data-stale]')).toBeNull();
    await pageDrawn(canvasElement);
  },
};

/** Draft mode on (this device): said above the PDF, and the compile options control shows it is changed. */
export const DraftMode: Story = {
  loaders: [() => openWith((pdf) => ({ runs: [ok(pdf)] }), done('ok'), (session) => session.setCompileChoices({ draft: true }))],
  play: async ({ canvasElement }) => {
    const doc = canvasElement.ownerDocument;
    await waitFor(() => expect(doc.querySelector('[data-slot="compile-choices-note"] [data-choice="draft"]')).not.toBeNull(), { timeout: 5000 });
    await expect(doc.querySelector('[data-slot="compile-choices"]')).toHaveAttribute('data-draft', 'true');
    await pageDrawn(canvasElement);
  },
};

/** "Show in PDF" from a line of main.tex: the PDF shows the box ringed; the focus stays in the editor. */
export const ShownInPdf: Story = {
  loaders: [() => located({ toPdf: BOX, toSource: null })],
  play: async ({ canvasElement }) => {
    await pageDrawn(canvasElement);
    await showInPdfFrom(canvasElement, 'Quokkas live');
    const doc = canvasElement.ownerDocument;
    await waitFor(() => expect(doc.querySelector('[data-slot="pdf-highlight"]')).not.toBeNull());
    await expect(doc.activeElement?.closest('[data-editor-path]')).not.toBeNull();
  },
};

/** A double click in the PDF on text from chapters/habitat.tex: that file opens with the line ringed and the cursor on it. */
export const ShownInSource: Story = {
  loaders: [() => located({ toPdf: null, toSource: { path: 'chapters/habitat.tex', line: 1, column: 5 } })],
  play: async ({ canvasElement }) => {
    await pageDrawn(canvasElement);
    const doc = canvasElement.ownerDocument;
    const page = doc.querySelector<HTMLElement>('[data-slot="pdf-page"][data-page="1"]');
    if (!page) throw new Error('no page');
    await userEvent.dblClick(page);
    await waitFor(() => expect(doc.querySelector('[data-editor-path="chapters/habitat.tex"]:not([hidden]) .cm-revealedLine')).not.toBeNull(), { timeout: 5000 });
  },
};

/** "Show in PDF" on a line that set nothing (the preamble): a quiet note at the foot of the editor. */
export const NothingInPdfForThisLine: Story = {
  loaders: [() => located({ toPdf: null, toSource: null })],
  play: async ({ canvasElement }) => {
    await pageDrawn(canvasElement);
    await showInPdfFrom(canvasElement, 'usepackage');
    await waitFor(() => expect(canvasElement.ownerDocument.querySelector('[data-slot="locate-notice"][data-kind="nothing-in-pdf"]')).not.toBeNull());
  },
};

/** A jump before any location data exists (here the engine wrote none): the note says to wait for the compile. */
export const JumpBeforeDataIsRead: Story = {
  loaders: [() => openWith((pdf) => ({ runs: [ok(pdf)] }), done('ok'))],
  play: async ({ canvasElement }) => {
    await pageDrawn(canvasElement);
    await showInPdfFrom(canvasElement, 'Quokkas live');
    await waitFor(() => expect(canvasElement.ownerDocument.querySelector('[data-slot="locate-notice"][data-kind="not-ready"]')).not.toBeNull());
  },
};

/** The word count, opened from the More menu. */
export const WordCountOpen: Story = {
  loaders: [() => openWith((pdf) => ({ runs: [ok(pdf)] }), done('ok'))],
  play: async ({ canvasElement }) => {
    await pageDrawn(canvasElement);
    const doc = canvasElement.ownerDocument;
    const more = doc.querySelector<HTMLElement>('[data-slot="more-menu"]');
    if (!more) throw new Error('no More menu');
    await userEvent.click(more);
    await waitFor(() => expect(doc.querySelector('[data-action="word-count"]')).not.toBeNull());
    const item = doc.querySelector<HTMLElement>('[data-action="word-count"]');
    if (item) await userEvent.click(item);
    await waitFor(() => expect(doc.querySelector('[data-slot="word-count"]')).not.toBeNull());
    await expect(await within(doc.body).findByRole('dialog')).toBeVisible();
  },
};

// ---------------------------------------------------------------------------------------
// Editor aids (M4e): the symbol palette below the editor, and the editor settings.

async function withSettings(patch: Parameters<EditorSettingsStore['set']>[0]): Promise<{ services: Services; session: ProjectSession; editorSettings: EditorSettingsStore }> {
  const opened = await openWith((pdf) => ({ runs: [ok(pdf)] }), done('ok'));
  const editorSettings = new EditorSettingsStore(null);
  editorSettings.set(patch);
  return { ...opened, editorSettings };
}

async function clickSlot(canvasElement: HTMLElement, slot: string): Promise<HTMLElement> {
  const doc = canvasElement.ownerDocument;
  let el: HTMLElement | null = null;
  await waitFor(() => {
    el = doc.querySelector<HTMLElement>(`[data-slot="${slot}"]`);
    expect(el).not.toBeNull();
  });
  if (!el) throw new Error(`no ${slot}`);
  await userEvent.click(el);
  return el;
}

/** The symbol palette, opened from its control above the editor: the search field has the focus. */
export const SymbolPaletteOpen: Story = {
  loaders: [() => openWith((pdf) => ({ runs: [ok(pdf)] }), done('ok'))],
  play: async ({ canvasElement }) => {
    await pageDrawn(canvasElement);
    const toggle = await clickSlot(canvasElement, 'symbols-open');
    await expect(toggle).toHaveAttribute('aria-pressed', 'true');
    const doc = canvasElement.ownerDocument;
    await waitFor(() => expect(doc.activeElement?.getAttribute('data-slot')).toBe('symbol-search'));
  },
};

/** A symbol clicked in the palette goes in at the editor's cursor, and the editor has the focus again. */
export const SymbolInserted: Story = {
  loaders: [() => openWith((pdf) => ({ runs: [ok(pdf)] }), done('ok'))],
  play: async ({ canvasElement }) => {
    await pageDrawn(canvasElement);
    const doc = canvasElement.ownerDocument;
    await clickSlot(canvasElement, 'symbols-open');
    let alpha: HTMLElement | null = null;
    await waitFor(() => {
      alpha = doc.querySelector<HTMLElement>('[data-symbol="alpha"]');
      expect(alpha).not.toBeNull();
    });
    if (!alpha) throw new Error('no alpha');
    await userEvent.click(alpha);
    await waitFor(() => expect(doc.querySelector('[data-editor-path]:not([hidden]) .cm-content')?.textContent).toContain('\\alpha'));
    await waitFor(() => expect(doc.activeElement?.closest('[data-editor-path]')).not.toBeNull());
  },
};

/** The editor settings in Emacs mode, opened from their control above the editor: the shortcuts Emacs keeps are listed. */
export const EditorSettingsEmacs: Story = {
  loaders: [() => withSettings({ keyBindings: 'emacs' })],
  play: async ({ canvasElement }) => {
    await pageDrawn(canvasElement);
    await clickSlot(canvasElement, 'editor-settings-open');
    const dialog = await within(canvasElement.ownerDocument.body).findByRole('dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog.querySelector('[data-slot="key-binding-collisions"]')).toHaveAttribute('data-count', '4');
  },
};

/** A large font and no wrapping, from this device's settings. */
export const LargeFontNoWrapping: Story = {
  loaders: [() => withSettings({ fontSize: 20, lineWrapping: false })],
  play: async ({ canvasElement }) => {
    await pageDrawn(canvasElement);
    const doc = canvasElement.ownerDocument;
    await waitFor(() => {
      const content = doc.querySelector<HTMLElement>('[data-editor-path]:not([hidden]) .cm-content');
      expect(content && getComputedStyle(content).fontSize).toBe('20px');
      expect(content?.classList.contains('cm-lineWrapping')).toBe(false);
    });
  },
};
