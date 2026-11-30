import type { ProjectDocument, ProjectSession } from '@core/application';
import { beforeEdit } from '@core/domain';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import { fakeServices } from '../../composition/selftest';
import { STORY_ACCOUNT, STORY_NOW, storyDrive, withApp } from '../story-support';
import { DraftStore, ReviewFeed, ReviewSelection } from './model';
import { ReviewPanel } from './ReviewPanel';

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
/** The story's account: its own messages can be edited and deleted. */
const ADA = STORY_ACCOUNT.name;
const GRACE = 'Grace Okonkwo-Lindqvist';
const BOB = 'Bob';
const PATH = 'main.tex';

const MAIN = String.raw`\documentclass{article}
\begin{document}
\section{Habitat}
Quokkas live on Rottnest Island, off the coast of the state of Western Australia.
They are mostly nocturnal and rest in the shade by day.

\section{Diet}
They eat leaves, grasses and bark.
\end{document}
`;

interface Loaded {
  session: ProjectSession;
  feed: ReviewFeed;
  selection: ReviewSelection;
  drafts: DraftStore;
  readOnly?: boolean;
}

type Build = (doc: ProjectDocument, parts: Parts) => void | Promise<void>;

/** Where a phrase of the current text is. */
function at(doc: ProjectDocument, phrase: string, nth = 0): { from: number; to: number } {
  const text = doc.readText(PATH);
  let from = -1;
  for (let i = 0; i <= nth; i++) from = text.indexOf(phrase, from + 1);
  if (from < 0) throw new Error(`no "${phrase}" in ${PATH}`);
  return { from, to: from + phrase.length };
}

/**
 * Writing tools for a story: threads and suggestions by anyone, at any time, on
 * the file's final text (createText replaces the whole text, which would detach
 * every thread made before it).
 */
function tools(doc: ProjectDocument) {
  return {
    comment(phrase: string, author: string, ago: number, text: string, nth = 0) {
      return doc.review.startThread(PATH, at(doc, phrase, nth), author, STORY_NOW - ago, text);
    },
    reply(threadId: string, author: string, ago: number, text: string) {
      return doc.review.reply(threadId, author, STORY_NOW - ago, text);
    },
    /** `phrase`, already in the text, as a tracked insertion. */
    insert(phrase: string, author: string, ago: number) {
      doc.review.record(PATH, { from: at(doc, phrase).from, removed: '', inserted: phrase }, author, STORY_NOW - ago);
    },
    /** `removed`, not in the text, as a tracked deletion just after `phrase`. */
    remove(after: string, removed: string, author: string, ago: number) {
      const { to } = at(doc, after);
      doc.review.record(PATH, { from: to, removed, inserted: '', before: beforeEdit(doc.review.changes(PATH), to, 0) }, author, STORY_NOW - ago);
    },
  };
}
type Parts = ReturnType<typeof tools>;

/** A project with main.tex, signed in as Ada, with review records made by `build`. */
async function project(build: Build = () => {}, text = MAIN): Promise<Loaded> {
  const services = fakeServices({ runs: [] }, () => STORY_NOW, storyDrive());
  const id = await services.app.createProject('Notes on Quokkas');
  const session = await services.app.openProject(id);
  session.setAutoCompile(false);
  session.document.createText(PATH, text);
  await build(session.document, tools(session.document));
  const feed = new ReviewFeed(session.review, session.document, () => session.review.author());
  feed.setPath(PATH);
  return { session, feed, selection: new ReviewSelection(), drafts: new DraftStore() };
}

const comments: Build = (_doc, p) => {
  p.comment('Rottnest Island', ADA, 2 * HOUR, 'Should we say how far off the coast?');
  p.comment('mostly nocturnal', GRACE, DAY + 3 * HOUR, 'Crepuscular is the usual word. See Kitchener (1963).');
};

const suggestions: Build = (_doc, p) => {
  p.insert('the state of ', GRACE, 40 * MIN);
  p.remove('grasses and bark', ' and seeds', ADA, 5 * DAY);
};

const interleaved: Build = (doc, p) => {
  comments(doc, p);
  suggestions(doc, p);
  p.comment('leaves, grasses', BOB, 3 * MIN, 'Do they eat bark at all?');
};

const noop = () => {};

