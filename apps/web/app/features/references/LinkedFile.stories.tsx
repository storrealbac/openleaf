import type { ProjectSession } from '@core/application';
import { FAKE_REFERENCE_COLLECTIONS, FAKE_REFERENCE_KEYS, FAKE_REFERENCE_LIBRARIES, FakeReferenceSource } from '@core/application/fakes';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import { fakeServices } from '../../composition/selftest';
import type { Services } from '../../composition/services';
import { useWorkspaceStore } from '../../state/workspace';
import { STORY_NOW, withApp } from '../story-support';
import { Workspace } from '../workspace/Workspace';

const MAIN = String.raw`\documentclass{article}
\begin{document}
Engines, as Lovelace wrote \cite{lovelace1843}.
\bibliographystyle{plain}
\bibliography{references}
\end{document}
`;

const sampleUrl = new URL('../workspace/fixtures/sample.pdf', import.meta.url);

/**
 * A compiled project in a fake app whose Zotero account is connected (the fake
 * source, no key in the story's text: the fake's own fixture key), with
 * references.bib linked to the Thesis collection when `linked`.
 */
async function project(linked: boolean): Promise<{ services: Services; session: ProjectSession }> {
  const pdf = new Uint8Array(await (await fetch(sampleUrl)).arrayBuffer());
  const references = new FakeReferenceSource();
  await references.connect(FAKE_REFERENCE_KEYS.good, { remember: false });
  const services = fakeServices({ runs: [{ kind: 'ok', pdf, ms: 412 }] }, () => STORY_NOW, undefined, references);
  const id = await services.app.createProject('Notes on engines');
  const session = await services.app.openProject(id);
  session.document.createText('main.tex', MAIN);
  session.setAutoCompile(false);
  if (linked) {
    await session.references.link(
      'references.bib',
      { libraryId: FAKE_REFERENCE_LIBRARIES.user, collectionId: FAKE_REFERENCE_COLLECTIONS.thesis, format: 'bibtex' },
      { library: 'Ada Lovelace', collection: 'Thesis' },
    );
  }
  await new Promise<void>((resolve) => {
    const off = session.onCompileState((s) => {
      if (s.status !== 'done') return;
      off();
      resolve();
    });
    session.compileNow();
  });
  useWorkspaceStore.getState().reset(null);
  return { services, session };
}

const meta = {
  title: 'App/Linked file in the workspace',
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

async function pageDrawn(doc: Document) {
  await waitFor(() => expect(doc.querySelector('[data-slot="pdf-page"][data-page="1"][data-rendered]')).not.toBeNull(), { timeout: 10_000 });
}

/** The linked file opened: marked in the tree, the bar above it, and its editor read-only. */
export const LinkedFileOpen: Story = {
  loaders: [() => project(true)],
  play: async ({ canvasElement }) => {
    const doc = canvasElement.ownerDocument;
    await pageDrawn(doc);
    const row = doc.querySelector<HTMLElement>('button[title="references.bib"]');
    if (!row) throw new Error('no references.bib in the tree');
    await expect(row.querySelector('[data-slot="linked-mark"]')).not.toBeNull();
    await userEvent.click(row);
    const bar = await within(doc.body).findByRole('region', { name: /Zotero/ });
    await expect(bar).toHaveAttribute('data-path', 'references.bib');
    await waitFor(() => expect(doc.querySelector('[data-editor-path="references.bib"] .cm-content')).toHaveAttribute('aria-readonly', 'true'));
    // The editor takes the focus (a click in the tree focuses the file); then no blinking caret in the screenshot.
    await waitFor(() => expect(doc.activeElement?.closest('[data-editor-path="references.bib"]')).not.toBeNull());
    (doc.activeElement as HTMLElement | null)?.blur();
  },
};

/**
 * "New file from Zotero", end to end on the fakes: the button beside the other
 * new-file controls, a collection chosen, the fetch, the result, and the file
 * opened under its bar.
 */
export const NewFileFromZotero: Story = {
  loaders: [() => project(false)],
  play: async ({ canvasElement }) => {
    const doc = canvasElement.ownerDocument;
    const body = within(doc.body);
    await pageDrawn(doc);
    const open = doc.querySelector<HTMLElement>('[data-slot="new-from-zotero"]');
    if (!open) throw new Error('no New file from Zotero control');
    await userEvent.click(open);
    const dialog = await body.findByRole('dialog');
    await expect(dialog).toHaveAttribute('data-stage', 'choose');
    await waitFor(() => expect(dialog.querySelector('[data-slot="zotero-collection"]')).not.toBeNull());
    const collection = dialog.querySelector<HTMLElement>('[data-slot="zotero-collection"]');
    if (!collection) throw new Error('no collection select');
    await userEvent.click(collection);
    const options = await body.findAllByRole('option');
    // The whole library, then Reading list, Thesis, Chapter 2 (under Thesis).
    await expect(options).toHaveLength(4);
    const thesis = options[2];
    if (!thesis) throw new Error('no Thesis option');
    await userEvent.click(thesis);
    const fetch = dialog.querySelector<HTMLElement>('[data-slot="zotero-fetch"]');
    if (!fetch) throw new Error('no Fetch control');
    await userEvent.click(fetch);
    await waitFor(() => expect(dialog).toHaveAttribute('data-stage', 'done'));
    await expect(dialog.querySelector('[data-slot="zotero-done"]')).toHaveAttribute('data-entries', '4');
  },
};
