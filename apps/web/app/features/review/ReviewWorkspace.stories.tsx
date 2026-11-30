import type { ProjectSession } from '@core/application';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, userEvent, waitFor } from 'storybook/test';
import { fakeServices } from '../../composition/selftest';
import type { Services } from '../../composition/services';
import { useWorkspaceStore } from '../../state/workspace';
import { STORY_ACCOUNT, STORY_NOW, storyDrive, withApp } from '../story-support';
import { Workspace } from '../workspace/Workspace';

const HOUR = 3_600_000;
const GRACE = 'Grace Okonkwo-Lindqvist';
const MAIN = String.raw`\documentclass{article}
\begin{document}
\section{Habitat}
Quokkas live on Rottnest Island, off the coast of the state of Western Australia.
They are mostly nocturnal and rest in the shade by day.
\input{chapters/diet}
\end{document}
`;
const DIET = 'They eat leaves, grasses and bark.\n';

const sampleUrl = new URL('../workspace/fixtures/sample.pdf', import.meta.url);

/**
 * A compiled project in a fake Google Drive, signed in as Ada, with two comments
 * and a suggestion in main.tex and one comment in the chapter; `viewer` makes
 * this account a viewer of it; `tracking` turns the project's switch on.
 */
async function open(options: { tracking?: boolean; viewer?: boolean; resolved?: boolean } = {}): Promise<{ services: Services; session: ProjectSession }> {
  const pdf = new Uint8Array(await (await fetch(sampleUrl)).arrayBuffer());
  const drive = storyDrive();
  const services = fakeServices({ runs: [{ kind: 'ok', pdf, ms: 412 }] }, () => STORY_NOW, drive);
  const session = await services.app.openProject(await services.app.createProject('Notes on Quokkas'));
  session.setAutoCompile(false);
  const doc = session.document;
  doc.createText('main.tex', MAIN);
  doc.createText('chapters/diet.tex', DIET);
  const at = (path: string, phrase: string) => {
    const from = doc.readText(path).indexOf(phrase);
    return { from, to: from + phrase.length };
  };
  doc.review.startThread('main.tex', at('main.tex', 'Rottnest Island'), STORY_ACCOUNT.name, STORY_NOW - 2 * HOUR, 'Should we say how far off the coast?');
  doc.review.startThread('main.tex', at('main.tex', 'mostly nocturnal'), GRACE, STORY_NOW - HOUR, 'Crepuscular is the usual word.');
  doc.review.record('main.tex', { from: at('main.tex', 'the state of ').from, removed: '', inserted: 'the state of ' }, GRACE, STORY_NOW - 30 * 60_000);
  doc.review.startThread('chapters/diet.tex', at('chapters/diet.tex', 'bark'), GRACE, STORY_NOW - 3 * HOUR, 'Bark? Source?');
  if (options.resolved) {
    const done = doc.review.startThread('main.tex', at('main.tex', 'rest in the shade'), GRACE, STORY_NOW - 4 * HOUR, 'Under shrubs, mostly.');
    doc.review.setResolved(done.id, true);
  }
  if (options.tracking) doc.review.setTracking(true);
  await new Promise<void>((resolve) => {
    const off = session.onCompileState((s) => {
      if (s.status !== 'done') return;
      off();
      resolve();
    });
    session.compileNow();
  });
  if (options.viewer) {
    await session.flush();
    await session.linkToRemote();
    const file = drive.remote.files()[0];
    if (file) drive.remote.setCanEdit(file.meta.remoteId, false);
    await session.syncNow();
  }
  useWorkspaceStore.getState().reset(null);
  return { services, session };
}

