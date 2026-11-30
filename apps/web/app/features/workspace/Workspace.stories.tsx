import type { CompileState, ProjectSession } from '@core/application';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import type { ScriptedCompilerOptions, ScriptedRun } from '../../composition/fakes';
import { fakeServices } from '../../composition/selftest';
import type { Services } from '../../composition/services';
import { useWorkspaceStore } from '../../state/workspace';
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

const ok = (pdf: Uint8Array): ScriptedRun => ({ kind: 'ok', pdf, ms: 412 });
const done = (outcome: string): Wanted => (s) => s.status === 'done' && s.outcome === outcome;

const meta = {
  title: 'App/Workspace',
  tags: ['feature'],
  parameters: { layout: 'fullscreen' },
  decorators: [withApp({ path: '/p/story' })],
  render: (_args, context) => {
    const { session } = context.loaded as { session: ProjectSession };
    return <Workspace session={session} now={() => STORY_NOW} timeZone="UTC" />;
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
