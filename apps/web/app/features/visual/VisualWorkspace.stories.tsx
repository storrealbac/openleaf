import type { ProjectSession } from '@core/application';
import type { MathRenderer } from '@lib/editor';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import { fakeServices } from '../../composition/selftest';
import type { Services } from '../../composition/services';
import { useWorkspaceStore } from '../../state/workspace';
import { EditorSettingsStore } from '../editor-aids/settings';
import { STORY_NOW, storyDrive, withApp } from '../story-support';
import { Workspace } from '../workspace/Workspace';
import { MathLoading } from './math';

// The workspace in visual mode (M4h): the switch in the tab bar, the formatting toolbar, the
// text drawn with headings, bold, lists and formulas. MathJax is not loaded here: a stand-in
// renderer draws each formula as italic text (the real one is tested in libs/math and e2e 132).

const MAIN = String.raw`\documentclass{article}
\newcommand{\R}{\mathbb{R}}
\begin{document}
\section{Introduction}
Quokkas are \textbf{small} and \emph{curious}. See \cite{knuth84} and Section~\ref{sec:intro}.
\begin{itemize}
  \item They live on islands.
  \item They eat leaves.
\end{itemize}
For every $x \in \R$ we have
\[
  e^{i\pi} + 1 = 0
\]
\end{document}
`;

const BIB = String.raw`@book{knuth84,
  author = {Donald E. Knuth},
  title = {The TeXbook},
  year = {1984},
}
`;

const sampleUrl = new URL('../workspace/fixtures/sample.pdf', import.meta.url);

/** Draws a formula as its source in italic serif: enough to see where formulas are typeset. */
const standIn: MathRenderer = {
  render(tex, { display }) {
    const el = document.createElement(display ? 'div' : 'span');
    el.textContent = tex.trim();
    el.style.fontFamily = 'Georgia, serif';
    el.style.fontStyle = 'italic';
    el.dataset['standIn'] = 'true';
    return el;
  },
};

type Typesetter = 'stand-in' | 'loading' | 'failed';

function mathFor(kind: Typesetter): MathLoading {
  if (kind === 'loading') return new MathLoading(() => new Promise<MathRenderer>(() => undefined));
  if (kind === 'failed') return new MathLoading(() => Promise.reject(new Error('the typesetter could not be fetched')));
  return new MathLoading(() => Promise.resolve(standIn));
}

interface Loaded {
  services: Services;
  session: ProjectSession;
  editorSettings: EditorSettingsStore;
  math: MathLoading;
}

async function compiled(session: ProjectSession): Promise<void> {
  session.setAutoCompile(false);
  await new Promise<void>((resolve) => {
    const off = session.onCompileState((s) => {
      if (s.status !== 'done') return;
      off();
      resolve();
    });
    session.compileNow();
  });
}

/** A compiled project with main.tex and refs.bib, this device in visual mode. */
async function open(options: { math?: Typesetter; viewer?: boolean } = {}): Promise<Loaded> {
  const pdf = new Uint8Array(await (await fetch(sampleUrl)).arrayBuffer());
  const drive = options.viewer ? storyDrive() : undefined;
  const services = fakeServices({ runs: [{ kind: 'ok', pdf, ms: 412 }] }, () => STORY_NOW, drive);
  const id = await services.app.createProject('Notes on Quokkas');
  const session = await services.app.openProject(id);
  session.document.createText('main.tex', MAIN);
  session.document.createText('refs.bib', BIB);
  await compiled(session);
  if (drive) {
    // Shared with this account to read only: the next answer from Drive says so.
    await session.flush();
    await session.linkToRemote();
    const file = drive.remote.files()[0];
    if (file) drive.remote.setCanEdit(file.meta.remoteId, false);
    await session.syncNow();
  }
  useWorkspaceStore.getState().reset(null);
  const editorSettings = new EditorSettingsStore(null);
  editorSettings.set({ mode: 'visual', spellCheck: false });
  return { services, session, editorSettings, math: mathFor(options.math ?? 'stand-in') };
}