const meta = {
  title: 'App/Review',
  tags: ['feature'],
  parameters: { layout: 'fullscreen' },
  decorators: [withApp({ router: false })],
  render: (_args, context) => {
    const { session, feed, selection, drafts, readOnly } = context.loaded as Loaded;
    return (
      <div className="flex h-svh bg-background">
        <div className="h-full w-[380px] border-e">
          <ReviewPanel
            review={session.review}
            feed={feed}
            selection={selection}
            drafts={drafts}
            readOnly={readOnly ?? false}
            me={session.review.author()}
            onClose={noop}
            now={() => STORY_NOW}
            timeZone="UTC"
          />
        </div>
      </div>
    );
  },
} satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

const body = (el: HTMLElement) => within(el.ownerDocument.body);
const q = (el: HTMLElement, selector: string) => el.ownerDocument.querySelector<HTMLElement>(selector);
const all = (el: HTMLElement, selector: string) => el.ownerDocument.querySelectorAll<HTMLElement>(selector);
async function click(el: HTMLElement, selector: string) {
  const target = q(el, selector);
  if (!target) throw new Error(`nothing at ${selector}`);
  await userEvent.click(target);
}

/** No comment or suggestion yet: what the panel is for, and how to comment. */
export const Empty: Story = {
  loaders: [() => project()],
  play: async ({ canvasElement }) => {
    await expect(q(canvasElement, '[data-slot="review-empty"]')).not.toBeNull();
  },
};

/** No text file open. */
export const NoFile: Story = {
  loaders: [
    async () => {
      const loaded = await project();
      loaded.feed.setPath(null);
      return loaded;
    },
  ],
  play: async ({ canvasElement }) => {
    await expect(q(canvasElement, '[data-slot="review-no-file"]')).not.toBeNull();
  },
};

/** Two comments, by Ada (this account) and Grace, today and yesterday. */
export const CommentsOnly: Story = {
  loaders: [() => project(comments)],
  play: async ({ canvasElement }) => {
    await expect(all(canvasElement, '[data-slot="review-thread"]')).toHaveLength(2);
  },
};

/** A tracked insertion by Grace and a tracked deletion by Ada: Accept all and Reject all appear. */
export const SuggestionsOnly: Story = {
  loaders: [() => project(suggestions)],
  play: async ({ canvasElement }) => {
    await expect(all(canvasElement, '[data-slot="review-change"]')).toHaveLength(2);
    await expect(q(canvasElement, '[data-slot="review-accept-all"]')).not.toBeNull();
  },
};

/** Comments and suggestions together, in the order of the text. */
export const Interleaved: Story = {
  loaders: [() => project(interleaved)],
  play: async ({ canvasElement }) => {
    const kinds = [...all(canvasElement, '[data-slot="review-list"] > li > article')].map((a) => a.dataset['kind'] ?? 'thread');
    await expect(kinds).toEqual(['thread', 'insert', 'thread', 'thread', 'delete']);
  },
};

/** A thread with replies by three people, one of them edited. */
export const ThreadWithReplies: Story = {
  loaders: [
    () =>
      project((doc, p) => {
        const thread = p.comment('Rottnest Island', GRACE, 2 * DAY, 'Should we name the island’s quokka count?');
        p.reply(thread.id, ADA, DAY + 2 * HOUR, 'About 10,000, I think.');
        const bob = p.reply(thread.id, BOB, 3 * HOUR, 'The 2023 count said 12,000.');
        doc.review.editMessage(thread.id, bob.id, 'The 2023 count said about 12,000.');
        p.reply(thread.id, GRACE, 10 * MIN, 'Let’s cite it then.');
      }),
  ],
  play: async ({ canvasElement }) => {
    await expect(all(canvasElement, '[data-slot="review-message"]')).toHaveLength(4);
  },
};

/** Resolved threads in their own section, shown. */
export const ResolvedSection: Story = {
  loaders: [
    () =>
      project((doc, p) => {
        comments(doc, p);
        const done = p.comment('leaves, grasses', GRACE, 4 * DAY, 'Add a source for the diet.');
        p.reply(done.id, ADA, 3 * DAY, 'Added Kitchener (1963).');
        doc.review.setResolved(done.id, true);
      }),
  ],
  play: async ({ canvasElement }) => {
    await click(canvasElement, '[data-slot="review-resolved-toggle"]');
    await expect(q(canvasElement, '[data-slot="review-thread"][data-resolved="true"]')).not.toBeNull();
    await expect(q(canvasElement, '[data-slot="review-reopen"]')).not.toBeNull();
  },
};