const meta = {
  title: 'App/Review in the workspace',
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

const q = (el: HTMLElement, selector: string) => el.ownerDocument.querySelector<HTMLElement>(selector);

/** The editor drew the review marks and the PDF its first page (so screenshots are stable). */
async function editorReady(el: HTMLElement) {
  await waitFor(() => expect(q(el, '[data-editor-path="main.tex"]:not([hidden]) .cm-review-insert')).not.toBeNull(), { timeout: 10_000 });
  await waitFor(() => expect(q(el, '[data-slot="pdf-page"][data-page="1"][data-rendered]')).not.toBeNull(), { timeout: 10_000 });
}

/** The Review control opens the panel beside the editor; the file tree counts each file's open items. */
export const PanelBesideEditor: Story = {
  loaders: [() => open()],
  play: async ({ canvasElement }) => {
    await editorReady(canvasElement);
    await expect(q(canvasElement, '[data-slot="review-count"]')).not.toBeNull();
    const toggle = q(canvasElement, '[data-slot="review-open"]');
    if (!toggle) throw new Error('no Review control');
    await userEvent.click(toggle);
    await waitFor(() => expect(q(canvasElement, '[data-slot="review-panel"]')).not.toBeNull());
    await expect(toggle).toHaveAttribute('aria-pressed', 'true');
    await waitFor(() => expect(q(canvasElement, '#review-heading')).toHaveFocus());
    // Selecting the suggestion in the panel marks it in the editor; the focus stays in the panel.
    const item = q(canvasElement, '[data-slot="review-change"] [data-review-select]');
    if (!item) throw new Error('no suggestion in the panel');
    await userEvent.click(item);
    await waitFor(() => expect(q(canvasElement, '.cm-review-insert.cm-review-active')).not.toBeNull());
    await expect(item).toHaveFocus();
  },
};

/** Track changes on: said in words above the editor, with the control that turns it off. */
export const TrackChangesOn: Story = {
  loaders: [() => open({ tracking: true })],
  play: async ({ canvasElement }) => {
    await editorReady(canvasElement);
    await expect(q(canvasElement, '[data-slot="tracking-indicator"]')).not.toBeNull();
    await expect(q(canvasElement, '[data-slot="tracking-turn-off"]')).not.toBeNull();
  },
};

/** A viewer: the indicator without the control, and the panel with nothing that changes anything. */
export const Viewer: Story = {
  loaders: [() => open({ tracking: true, viewer: true })],
  play: async ({ canvasElement }) => {
    await waitFor(() => expect(q(canvasElement, '[data-slot="read-only"]')).not.toBeNull(), { timeout: 5000 });
    await editorReady(canvasElement);
    await expect(q(canvasElement, '[data-slot="tracking-turn-off"]')).toBeNull();
    const toggle = q(canvasElement, '[data-slot="review-open"]');
    if (!toggle) throw new Error('no Review control');
    await userEvent.click(toggle);
    await waitFor(() => expect(q(canvasElement, '[data-slot="review-read-only"]')).not.toBeNull());
    await expect(q(canvasElement, '[data-slot="review-accept"]')).toBeNull();
  },
};

/** Reopening a thread from the folded Resolved list draws its mark again in the editor, with no edit. */
export const ReopenDrawsMark: Story = {
  loaders: [() => open({ resolved: true })],
  play: async ({ canvasElement }) => {
    await editorReady(canvasElement);
    const markOf = (id: string) => [...canvasElement.ownerDocument.querySelectorAll<HTMLElement>('[data-editor-path="main.tex"] [data-review-ids]')].filter((el) => (el.dataset['reviewIds'] ?? '').split(' ').includes(id));
    const toggle = q(canvasElement, '[data-slot="review-open"]');
    if (!toggle) throw new Error('no Review control');
    await userEvent.click(toggle);
    const fold = await waitFor(() => {
      const el = q(canvasElement, '[data-slot="review-resolved-toggle"]');
      if (!el) throw new Error('no Resolved section');
      return el;
    });
    await userEvent.click(fold);
    const item = q(canvasElement, '[data-slot="review-thread"][data-resolved="true"]');
    const id = item?.dataset['reviewId'];
    if (!item || !id) throw new Error('no resolved thread');
    // Resolved: not drawn.
    await expect(markOf(id)).toHaveLength(0);
    const reopen = item.querySelector<HTMLElement>('[data-slot="review-reopen"]');
    if (!reopen) throw new Error('no Reopen');
    await userEvent.click(reopen);
    await waitFor(() => expect(markOf(id).length).toBeGreaterThan(0));
  },
};