const meta = {
  title: 'App/Visual editing/Workspace',
  tags: ['feature'],
  parameters: { layout: 'fullscreen' },
  decorators: [withApp({ path: '/p/story' })],
  render: (_args, context) => {
    const { session, editorSettings, math } = context.loaded as Loaded;
    return <Workspace session={session} now={() => STORY_NOW} timeZone="UTC" testMarkDurationMs={Number.POSITIVE_INFINITY} editorSettingsStore={editorSettings} math={math} />;
  },
} satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

const shown = (doc: Document) => doc.querySelector<HTMLElement>('[data-editor-path]:not([hidden])');

async function drawn(canvasElement: HTMLElement): Promise<Document> {
  const doc = canvasElement.ownerDocument;
  await waitFor(() => expect(shown(doc)?.querySelector('.cm-ol-visual-heading')).not.toBeNull(), { timeout: 10_000 });
  await waitFor(() => expect(doc.querySelector('[data-slot="pdf-page"][data-page="1"][data-rendered]')).not.toBeNull(), { timeout: 10_000 });
  return doc;
}

/** Visual mode: a heading, bold and emphasised words, chips, a list, typeset formulas (stand-in); the toolbar above. */
export const Visual: Story = {
  loaders: [() => open()],
  play: async ({ canvasElement }) => {
    const doc = await drawn(canvasElement);
    const editor = shown(doc);
    await expect(editor?.querySelector('.cm-ol-visual-bold')).toHaveTextContent('small');
    await expect(editor?.querySelectorAll('.cm-ol-visual-itemMarker').length).toBe(2);
    await waitFor(() => expect(editor?.querySelectorAll('[data-stand-in]').length).toBe(2));
    await expect(doc.querySelector('[data-slot="editor-mode"] [data-mode="visual"]')).toHaveAttribute('aria-checked', 'true');
    await expect(doc.querySelector('[data-slot="format-toolbar"]')).not.toBeNull();
  },
};

/** Code mode, the default: the same text as source; the toolbar is there too. */
export const Code: Story = {
  loaders: [
    async () => {
      const loaded = await open();
      loaded.editorSettings.set({ mode: 'source' });
      return loaded;
    },
  ],
  play: async ({ canvasElement }) => {
    const doc = canvasElement.ownerDocument;
    await waitFor(() => expect(shown(doc)?.textContent).toContain('\\textbf{small}'), { timeout: 10_000 });
    await expect(shown(doc)?.querySelector('.cm-ol-visual-heading')).toBeNull();
    await expect(doc.querySelector('[data-slot="format-toolbar"]')).not.toBeNull();
  },
};

/** The cursor in the bold word (clicked): its source shows, and the toolbar shows Bold pressed. */
export const CursorInBold: Story = {
  loaders: [() => open()],
  play: async ({ canvasElement }) => {
    const doc = await drawn(canvasElement);
    if (!shown(doc)?.querySelector('.cm-ol-visual-bold')) throw new Error('no bold word');
    // A click with its place: the editor reads where the pointer is, and a click without
    // coordinates is a click at the page's corner, which is the start of the document.
    // Measured again on each try: on a slow machine (CI) the lines above can still move after
    // the first drawing (typeset formulas), and a click on the old place misses the word.
    await waitFor(
      async () => {
        const bold = shown(doc)?.querySelector<HTMLElement>('.cm-ol-visual-bold');
        if (bold) {
          const box = bold.getBoundingClientRect();
          const coords = { clientX: box.left + box.width / 2, clientY: box.top + box.height / 2 };
          await userEvent.pointer([{ target: bold, coords, keys: '[MouseLeft]' }]);
        }
        expect(shown(doc)?.textContent).toContain('\\textbf{small}');
      },
      { timeout: 10_000 },
    );
    await waitFor(() => expect(doc.querySelector('[data-slot="format-toolbar"] [data-command="bold"]')).toHaveAttribute('aria-pressed', 'true'));
  },
};

