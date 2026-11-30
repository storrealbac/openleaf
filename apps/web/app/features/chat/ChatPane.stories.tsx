import type { ChatMessage } from '@core/application';
import { MAX_CHAT_MESSAGE_LENGTH } from '@core/domain';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import { STORY_ACCOUNT, STORY_NOW, withApp } from '../story-support';
import { ChatPane } from './ChatPane';
import type { MathLoader } from './ChatText';
import { StoryChat } from './fakes';
import type { ChatConnection } from './hooks';

// The chat pane (M4i) in every state: empty, a conversation over two days, formulas
// typeset by a stand-in renderer, hostile text shown as text, a very long word, a
// long message, 5,000 messages, a viewer, a project that is not shared, offline,
// a chat written by a newer version, the counter near the limit, a refusal, posting,
// editing, deleting, and a message arriving while the view is scrolled up.

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

/** The story's account: its own messages can be edited. */
const ADA = { id: STORY_ACCOUNT.email, name: STORY_ACCOUNT.name };
const GRACE = { id: 'grace@example.test', name: 'Grace Okonkwo-Lindqvist' };
const BOB = { id: 'bob@example.test', name: 'Bob' };
const LAYLA = { id: 'layla@example.test', name: 'ليلى حداد' };

let seq = 0;
function msg(author: { id: string; name: string }, ago: number, text: string, edited = false): ChatMessage {
  const at = STORY_NOW - ago;
  return { id: `m${String(++seq).padStart(5, '0')}`, author, at, text, editedAt: edited ? at + 2 * MIN : null };
}

/** Yesterday afternoon and this morning (STORY_NOW is noon UTC). */
function conversation(): ChatMessage[] {
  return [
    msg(GRACE, DAY - 3 * HOUR, 'The draft of chapter 2 is in main.tex.'),
    msg(GRACE, DAY - 3 * HOUR - 1 * MIN, 'Can someone check the figures before Friday?'),
    msg(ADA, DAY - 3 * HOUR - 18 * MIN, 'On it.'),
    msg(BOB, 2 * HOUR + 45 * MIN, 'Kitchener’s paper is at https://doi.org/10.1071/ZO9630041, and the island survey at https://example.org/rottnest (page 12).'),
    msg(BOB, 2 * HOUR + 44 * MIN, 'The energy is $E = mc^2$ and the area is\n\\[\\int_0^1 x\\,dx = \\tfrac12\\]'),
    msg(ADA, HOUR + 58 * MIN, 'I fixed the caption of figure 3, thanks Bob.', true),
    msg(LAYLA, 30 * MIN, 'مرحبا! هل يمكنني مراجعة القسم الثالث قبل الإرسال؟'),
    msg(GRACE, 15 * MIN, 'Mail me at mailto:grace@example.test if the build breaks.'),
  ];
}

/** A stand-in for the visual editor's renderer: the source in a serif italic, built as DOM nodes. */
const standInMath: MathLoader = () =>
  Promise.resolve({
    render(tex: string, { display }: { display: boolean }) {
      const el = document.createElement(display ? 'div' : 'span');
      el.setAttribute('data-stand-in', '');
      el.className = display ? 'block text-center font-serif italic' : 'font-serif italic';
      el.textContent = tex;
      return el;
    },
  });

interface Loaded {
  chat: StoryChat;
  readOnly?: boolean;
  connection?: ChatConnection;
  math?: MathLoader;
  initialDraft?: string;
}

function load(options: { messages?: ChatMessage[]; role?: 'editor' | 'viewer'; unreadable?: boolean } = {}, extra: Omit<Loaded, 'chat'> = {}): Loaded {
  const chat = new StoryChat({
    me: ADA,
    now: () => STORY_NOW,
    ...(options.messages ? { messages: options.messages } : {}),
    ...(options.role ? { role: options.role } : {}),
    ...(options.unreadable ? { unreadable: true } : {}),
  });
  return { chat, readOnly: options.role === 'viewer', ...extra };
}

const noop = () => {};