/** The text of a comment was deleted: the thread stays, apart, with the quote of what it was on. */
export const DetachedThread: Story = {
  loaders: [
    () =>
      project((doc, p) => {
        p.comment('and rest in the shade by day', GRACE, 2 * HOUR, 'Under shrubs, mostly.');
        // Replaced as a whole: the thread's text is gone. Then a thread on the new text.
        doc.createText(PATH, doc.readText(PATH).replace(' and rest in the shade by day', ''));
        p.comment('Rottnest Island', ADA, HOUR, 'Should we say how far off the coast?');
      }),
  ],
  play: async ({ canvasElement }) => {
    await expect(q(canvasElement, '[data-slot="review-detached"] [data-slot="review-detached-badge"]')).not.toBeNull();
  },
};

/** Writing a new comment on a selection: the box shows the text it is on. */
export const WritingNewComment: Story = {
  loaders: [
    async () => {
      const loaded = await project(comments);
      const text = loaded.session.document.readText(PATH);
      const from = text.indexOf('grasses and bark');
      loaded.drafts.start(PATH, { from, to: from + 'grasses and bark'.length }, text);
      loaded.drafts.setWords('Is bark a big part of it?');
      return loaded;
    },
  ],
  play: async ({ canvasElement }) => {
    await waitFor(() => expect(q(canvasElement, '[data-slot="review-draft"] textarea')).toHaveFocus());
  },
};

/** The text the new comment was on was deleted while it was written: the words stay, the box says so. */
export const NewCommentTextGone: Story = {
  loaders: [
    async () => {
      const loaded = await project(comments);
      const document = loaded.session.document;
      const text = document.readText(PATH);
      const from = text.indexOf('grasses and bark');
      loaded.drafts.start(PATH, { from, to: from + 'grasses and bark'.length }, text);
      loaded.drafts.setWords('Is bark a big part of it?');
      document.createText(PATH, text.replace('grasses and bark', 'and so on'));
      loaded.drafts.follow(document.readText(PATH));
      return loaded;
    },
  ],
  play: async ({ canvasElement }) => {
    await expect(q(canvasElement, '[data-slot="review-draft-gone"]')).not.toBeNull();
    await expect(q(canvasElement, '[data-slot="review-draft-post"]')).toBeDisabled();
  },
};

/** Editing one's own message. */
export const EditingOwnMessage: Story = {
  loaders: [() => project(comments)],
  play: async ({ canvasElement }) => {
    // Only Ada's own message offers Edit.
    await expect(all(canvasElement, '[data-slot="review-message-edit"]')).toHaveLength(1);
    await click(canvasElement, '[data-slot="review-message-edit"]');
    await waitFor(() => expect(q(canvasElement, '[data-slot="review-edit"] textarea')).toHaveFocus());
  },
};

/** Replying to a thread. */
export const Replying: Story = {
  loaders: [() => project(comments)],
  play: async ({ canvasElement }) => {
    const reply = all(canvasElement, '[data-slot="review-reply"]')[1];
    if (!reply) throw new Error('no Reply on the second thread');
    await userEvent.click(reply);
    const box = q(canvasElement, '[data-slot="review-thread"] form textarea');
    if (!box) throw new Error('no reply box');
    await waitFor(() => expect(box).toHaveFocus());
    await userEvent.type(box, 'Crepuscular it is.');
  },
};

/** Deleting a thread asks first, and says what goes. */
export const ConfirmDeleteThread: Story = {
  loaders: [
    () =>
      project((doc, p) => {
        const thread = p.comment('Rottnest Island', ADA, 2 * HOUR, 'Should we say how far off the coast?');
        p.reply(thread.id, GRACE, HOUR, 'About 18 km.');
      }),
  ],
  play: async ({ canvasElement }) => {
    await click(canvasElement, '[data-slot="review-delete-thread"]');
    await expect(await body(canvasElement).findByRole('alertdialog')).toBeVisible();
  },
};

/** Accept all asks first, and says how many. */
export const ConfirmAcceptAll: Story = {
  loaders: [() => project(interleaved)],
  play: async ({ canvasElement }) => {
    await click(canvasElement, '[data-slot="review-accept-all"]');
    await expect(await body(canvasElement).findByRole('alertdialog')).toBeVisible();
  },
};

/** Reject all asks first, and says what happens to the text. */
export const ConfirmRejectAll: Story = {
  loaders: [() => project(interleaved)],
  play: async ({ canvasElement }) => {
    await click(canvasElement, '[data-slot="review-reject-all"]');
    await expect(await body(canvasElement).findByRole('alertdialog')).toBeVisible();
  },
};

/** Track changes on: the switch and its state, in words. */
export const TrackChangesOn: Story = {
  loaders: [
    () =>
      project((doc, p) => {
        doc.review.setTracking(true);
        suggestions(doc, p);
      }),
  ],
  play: async ({ canvasElement }) => {
    await expect(body(canvasElement).getByRole('switch')).toBeChecked();
  },
};

