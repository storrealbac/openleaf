import type { ProjectDocument, ProjectSession } from '@core/application';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import { fakeServices } from '../../composition/selftest';
import { STORY_NOW, withApp } from '../story-support';
import type { Compare, Point } from './browser';
import { HistoryView } from './HistoryView';

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const ADA = 'Ada Marlow-Whitfield';
const GRACE = 'Grace Okonkwo-Lindqvist';
const HASH_1 = 'a1'.repeat(32);
const HASH_2 = 'b2'.repeat(32);

const main = (extra: string) => String.raw`\documentclass{article}
\usepackage{graphicx}
\title{Notes on Quokkas}
\author{Ada Marlow}
\begin{document}
\maketitle

\section{Introduction}
Quokkas live on Rottnest Island.
\input{chapters/habitat}
${extra}
\includegraphics{figure.png}
\end{document}
`;

interface Loaded {
  session: ProjectSession;
  ids: Record<string, string>;
  initial?: { select: Point; compare?: Compare; file?: string };
  readOnly?: boolean;
}

/** A project in a fake app, not compiled, with versions recorded by `build` (at the story's fixed times). */
async function project(build: (doc: ProjectDocument) => Record<string, string>): Promise<{ session: ProjectSession; ids: Record<string, string> }> {
  const services = fakeServices({ runs: [] }, () => STORY_NOW);
  const id = await services.app.createProject('Notes on Quokkas');
  const session = await services.app.openProject(id);
  session.setAutoCompile(false);
  return { session, ids: build(session.document) };
}

/**
 * Four versions over five days, by two people: a first named draft; an edit by
 * Grace; a version where a chapter was renamed and edited, the figure replaced,
 * a notes file removed and a bibliography added; a named version today. The
 * project now has one more edit.
 */
function fourVersions(doc: ProjectDocument): Record<string, string> {
  doc.createText('main.tex', main(''));
  doc.createText('chapters/habitat.tex', 'They are mostly nocturnal.\nThey rest in the shade by day.\n');
  doc.createText('old-notes.tex', 'To do: count the quokkas on the west end.\n');
  doc.setBinary('figure.png', HASH_1, 48_213);
  const first = doc.createVersion(STORY_NOW - 4 * DAY - 3 * HOUR, 'First draft', ADA);

  doc.createText('main.tex', main('\n\\section{Diet}\nThey eat leaves, grasses and bark.\n'));
  const grace = doc.createVersion(STORY_NOW - DAY + 4 * HOUR + 20 * MIN, undefined, GRACE);

  doc.rename('chapters/habitat.tex', 'chapters/island.tex');
  doc.createText('chapters/island.tex', 'They are mostly nocturnal.\nThey shelter under shrubs by day.\n');
  doc.remove('old-notes.tex');
  doc.createText('refs.bib', '@book{kitchener1963,\n  title = {Quokkas of Rottnest},\n  year = {1963},\n}\n');
  doc.setBinary('figure.png', HASH_2, 51_870);
  const renamed = doc.createVersion(STORY_NOW - 2 * HOUR + 5 * MIN, undefined, ADA);

  doc.createText('main.tex', main('\n\\section{Diet}\nThey eat leaves, grasses, bark and seeds.\n'));
  const sent = doc.createVersion(STORY_NOW - 20 * MIN, 'Sent to Bob', ADA);

  doc.createText('main.tex', main('\n\\section{Diet}\nThey eat leaves, grasses, bark and seeds.\n\n\\section{Results}\nPending.\n'));
  return { first: first.id, grace: grace.id, renamed: renamed.id, sent: sent.id };
}

/** 500 versions, 17 minutes apart, a named one every 25, by two people. */
function fiveHundred(doc: ProjectDocument): Record<string, string> {
  let last = '';
  for (let i = 0; i < 500; i++) {
    doc.createText('main.tex', main(`\nParagraph ${i + 1}.\n`));
    last = doc.createVersion(STORY_NOW - (500 - i) * 17 * MIN, i % 25 === 0 ? `Milestone ${i / 25 + 1}` : undefined, i % 3 === 0 ? GRACE : ADA).id;
  }
  return { last };
}