const meta = {
  title: 'App/Chat',
  tags: ['feature'],
  parameters: { layout: 'fullscreen' },
  decorators: [withApp({ router: false })],
  render: (_args, context) => {
    const { chat, readOnly, connection, math, initialDraft } = context.loaded as Loaded;
    return (
      <div className="flex h-svh bg-background">
        <div className="h-full w-[380px] border-e">
          <ChatPane
            chat={chat}
            me={ADA.id}
            readOnly={readOnly ?? false}
            connection={connection ?? 'live'}
            onClose={noop}
            now={() => STORY_NOW}
            timeZone="UTC"
            {...(math ? { math } : {})}
            {...(initialDraft !== undefined ? { initialDraft } : {})}
          />
        </div>
      </div>
    );
  },
} satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

const q = (el: HTMLElement, selector: string) => el.ownerDocument.querySelector<HTMLElement>(selector);
const all = (el: HTMLElement, selector: string) => [...el.ownerDocument.querySelectorAll<HTMLElement>(selector)];
// Every story runs in four languages: the checks find things by role and slot, never by English words.
function one(el: HTMLElement, selector: string): HTMLElement {
  const found = q(el, selector);
  if (!found) throw new Error(`nothing at ${selector}`);
  return found;
}
/** The message list: a log with a name. */
function log(el: HTMLElement): HTMLElement {
  const list = one(el, '[data-slot="chat-log"]');
  if (list.getAttribute('role') !== 'log' || !list.getAttribute('aria-label')) throw new Error('the list is not a named log');
  return list;
}
const input = (el: HTMLElement) => one(el, '[data-slot="chat-composer"] textarea[data-slot="chat-input"]');
const loadedChat = (loaded: unknown) => (loaded as Loaded).chat;

/** No message yet: what the chat is for. */
export const Empty: Story = {
  loaders: [() => load()],
  play: async ({ canvasElement }) => {
    await expect(q(canvasElement, '[data-slot="chat-empty"]')).not.toBeNull();
    await expect(log(canvasElement)).toBeVisible();
    await expect(input(canvasElement)).toBeVisible();
    // The text box has a label.
    await expect(input(canvasElement)).toHaveAccessibleName();
  },
};

/**
 * A conversation over two days by four people: grouped by author and day, a link
 * that opens in a new tab without a referrer, a formula as its source (no renderer),
 * an edited message, right-to-left text, the author's own messages with edit.
 */
export const Conversation: Story = {
  loaders: [() => load({ messages: conversation() })],
  play: async ({ canvasElement }) => {
    const list = log(canvasElement);
    await expect(all(canvasElement, '[data-slot="chat-day"]')).toHaveLength(2);
    await expect(all(canvasElement, '[data-slot="chat-day"]').map((d) => d.dataset['day'])).toEqual(['2026-11-28', '2026-11-29']);
    await expect(within(list).getAllByRole('heading', { level: 3 })).toHaveLength(2);
    // Grace's two messages a minute apart are one group; the groups in order.
    await expect(all(canvasElement, '[data-slot="chat-group"]').map((g) => g.dataset['author'])).toEqual([GRACE.id, ADA.id, BOB.id, ADA.id, LAYLA.id, GRACE.id]);
    const links = all(canvasElement, '[data-slot="chat-log"] a');
    await expect(links.map((a) => a.getAttribute('href'))).toEqual(['https://doi.org/10.1071/ZO9630041', 'https://example.org/rottnest', 'mailto:grace@example.test']);
    for (const a of links) {
      await expect(a).toHaveAttribute('target', '_blank');
      await expect(a).toHaveAttribute('rel', 'noopener noreferrer');
    }
    // Without a renderer a formula is its source, in monospace.
    const formulas = all(canvasElement, '[data-slot="chat-math"]');
    await expect(formulas).toHaveLength(2);
    await expect(formulas[0]).toHaveAttribute('data-typeset', 'false');
    await expect(formulas[0]).toHaveTextContent('$E = mc^2$');
    // Edit only on this account's messages; delete on every message (an editor).
    await expect(all(canvasElement, '[data-slot="chat-edit"]')).toHaveLength(2);
    await expect(all(canvasElement, `[data-slot="chat-group"][data-author="${ADA.id}"] [data-slot="chat-edit"]`)).toHaveLength(2);
    await expect(all(canvasElement, '[data-slot="chat-delete"]')).toHaveLength(8);
    // Named by whose message they act on: another person's names that person.
    for (const button of all(canvasElement, `[data-slot="chat-group"][data-author="${GRACE.id}"] [data-slot="chat-delete"]`)) {
      await expect(button).toHaveAccessibleName(/Grace Okonkwo-Lindqvist/);
    }
    await expect(all(canvasElement, '[data-slot="chat-edited"]')).toHaveLength(1);
    // Right-to-left text runs in its own direction; a name is isolated.
    const rtl = all(canvasElement, '[data-slot="chat-text"]').find((t) => t.textContent?.startsWith('مرحبا'));
    await expect(rtl).toHaveAttribute('dir', 'auto');
  },
};