/** A 10,000-character comment: cut, with a way to read all of it. */
export const LongComment: Story = {
  loaders: [() => project((_doc, p) => void p.comment('Rottnest Island', GRACE, HOUR, 'Quokkas are small macropods. '.repeat(345).slice(0, 10_000)))],
  play: async ({ canvasElement }) => {
    await expect(all(canvasElement, '[data-slot="review-show-all"]')).toHaveLength(1);
  },
};

/** A 100,000-character deletion, read in full in its own scrolling box. */
export const LongDeletion: Story = {
  loaders: [
    () =>
      project((_doc, p) => {
        p.remove('grasses and bark.\n', `\\section{Long}\n${'A paragraph that goes on and on about quokkas.\n'.repeat(2200)}`.slice(0, 100_000), ADA, 2 * HOUR);
      }),
  ],
  play: async ({ canvasElement }) => {
    await click(canvasElement, '[data-slot="review-show-all"]');
    await expect(q(canvasElement, '[data-slot="review-show-all"]')).toHaveAttribute('aria-expanded', 'true');
    // Where the click left the scroll positions depends on timing: back to the top, for the screenshot.
    const box = q(canvasElement, '[data-slot="review-change"] [tabindex="0"]');
    if (box) box.scrollTop = 0;
    const list = q(canvasElement, '[data-slot="review-scroll"]');
    if (list) list.scrollTop = 0;
  },
};

/** Everything by other people: no Edit or Delete on their messages; Accept and Reject name the author. */
export const OtherPeoplesItems: Story = {
  loaders: [
    () =>
      project((_doc, p) => {
        p.comment('Rottnest Island', GRACE, 3 * HOUR, 'Should we say how far off the coast?');
        p.comment('leaves, grasses', BOB, 20 * MIN, 'Do they eat bark at all?');
        p.insert('the state of ', BOB, 15 * MIN);
      }),
  ],
  play: async ({ canvasElement }) => {
    await expect(all(canvasElement, '[data-slot="review-message-edit"]')).toHaveLength(0);
    await expect(all(canvasElement, '[data-slot="review-accept"]')).toHaveLength(1);
  },
};

/** A viewer: everything is shown, nothing can be changed, and the reason is said once. */
export const Viewer: Story = {
  loaders: [
    async () => {
      const loaded = await project((doc, p) => {
        doc.review.setTracking(true);
        interleaved(doc, p);
      });
      return { ...loaded, readOnly: true };
    },
  ],
  play: async ({ canvasElement }) => {
    await expect(q(canvasElement, '[data-slot="review-read-only"]')).not.toBeNull();
    for (const slot of ['review-accept', 'review-reject', 'review-reply', 'review-resolve', 'review-delete-thread', 'review-accept-all', 'review-message-edit']) {
      await expect(q(canvasElement, `[data-slot="${slot}"]`)).toBeNull();
    }
    await expect(body(canvasElement).queryByRole('switch')).toBeNull();
  },
};

/** One item selected (in the panel or reached in the editor). */
export const SelectedItem: Story = {
  loaders: [
    async () => {
      const loaded = await project(interleaved);
      const id = loaded.session.review.changes(PATH)[0]?.id;
      if (id) loaded.selection.select(id, 'editor');
      return loaded;
    },
  ],
  play: async ({ canvasElement }) => {
    await expect(q(canvasElement, '[data-slot="review-change"][data-selected="true"]')).not.toBeNull();
  },
};

/** 200 threads in one file: the first 50 are drawn, the rest wait behind a button. */
export const TwoHundredItems: Story = {
  loaders: [
    () =>
      project(
        (_doc, p) => {
          for (let i = 0; i < 200; i++) p.comment(`Line ${String(i + 1).padStart(3, '0')}`, i % 3 === 0 ? GRACE : ADA, (200 - i) * 7 * MIN, `Comment number ${i + 1}.`);
        },
        `\\documentclass{article}\n\\begin{document}\n${Array.from({ length: 200 }, (_, i) => `Line ${String(i + 1).padStart(3, '0')} about quokkas.`).join('\n')}\n\\end{document}\n`,
      ),
  ],
  play: async ({ canvasElement }) => {
    await expect(q(canvasElement, '[data-slot="review-list"]')).toHaveAttribute('data-count', '200');
    await expect(all(canvasElement, '[data-slot="review-thread"]')).toHaveLength(50);
    await expect(q(canvasElement, '[data-slot="review-more"]')).not.toBeNull();
  },
};