const noop = () => {};

const meta = {
  title: 'App/History',
  tags: ['feature'],
  parameters: { layout: 'fullscreen' },
  decorators: [withApp({ router: false })],
  render: (_args, context) => {
    const { session, initial, readOnly } = context.loaded as Loaded;
    return (
      <div className="flex h-svh flex-col bg-background">
        <HistoryView history={session.history} document={session.document} readOnly={readOnly ?? false} onClose={noop} now={() => STORY_NOW} timeZone="UTC" initial={initial} />
      </div>
    );
  },
} satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

const select = (key: string, file?: string, compare?: Compare) => async (): Promise<Loaded> => {
  const { session, ids } = await project(fourVersions);
  const id = ids[key];
  if (id === undefined) throw new Error(`no version ${key}`);
  return { session, ids, initial: { select: { kind: 'version', id }, ...(file ? { file } : {}), ...(compare ? { compare } : {}) } };
};

const body = (canvasElement: HTMLElement) => within(canvasElement.ownerDocument.body);
const q = (canvasElement: HTMLElement, selector: string) => canvasElement.ownerDocument.querySelector<HTMLElement>(selector);

async function diffShown(canvasElement: HTMLElement) {
  await waitFor(() => expect(q(canvasElement, '[data-slot="diff-view-host"] .cm-editor, [data-slot="diff-no-changes"]')).not.toBeNull(), { timeout: 5000 });
}

/** No version yet: the project now at the top, and how versions come about. */
export const Empty: Story = {
  loaders: [async (): Promise<Loaded> => project(() => ({}))],
  play: async ({ canvasElement }) => {
    await expect(q(canvasElement, '[data-slot="history-empty"]')).not.toBeNull();
    await expect(q(canvasElement, '[data-slot="history-list"]')).toHaveAttribute('data-count', '0');
  },
};

/** Four versions by day (today, yesterday, a date), names, two people; nothing selected, so nothing is read. */
export const ShortHistory: Story = {
  loaders: [async (): Promise<Loaded> => project(fourVersions)],
  play: async ({ canvasElement }) => {
    await expect(canvasElement.ownerDocument.querySelectorAll('[data-slot="history-version"]')).toHaveLength(4);
    // The list has the focus when the view opens.
    await expect(q(canvasElement, '[data-slot="history-now"]')).toHaveFocus();
  },
};

/** 500 versions: the first 50 are drawn, the rest wait behind a button. */
export const FiveHundredVersions: Story = {
  loaders: [async (): Promise<Loaded> => project(fiveHundred)],
  play: async ({ canvasElement }) => {
    await expect(q(canvasElement, '[data-slot="history-list"]')).toHaveAttribute('data-count', '500');
    await expect(canvasElement.ownerDocument.querySelectorAll('[data-slot="history-version"]')).toHaveLength(50);
    await expect(q(canvasElement, '[data-slot="history-more"]')).not.toBeNull();
  },
};

/** 500 versions with the newest selected: one comparison, two versions read. */
export const FiveHundredSelected: Story = {
  loaders: [
    async (): Promise<Loaded> => {
      const { session, ids } = await project(fiveHundred);
      return { session, ids, initial: { select: { kind: 'version', id: ids['last'] ?? '' } } };
    },
  ],
  play: async ({ canvasElement }) => diffShown(canvasElement),
};

/** A selected version: the files that changed since the one before it, and the text diff of main.tex. */
export const SelectedTextDiff: Story = {
  loaders: [select('sent')],
  play: async ({ canvasElement }) => diffShown(canvasElement),
};

/** Compared with the project now instead: the sentence above the diff says which side is older. */
export const ComparedWithCurrentState: Story = {
  loaders: [select('sent', undefined, { kind: 'now' })],
  play: async ({ canvasElement }) => diffShown(canvasElement),
};

/** A chapter renamed and edited: one "renamed" entry with its diff. */
export const RenamedFile: Story = {
  loaders: [select('renamed', 'renamed:chapters/island.tex')],
  play: async ({ canvasElement }) => {
    await expect(q(canvasElement, '[data-slot="history-file"][data-kind="renamed"]')).toHaveAttribute('aria-current', 'true');
    await diffShown(canvasElement);
  },
};