/** Formulas typeset by a renderer (a stand-in here; the visual editor's comes later). */
export const WithFormulas: Story = {
  loaders: [() => load({ messages: conversation().slice(3, 6) }, { math: standInMath })],
  play: async ({ canvasElement }) => {
    await waitFor(() => expect(all(canvasElement, '[data-slot="chat-math"][data-typeset="true"]')).toHaveLength(2));
    await expect(all(canvasElement, '[data-slot="chat-math"] [data-stand-in]')).toHaveLength(2);
    await expect(all(canvasElement, '[data-slot="chat-math"] code')).toHaveLength(0);
  },
};

const HOSTILE = [
  '<img src=x onerror="document.body.dataset.pwned=1">',
  '<script>document.body.dataset.pwned=1</script> <b>bold?</b>',
  '[a link](javascript:alert(1)) and javascript:alert(1) and data:text/html,<p>x</p>',
  'Math with a link: $\\href{javascript:alert(1)}{x}$',
];

/** Review Focus 5: markup, script, a javascript: link and \href in a formula, all shown as text. */
export const HostileText: Story = {
  loaders: [() => load({ messages: HOSTILE.map((text, i) => msg(GRACE, (10 - i) * MIN, text)) }, { math: standInMath })],
  play: async ({ canvasElement }) => {
    const list = q(canvasElement, '[data-slot="chat-log"]');
    if (!list) throw new Error('no log');
    await expect(list.querySelectorAll('img, script, b, iframe, object, embed')).toHaveLength(0);
    await expect(list.querySelectorAll('a')).toHaveLength(0);
    await expect(canvasElement.ownerDocument.body.dataset['pwned']).toBeUndefined();
    const texts = all(canvasElement, '[data-slot="chat-text"]').map((t) => t.textContent ?? '');
    await expect(texts[0]).toBe(HOSTILE[0]);
    await expect(texts[1]).toBe(HOSTILE[1]);
    await expect(texts[2]).toBe(HOSTILE[2]);
    // The formula goes to the renderer as its source; the stand-in, like the real one, makes no link of it.
    await waitFor(() => expect(q(canvasElement, '[data-slot="chat-math"]')).toHaveAttribute('data-typeset', 'true'));
    await expect(q(canvasElement, '[data-slot="chat-math"]')).toHaveTextContent('\\href{javascript:alert(1)}{x}');
  },
};

/** A 9,000-character word wraps inside the pane; nothing scrolls sideways. */
export const VeryLongWord: Story = {
  loaders: [() => load({ messages: [msg(BOB, 5 * MIN, `Look: ${'Pneumonoultramicroscopicsilicovolcanoconiosis'.repeat(200).slice(0, 9_000)}`)] })],
  play: async ({ canvasElement }) => {
    const list = q(canvasElement, '[data-slot="chat-log"]');
    if (!list) throw new Error('no log');
    await expect(list.scrollWidth).toBeLessThanOrEqual(list.clientWidth + 1);
  },
};