/** Switched from the tab bar: every LaTeX editor goes to code, in place. */
export const SwitchToCode: Story = {
  loaders: [() => open()],
  play: async ({ canvasElement }) => {
    const doc = await drawn(canvasElement);
    const code = doc.querySelector<HTMLElement>('[data-slot="editor-mode"] [data-mode="source"]');
    if (!code) throw new Error('no switch');
    await userEvent.click(code);
    await waitFor(() => expect(shown(doc)?.querySelector('.cm-ol-visual-heading')).toBeNull());
    await expect(code).toHaveAttribute('aria-checked', 'true');
  },
};

/** A .bib file in visual mode: it stays in code, the switch says why, and there is no toolbar. */
export const BibStaysCode: Story = {
  loaders: [() => open()],
  play: async ({ canvasElement }) => {
    const doc = await drawn(canvasElement);
    // Opened from the file tree (the only control titled with its path while it is not open).
    const row = doc.querySelector<HTMLElement>('button[title="refs.bib"]');
    if (!row) throw new Error('no refs.bib in the tree');
    await userEvent.click(row);
    await waitFor(() => expect(doc.querySelector('[data-editor-path="refs.bib"]:not([hidden])')).not.toBeNull(), { timeout: 10_000 });
    await expect(doc.querySelector('[data-slot="editor-mode"]')).toHaveAttribute('data-unavailable', 'true');
    await expect(doc.querySelector('[data-slot="format-toolbar"]')).toBeNull();
  },
};

/** A viewer in visual mode: everything drawn, the switch is there, the toolbar is not. */
export const Viewer: Story = {
  loaders: [() => open({ viewer: true })],
  play: async ({ canvasElement }) => {
    const doc = canvasElement.ownerDocument;
    await waitFor(() => expect(doc.querySelector('[data-slot="read-only"]')).not.toBeNull(), { timeout: 10_000 });
    await drawn(canvasElement);
    await expect(doc.querySelector('[data-slot="editor-mode"]')).not.toBeNull();
    await expect(doc.querySelector('[data-slot="format-toolbar"]')).toBeNull();
  },
};

/** MathJax still loading: formulas show their source, and a quiet note says so. */
export const MathLoadingNote: Story = {
  loaders: [() => open({ math: 'loading' })],
  play: async ({ canvasElement }) => {
    const doc = await drawn(canvasElement);
    await waitFor(() => expect(doc.querySelector('[data-slot="math-note"][data-kind="loading"]')).not.toBeNull(), { timeout: 5_000 });
  },
};

/** MathJax could not be loaded: formulas stay source; one note with "Try again". */
export const MathFailedNote: Story = {
  loaders: [() => open({ math: 'failed' })],
  play: async ({ canvasElement }) => {
    const doc = await drawn(canvasElement);
    await waitFor(() => expect(doc.querySelector('[data-slot="math-note"][data-kind="failed"]')).not.toBeNull(), { timeout: 5_000 });
    await expect(shown(doc)?.textContent).toContain('e^{i\\pi} + 1 = 0');
  },
};

/** The command palette offers the switch and the formatting commands. */
export const PaletteCommands: Story = {
  loaders: [() => open()],
  play: async ({ canvasElement }) => {
    await drawn(canvasElement);
    await userEvent.keyboard('{Control>}k{/Control}');
    const dialog = await within(canvasElement.ownerDocument.body).findByRole('dialog');
    await expect(dialog.querySelector('[data-action="editor-mode"]')).not.toBeNull();
    await expect(dialog.querySelector('[data-command="bold"]')).not.toBeNull();
    await expect(dialog.querySelector('[data-level="section"]')).not.toBeNull();
  },
};