/** The figure replaced: a binary file says that it changed, and both sizes. */
export const BinaryChange: Story = {
  loaders: [select('renamed', 'changed:figure.png')],
  play: async ({ canvasElement }) => {
    await expect(q(canvasElement, '[data-slot="history-binary"]')).not.toBeNull();
  },
};

/** A new file: everything added. */
export const NewFile: Story = {
  loaders: [select('renamed', 'added:refs.bib')],
  play: async ({ canvasElement }) => diffShown(canvasElement),
};

/** A removed file: everything removed. */
export const RemovedFile: Story = {
  loaders: [select('renamed', 'removed:old-notes.tex')],
  play: async ({ canvasElement }) => diffShown(canvasElement),
};

/** A version recorded by another person: their name as their device wrote it, as plain text. */
export const ByAnotherPerson: Story = {
  loaders: [select('grace')],
  play: async ({ canvasElement }) => diffShown(canvasElement),
};

/** Naming an unnamed version. */
export const NamingVersion: Story = {
  loaders: [select('grace')],
  play: async ({ canvasElement }) => {
    await diffShown(canvasElement);
    const name = q(canvasElement, '[data-slot="history-name"]');
    if (!name) throw new Error('no name button');
    await userEvent.click(name);
    const dialog = await body(canvasElement).findByRole('dialog');
    await userEvent.type(within(dialog).getByRole('textbox'), 'Diet section');
  },
};

/** Naming the current state, from the top of the list. */
export const NamingCurrentState: Story = {
  loaders: [async (): Promise<Loaded> => project(fourVersions)],
  play: async ({ canvasElement }) => {
    const button = q(canvasElement, '[data-slot="history-name-current"]');
    if (!button) throw new Error('no button');
    await userEvent.click(button);
    await expect(await body(canvasElement).findByRole('dialog')).toBeVisible();
  },
};

/** Restoring asks first, and says that a copy of the current state is kept. */
export const RestoreConfirmation: Story = {
  loaders: [select('first')],
  play: async ({ canvasElement }) => {
    await diffShown(canvasElement);
    const restore = q(canvasElement, '[data-slot="history-restore"]');
    if (!restore) throw new Error('no restore button');
    await userEvent.click(restore);
    await expect(await body(canvasElement).findByRole('alertdialog')).toBeVisible();
  },
};

/**
 * After a restore: what was done, and the figure that was left as it is (this
 * device never had its old content). "Before restore" is now at the top.
 */
export const RestoredWithSkippedFiles: Story = {
  loaders: [select('first')],
  play: async ({ canvasElement }) => {
    await diffShown(canvasElement);
    const restore = q(canvasElement, '[data-slot="history-restore"]');
    if (!restore) throw new Error('no restore button');
    await userEvent.click(restore);
    const dialog = await body(canvasElement).findByRole('alertdialog');
    const confirm = dialog.querySelector<HTMLElement>('[data-history-action="restore"]');
    if (!confirm) throw new Error('no confirm button');
    await userEvent.click(confirm);
    await waitFor(() => expect(q(canvasElement, '[data-slot="history-result"]')).toHaveAttribute('data-skipped', '1'));
    await waitFor(() => expect(body(canvasElement).queryByRole('alertdialog')).toBeNull());
  },
};

/** A viewer: the same list and diffs, and nothing that names or restores. */
export const Viewer: Story = {
  loaders: [
    async (): Promise<Loaded> => {
      const loaded = await select('sent')();
      return { ...loaded, readOnly: true };
    },
  ],
  play: async ({ canvasElement }) => {
    await diffShown(canvasElement);
    await expect(q(canvasElement, '[data-slot="history-restore"]')).toBeNull();
    await expect(q(canvasElement, '[data-slot="history-name-current"]')).toBeNull();
    await expect(q(canvasElement, '[data-slot="history-name"]')).toBeNull();
    await expect(q(canvasElement, '[data-slot="history-restore-file"]')).toBeNull();
  },
};