/** A long message is cut, with Show all. */
export const LongMessage: Story = {
  loaders: [() => load({ messages: [msg(GRACE, 5 * MIN, Array.from({ length: 60 }, (_, i) => `Sentence ${i + 1} of the long note about the quokka survey.`).join(' '))] })],
  play: async ({ canvasElement }) => {
    const button = one(canvasElement, '[data-slot="chat-show-all"]');
    await expect(button).toHaveAttribute('aria-expanded', 'false');
    await userEvent.click(button);
    await expect(one(canvasElement, '[data-slot="chat-show-all"]')).toHaveAttribute('aria-expanded', 'true');
    await expect(q(canvasElement, '[data-slot="chat-text"]')).toHaveTextContent('Sentence 60 of the long note');
  },
};

function many(n: number): ChatMessage[] {
  const people = [GRACE, BOB, ADA, LAYLA];
  return Array.from({ length: n }, (_, i) => {
    const author = people[i % 4] ?? GRACE;
    return msg(author, (n - i) * 7 * MIN, `Message ${i + 1} of ${n}: ${author === LAYLA ? 'تم التحديث' : 'notes on the survey'}.`);
  });
}

/** Review Focus 4: 5,000 messages. The last 50 are drawn; 50 more per "Show earlier messages". */
export const LongConversation: Story = {
  loaders: [() => load({ messages: many(5_000) })],
  play: async ({ canvasElement }) => {
    const list = log(canvasElement);
    await expect(list).toHaveAttribute('data-count', '5000');
    await expect(all(canvasElement, '[data-slot="chat-message"]')).toHaveLength(50);
    await expect(all(canvasElement, '[data-slot="chat-text"]').at(-1)).toHaveTextContent('Message 5000 of 5000');
    await userEvent.click(one(canvasElement, '[data-slot="chat-earlier"]'));
    // One page more (a scroll to the top on the way may load another: a page each time).
    await waitFor(() => expect(all(canvasElement, '[data-slot="chat-message"]').length).toBeGreaterThanOrEqual(100));
    await expect(all(canvasElement, '[data-slot="chat-message"]').length % 50).toBe(0);
    // Back at the bottom for the screenshot.
    list.scrollTop = list.scrollHeight;
  },
};

/** A viewer: the messages, no text box, no edit or delete, and why in words. */
export const Viewer: Story = {
  loaders: [() => load({ messages: conversation(), role: 'viewer' })],
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).queryByRole('textbox')).toBeNull();
    await expect(q(canvasElement, '[data-slot="chat-read-only"]')).not.toBeNull();
    await expect(q(canvasElement, '[data-slot="chat-pane"]')).toHaveAttribute('data-state', 'read-only');
    await expect(all(canvasElement, '[data-slot="chat-edit"], [data-slot="chat-delete"]')).toHaveLength(0);
  },
};

/** A viewer, no message yet. */
export const ViewerEmpty: Story = {
  loaders: [() => load({ role: 'viewer' })],
  play: async ({ canvasElement }) => {
    await expect(q(canvasElement, '[data-slot="chat-empty"]')).not.toBeNull();
    await expect(within(canvasElement).queryByRole('textbox')).toBeNull();
  },
};

/** Sharing is off: the chat works alone and is saved with the project. */
export const NotShared: Story = {
  loaders: [() => load({ messages: conversation().slice(0, 3) }, { connection: 'alone' })],
  play: async ({ canvasElement }) => {
    await expect(q(canvasElement, '[data-slot="chat-pane"]')).toHaveAttribute('data-connection', 'alone');
    await expect(q(canvasElement, '[data-slot="chat-connection-note"]')).toHaveAttribute('data-connection', 'alone');
    await expect(input(canvasElement)).toBeEnabled();
  },
};

/** Offline: what is written is kept and sent when the room is back; the pane says so, and posting still works. */
export const Offline: Story = {
  loaders: [() => load({ messages: conversation() }, { connection: 'waiting' })],
  play: async ({ canvasElement }) => {
    await expect(q(canvasElement, '[data-slot="chat-connection-note"]')).toHaveAttribute('data-connection', 'waiting');
    await userEvent.type(input(canvasElement), 'Written on the train.{Enter}');
    await waitFor(() => expect(all(canvasElement, '[data-slot="chat-text"]').at(-1)).toHaveTextContent('Written on the train.'));
  },
};

