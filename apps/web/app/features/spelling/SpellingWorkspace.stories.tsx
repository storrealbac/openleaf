import type { ProjectSession, SpellCheckPort } from '@core/application';
import { FakeSpellCheck, MemoryPersonalWords } from '@core/application/fakes';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, waitFor, within } from 'storybook/test';
import { fakeServices } from '../../composition/selftest';
import type { Services } from '../../composition/services';
import { useWorkspaceStore } from '../../state/workspace';
import { EditorSettingsStore } from '../editor-aids/settings';
import { STORY_NOW, withApp } from '../story-support';
import { Workspace } from '../workspace/Workspace';

// The workspace with spell check on (M4f): misspellings marked in the editor, the menu on one,
// and the quiet notes at the foot of the editor while a dictionary loads and when spell check
// is unavailable. FakeSpellCheck stands in for the Hunspell worker: its word list holds every
// word of the text but the two misspellings.

const MAIN = String.raw`\documentclass{article}
\begin{document}
\section{Introduction}
Quokkas live on Rottnest Island, where teh visitors photograph them.
They are mostly nocturnal and recieve water from the plants they eat.
See Section~\ref{sec:habitatt} and \cite{knuth84}.
\end{document}
`;

const WORDS = ['Introduction', 'Quokkas', 'live', 'on', 'Rottnest', 'Island', 'where', 'visitors', 'photograph', 'them', 'They', 'are', 'mostly', 'nocturnal', 'receive', 'water', 'from', 'plants', 'they', 'eat', 'See', 'Section'];

const sampleUrl = new URL('../workspace/fixtures/sample.pdf', import.meta.url);

/** A loading that never ends, 38% of the dictionary so far. */
const loadingForever: SpellCheckPort = {
  open(_language, opts) {
    opts?.onProgress?.({ loaded: 425_000, total: 1_118_194 });
    return new Promise(() => undefined);
  },
};

async function open(spellCheck: SpellCheckPort): Promise<{ services: Services; session: ProjectSession; editorSettings: EditorSettingsStore }> {
  const pdf = new Uint8Array(await (await fetch(sampleUrl)).arrayBuffer());
  const services = fakeServices({ runs: [{ kind: 'ok', pdf, ms: 412 }] }, () => STORY_NOW, undefined, undefined, {
    spellCheck,
    personalWords: new MemoryPersonalWords(),
    spellLanguage: 'en-US',
  });
  const id = await services.app.createProject('Notes on Quokkas');
  const session = await services.app.openProject(id);
  session.document.createText('main.tex', MAIN);
  session.setAutoCompile(false);
  await new Promise<void>((resolve) => {
    const off = session.onCompileState((s) => {
      if (s.status !== 'done') return;
      off();
      resolve();
    });
    session.compileNow();
  });
  useWorkspaceStore.getState().reset(null);
  // The story's own editor settings: the defaults (spell check on), nothing read from this browser.
  return { services, session, editorSettings: new EditorSettingsStore(null) };
}

const meta = {
  title: 'App/Workspace spell check',
  tags: ['feature'],
  parameters: { layout: 'fullscreen' },
  decorators: [withApp({ path: '/p/story' })],
  render: (_args, context) => {
    const { session, editorSettings } = context.loaded as { session: ProjectSession; editorSettings: EditorSettingsStore };
    return <Workspace session={session} now={() => STORY_NOW} timeZone="UTC" editorSettingsStore={editorSettings} />;
  },
} satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

const marks = (doc: Document) => doc.querySelectorAll<HTMLElement>('[data-editor-path="main.tex"] .cm-spellingError');

async function marked(canvasElement: HTMLElement): Promise<Document> {
  const doc = canvasElement.ownerDocument;
  await waitFor(() => expect(marks(doc)).toHaveLength(2), { timeout: 10_000 });
  await waitFor(() => expect(doc.querySelector('[data-slot="pdf-page"][data-page="1"][data-rendered]')).not.toBeNull(), { timeout: 10_000 });
  return doc;
}

/** Two misspellings in the running text are marked; the label and the citation key beside them are not. */
export const Marks: Story = {
  loaders: [() => open(new FakeSpellCheck({ words: { 'en-US': WORDS } }))],
  play: async ({ canvasElement }) => {
    const doc = await marked(canvasElement);
    await expect([...marks(doc)].map((m) => m.textContent)).toEqual(['teh', 'recieve']);
  },
};

/** The menu on a misspelling, opened with the context menu: the suggestions, then "Add to my words". */
export const MenuOpen: Story = {
  parameters: { a11y: { context: { exclude: ['[data-base-ui-focus-guard]'] } } },
  loaders: [() => open(new FakeSpellCheck({ words: { 'en-US': WORDS } }))],
  play: async ({ canvasElement }) => {
    const doc = await marked(canvasElement);
    const mark = [...marks(doc)].find((m) => m.textContent === 'teh');
    if (!mark) throw new Error('no mark on teh');
    const box = mark.getBoundingClientRect();
    const at = { bubbles: true, cancelable: true, button: 2, clientX: box.left + box.width / 2, clientY: box.top + box.height / 2 };
    mark.dispatchEvent(new MouseEvent('mousedown', at));
    mark.dispatchEvent(new MouseEvent('contextmenu', at));
    const menu = await within(doc.body).findByRole('menu');
    await waitFor(() => expect(within(menu).getByRole('menuitem', { name: 'the' })).toBeVisible());
  },
};

/** The dictionary is still loading: a small note at the foot of the editor, nothing marked. */
export const LoadingNote: Story = {
  loaders: [() => open(loadingForever)],
  play: async ({ canvasElement }) => {
    const doc = canvasElement.ownerDocument;
    await waitFor(() => expect(doc.querySelector('[data-slot="spellcheck-note"][data-kind="loading"]')).not.toBeNull(), { timeout: 10_000 });
    await expect(marks(doc)).toHaveLength(0);
  },
};

/** Spell check could not be loaded: one quiet note with "Try again"; the editor works as before. */
export const UnavailableNote: Story = {
  loaders: [
    () => {
      const engine = new FakeSpellCheck();
      engine.unavailable = true;
      return open(engine);
    },
  ],
  play: async ({ canvasElement }) => {
    const doc = canvasElement.ownerDocument;
    await waitFor(() => expect(doc.querySelectorAll('[data-slot="spellcheck-note"][data-kind="unavailable"]')).toHaveLength(1), { timeout: 10_000 });
    await expect(marks(doc)).toHaveLength(0);
  },
};