/** A chat part written by a newer version: said in words; nothing to write. */
export const Unreadable: Story = {
  loaders: [() => load({ unreadable: true })],
  play: async ({ canvasElement }) => {
    await expect(q(canvasElement, '[data-slot="chat-pane"]')).toHaveAttribute('data-state', 'unreadable');
    await expect(q(canvasElement, '[data-slot="chat-unreadable"]')).not.toBeNull();
    await expect(q(canvasElement, '[data-slot="chat-log"]')).toBeNull();
    await expect(within(canvasElement).queryByRole('textbox')).toBeNull();
  },
};

/** Near the limit, the count of characters shows under the text box. */
export const NearLimit: Story = {
  loaders: [() => load({ messages: conversation().slice(0, 2) }, { initialDraft: 'word '.repeat(1_900) })],
  play: async ({ canvasElement }) => {
    await expect(q(canvasElement, '[data-slot="chat-count"]')).toHaveAttribute('data-length', '9500');
    await expect(q(canvasElement, '[data-slot="chat-count"]')).toHaveAttribute('data-over', 'false');
    await expect(one(canvasElement, '[data-slot="chat-send"]')).toBeEnabled();
  },
};

/** Over the limit: by how much, in words; the message cannot be sent. */
export const OverLimit: Story = {
  loaders: [() => load({ messages: conversation().slice(0, 2) }, { initialDraft: 'x'.repeat(MAX_CHAT_MESSAGE_LENGTH + 25) })],
  play: async ({ canvasElement }) => {
    await expect(q(canvasElement, '[data-slot="chat-count"]')).toHaveAttribute('data-over', 'true');
    await expect(q(canvasElement, '[data-slot="chat-count"]')).toHaveTextContent(/25/);
    await expect(one(canvasElement, '[data-slot="chat-send"]')).toBeDisabled();
    await expect(input(canvasElement)).toHaveAttribute('aria-invalid', 'true');
  },
};

/** Too many messages in a minute: refused, the reason in words, the text kept. */
export const TooFast: Story = {
  loaders: [() => load({ messages: Array.from({ length: 30 }, (_, i) => msg(ADA, (30 - i) * 1_000, `Quick note ${i + 1}.`)) })],
  play: async ({ canvasElement }) => {
    await userEvent.type(input(canvasElement), 'One more.{Enter}');
    const refusal = await within(canvasElement).findByRole('alert');
    await expect(refusal).toHaveAttribute('data-reason', 'too-fast');
    await expect(refusal).toHaveAttribute('data-slot', 'chat-refusal');
    await expect(input(canvasElement)).toHaveValue('One more.');
  },
};

/** Enter sends, Shift+Enter breaks the line; the box is emptied and keeps the focus; one's own post is not announced. */
export const Posting: Story = {
  loaders: [() => load({ messages: conversation() })],
  play: async ({ canvasElement }) => {
    const box = input(canvasElement);
    await userEvent.type(box, 'First line{Shift>}{Enter}{/Shift}second line');
    await expect(box).toHaveValue('First line\nsecond line');
    await userEvent.keyboard('{Enter}');
    await waitFor(() => expect(all(canvasElement, '[data-slot="chat-text"]').at(-1)).toHaveTextContent('First line second line', { normalizeWhitespace: true }));
    await expect(box).toHaveValue('');
    await waitFor(() => expect(box).toHaveFocus());
    await expect(q(canvasElement, '[data-slot="chat-announce"]')).toBeEmptyDOMElement();
  },
};

/** Editing one's own message: the box takes the focus; Enter saves; the focus goes back to the text box. */
export const EditOwn: Story = {
  loaders: [() => load({ messages: conversation() })],
  play: async ({ canvasElement }) => {
    const list = log(canvasElement);
    const edits = all(canvasElement, '[data-slot="chat-edit"]');
    await userEvent.click(edits[edits.length - 1] as HTMLElement);
    const box = one(canvasElement, '[data-slot="chat-edit-box"] textarea');
    await expect(box).toHaveAccessibleName();
    await waitFor(() => expect(box).toHaveFocus());
    await userEvent.clear(box);
    await userEvent.type(box, 'I fixed the captions of figures 3 and 4.{Enter}');
    await waitFor(() => expect(within(list).queryByRole('textbox')).toBeNull());
    await expect(list).toHaveTextContent('I fixed the captions of figures 3 and 4.');
    await waitFor(() => expect(input(canvasElement)).toHaveFocus());
  },
};

/** Deleting another person's message (an editor may): confirmed first, and said to be for everyone. */
export const ConfirmDelete: Story = {
  loaders: [() => load({ messages: conversation() })],
  play: async ({ canvasElement }) => {
    const list = log(canvasElement);
    const deletes = all(canvasElement, `[data-slot="chat-group"][data-author="${BOB.id}"] [data-slot="chat-delete"]`);
    await expect(deletes[0]).toHaveAccessibleName(/Bob/);
    await userEvent.click(deletes[0] as HTMLElement);
    const dialog = await within(canvasElement.ownerDocument.body).findByRole('alertdialog');
    await expect(dialog).toHaveAttribute('data-slot', 'chat-confirm-delete');
    await expect(dialog).toHaveTextContent('Bob');
    await expect(list).toBeVisible();
  },
};

/** Deleted after the confirmation: gone, and the focus is back in the text box. */
export const Deleted: Story = {
  loaders: [() => load({ messages: conversation() })],
  play: async ({ canvasElement }) => {
    const list = log(canvasElement);
    await userEvent.click(all(canvasElement, `[data-slot="chat-group"][data-author="${ADA.id}"] [data-slot="chat-delete"]`)[0] as HTMLElement);
    const dialog = await within(canvasElement.ownerDocument.body).findByRole('alertdialog');
    await userEvent.click(one(dialog, '[data-slot="chat-confirm-delete-action"]'));
    await waitFor(() => expect(list).not.toHaveTextContent('On it.'));
    await waitFor(() => expect(input(canvasElement)).toHaveFocus());
  },
};

/**
 * Scrolled up, a message from someone else arrives: the view stays where it is,
 * "New messages" appears, and the message is announced once.
 */
export const ArrivalWhileScrolledUp: Story = {
  loaders: [() => load({ messages: many(40) })],
  play: async ({ canvasElement, loaded }) => {
    const list = log(canvasElement);
    list.scrollTop = 0;
    list.dispatchEvent(new Event('scroll'));
    await waitFor(() => expect(list.scrollTop).toBe(0));
    loadedChat(loaded).receive(msg(GRACE, 0, 'Figures 3 and 4 look right to me.'));
    await waitFor(() => expect(q(canvasElement, '[data-slot="chat-new-below"]')).not.toBeNull());
    await expect(list.scrollTop).toBe(0);
    await expect(q(canvasElement, '[data-slot="chat-announce"]')).toHaveTextContent(/Grace Okonkwo-Lindqvist.*Figures 3 and 4 look right to me\./);
    await userEvent.click(one(canvasElement, '[data-slot="chat-new-below"]'));
    await waitFor(() => expect(q(canvasElement, '[data-slot="chat-new-below"]')).toBeNull());
  },
};

/** At the bottom, a message from someone else arrives: the view follows it. */
export const ArrivalAtBottom: Story = {
  loaders: [() => load({ messages: many(40) })],
  play: async ({ canvasElement, loaded }) => {
    const list = log(canvasElement);
    loadedChat(loaded).receive(msg(BOB, 0, 'Pushed the new figures.'));
    await waitFor(() => expect(list.scrollHeight - list.scrollTop - list.clientHeight).toBeLessThanOrEqual(2));
    await expect(q(canvasElement, '[data-slot="chat-new-below"]')).toBeNull();
    await expect(q(canvasElement, '[data-slot="chat-announce"]')).toHaveTextContent(/Bob.*Pushed the new figures\./);
  },
};
