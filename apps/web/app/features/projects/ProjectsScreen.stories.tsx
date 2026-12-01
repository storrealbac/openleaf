import { TAG_COLORS, withProjectsArchived, withProjectsTagged, withProjectsTrashed, withTag, type Organization } from '@core/domain';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import { fakeServices } from '../../composition/selftest';
import type { Services } from '../../composition/services';
import { STORY_NOW, storyDrive, withApp } from '../story-support';
import { storyCatalog } from '../templates/story-catalog';
import { ProjectsScreen } from './ProjectsScreen';

// The dashboard in every state: first visit, loading, the full list with Drive
// (yours, shared with you, in Drive only, tags, a long name), signed out, offline,
// a Drive error, nothing found, an empty tag, an empty trash, a selection and its
// actions, the delete or leave confirmations, the tag dialogs, "Show more", and
// the list at 1024 px (German in the feature-de-* projects).

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const PAGE = new Uint8Array(182_340);

type DriveCase = 'none' | 'signed-out' | 'signed-in' | 'loading' | 'offline' | 'error';

interface World {
  drive?: DriveCase;
  /** Projects in this browser: name, age, and whether to save it to Drive. */
  local?: readonly (readonly [string, number, boolean?])[];
  /** Projects in Drive only: name, age, owner (null: this account), can edit. */
  remote?: readonly (readonly [string, number, string | null, boolean?])[];
  /** The organization, from the keys of the projects by name. */
  organize?: (o: Organization, key: (name: string) => string) => Organization;
}

/** A browser's projects, a Drive, and this person's arrangement of them. */
async function world({ drive = 'signed-in', local = [], remote = [], organize }: World): Promise<{ services: Services; google: ReturnType<typeof storyDrive> | undefined }> {
  let clock = STORY_NOW;
  const google = drive === 'none' ? undefined : storyDrive({ signedIn: drive !== 'signed-out', clock: () => clock });
  const services = fakeServices({ runs: [] }, () => clock, google);
  const keys = new Map<string, string>();
  for (const [name, age, inDrive] of local) {
    clock = STORY_NOW - age;
    const id = await services.app.createProject(name);
    keys.set(name, `local:${id}`);
    if (inDrive && google && drive !== 'signed-out') {
      const session = await services.app.openProject(id);
      await session.linkToRemote();
      await session.close();
      const remoteId = (await services.app.listProjects()).find((m) => m.id === id)?.remoteId;
      if (remoteId) keys.set(name, `remote:${remoteId}`);
    }
  }
  for (const [name, age, owner, canEdit] of remote) {
    clock = STORY_NOW - age;
    const meta = google?.remote.seed(`${name}.texproj`, PAGE, { canEdit: canEdit ?? true, ...(owner ? { owner } : {}) });
    if (meta) keys.set(name, `remote:${meta.remoteId}`);
  }
  clock = STORY_NOW;
  if (organize) await services.app.projects.organize((o) => organize(o, (name) => keys.get(name) ?? `missing:${name}`));
  if (google && drive === 'loading') google.remote.pause();
  if (google && drive === 'offline') google.remote.failWith('network');
  if (google && drive === 'error') google.remote.failWith('quota');
  return { services, google };
}

const LOCAL: World['local'] = [
  ['Thesis: Habits of the Heron', 3 * DAY, true],
  ['Conference talk', 2 * HOUR, true],
  ['Notes on Quokkas', 5 * MIN],
  ['A remarkably long project name that someone else chose for a grant proposal about the migration of Arctic terns', 9 * DAY],
  ['Lecture notes', 30 * DAY],
];
const REMOTE: World['remote'] = [
  ['Grant proposal: Quokka habitats', 40 * MIN, 'Bob Babbage', true],
  ['Shared reading list', 6 * DAY, 'Cy Young', false],
];
const TAGS = (o: Organization, key: (name: string) => string): Organization => {
  let n = withTag(o, { name: 'Thesis', color: TAG_COLORS[6] ?? '' }, 'tag-thesis');
  n = withTag(n, { name: 'Teaching', color: TAG_COLORS[4] ?? '' }, 'tag-teaching');
  n = withTag(n, { name: 'Grants and applications 2026', color: TAG_COLORS[1] ?? '' }, 'tag-grants');
  n = withTag(n, { name: 'Unused', color: TAG_COLORS[7] ?? '' }, 'tag-unused');
  n = withProjectsTagged(n, [key('Thesis: Habits of the Heron')], 'tag-thesis', true);
  n = withProjectsTagged(n, [key('Lecture notes'), key('Conference talk')], 'tag-teaching', true);
  n = withProjectsTagged(n, [key('Grant proposal: Quokka habitats'), key('Thesis: Habits of the Heron')], 'tag-grants', true);
  return n;
};
const FULL: World = { local: LOCAL, remote: REMOTE, organize: TAGS };

const meta = {
  title: 'App/Projects',
  component: ProjectsScreen,
  tags: ['feature'],
  parameters: { layout: 'fullscreen' },
  decorators: [withApp({ path: '/projects' })],
  render: () => <ProjectsScreen now={() => STORY_NOW} templates={storyCatalog()} />,
} satisfies Meta<typeof ProjectsScreen>;
export default meta;
type Story = StoryObj<typeof meta>;

const body = (canvasElement: HTMLElement) => within(canvasElement.ownerDocument.body);
const list = (canvasElement: HTMLElement) => {
  const el = canvasElement.querySelector<HTMLElement>('[data-slot="project-list"]');
  if (!el) throw new Error('no project list');
  return el;
};
/** Waits until the list shows this Drive state and `rows` rows. */
const shows = (status: string, rows: number) => async ({ canvasElement }: { canvasElement: HTMLElement }) => {
  await waitFor(() => expect(list(canvasElement)).toHaveAttribute('data-status', status));
  await waitFor(() => expect(canvasElement.querySelectorAll('[data-slot="project-row"]').length).toBe(rows));
};
const row = (canvasElement: HTMLElement, index: number): HTMLElement => {
  const r = canvasElement.querySelectorAll<HTMLElement>('[data-slot="project-row"]')[index];
  if (!r) throw new Error(`no row ${index}`);
  return r;
};
const sideEntry = (canvasElement: HTMLElement, selector: string): HTMLElement => {
  const el = canvasElement.querySelector<HTMLElement>(`[data-slot="side-list"] ${selector}`);
  if (!el) throw new Error(`no side entry ${selector}`);
  return el;
};

/** First visit: no projects anywhere, Drive not configured. */
export const Empty: Story = {
  loaders: [() => world({ drive: 'none' })],
  play: async ({ canvasElement }) => {
    await within(canvasElement).findByText(/./, { selector: '[data-slot="first-visit"] h2' });
  },
};

/** First visit with Drive: no projects, and the list asks to sign in. */
export const EmptySignedOut: Story = {
  loaders: [() => world({ drive: 'signed-out' })],
  play: async ({ canvasElement }) => {
    await waitFor(() => expect(list(canvasElement)).toHaveAttribute('data-status', 'signed-out'));
    await within(canvasElement).findByText(/./, { selector: '[data-slot="first-visit"] h2' });
  },
};

/** Signed in, nothing on this device, Drive still answering. */
export const Loading: Story = {
  loaders: [() => world({ drive: 'loading' })],
  play: async ({ canvasElement }) => {
    await waitFor(() => expect(list(canvasElement)).toHaveAttribute('data-status', 'loading'));
    await expect(canvasElement.querySelector('[aria-busy="true"]')).not.toBeNull();
  },
};

/** This browser's projects drawn while Drive answers. */
export const LoadingDrive: Story = {
  loaders: [() => world({ drive: 'loading', local: LOCAL.slice(2) })],
  play: shows('loading', 3),
};

/** The whole list: yours, shared with you, in Drive only, read-only, tags, a long name. */
export const Dashboard: Story = {
  loaders: [() => world(FULL)],
  play: async (context) => {
    await shows('ready', 7)(context);
    // A name cut with an ellipsis keeps its full text for assistive technology and on hover.
    const long = within(context.canvasElement).getByRole('link', { name: /A remarkably long project name/ });
    await expect(long).toHaveAttribute('title');
  },
};

/** Without Google Drive configured: the device's projects, no owner but "You". */
export const WithoutDrive: Story = {
  loaders: [() => world({ drive: 'none', local: LOCAL, organize: TAGS })],
  play: shows('off', 5),
};

/** Drive configured, signed out: this browser's projects and a sign-in prompt. */
export const SignedOut: Story = {
  loaders: [() => world({ drive: 'signed-out', local: LOCAL })],
  play: shows('signed-out', 5),
};

/** Drive cannot be reached: this browser's projects, and Retry. */
export const Offline: Story = {
  loaders: [() => world({ ...FULL, drive: 'offline' })],
  play: async (context) => {
    await waitFor(() => expect(list(context.canvasElement)).toHaveAttribute('data-status', 'offline'));
    await expect(await within(context.canvasElement).findByRole('alert')).toBeVisible();
  },
};

/** Back online after Drive could not be reached: the list is read again without a click on Retry. */
export const BackOnline: Story = {
  loaders: [() => world({ ...FULL, drive: 'offline' })],
  play: async (context) => {
    await waitFor(() => expect(list(context.canvasElement)).toHaveAttribute('data-status', 'offline'));
    (context.loaded as Awaited<ReturnType<typeof world>>).google?.remote.failWith(null);
    window.dispatchEvent(new Event('online'));
    await shows('ready', 7)(context);
  },
};

/** Drive answered with an error. */
export const DriveError: Story = {
  loaders: [() => world({ ...FULL, drive: 'error' })],
  play: async (context) => {
    await waitFor(() => expect(list(context.canvasElement)).toHaveAttribute('data-status', 'failed'));
    await expect(await within(context.canvasElement).findByRole('alert')).toBeVisible();
  },
};

/** Sorted by owner: yours first, then by the owner's name. */
export const SortedByOwner: Story = {
  loaders: [() => world(FULL)],
  play: async (context) => {
    await shows('ready', 7)(context);
    const header = context.canvasElement.querySelector<HTMLElement>('button[data-sort="owner"]');
    await userEvent.click(header ?? context.canvasElement);
    await expect(header?.closest('th')).toHaveAttribute('aria-sort', 'ascending');
  },
};

/** A search that finds nothing, in any case and accents. */
export const NothingFound: Story = {
  loaders: [() => world(FULL)],
  play: async (context) => {
    await shows('ready', 7)(context);
    await userEvent.type(within(context.canvasElement).getByRole('searchbox'), 'Pélican');
    await waitFor(() => expect(context.canvasElement.querySelector('[data-slot="list-empty"]')).toHaveAttribute('data-kind', 'no-match'));
  },
};

/** Search narrows the list without regard to case and accents. */
export const Searching: Story = {
  loaders: [() => world(FULL)],
  play: async (context) => {
    await shows('ready', 7)(context);
    await userEvent.type(within(context.canvasElement).getByRole('searchbox'), 'QUOKKA');
    await waitFor(() => expect(context.canvasElement.querySelectorAll('[data-slot="project-row"]').length).toBe(2));
  },
};

/** A tag with no projects. */
export const EmptyTag: Story = {
  loaders: [() => world(FULL)],
  play: async (context) => {
    await shows('ready', 7)(context);
    await userEvent.click(sideEntry(context.canvasElement, '[data-tag="tag-unused"]'));
    await waitFor(() => expect(context.canvasElement.querySelector('[data-slot="list-empty"]')).toHaveAttribute('data-kind', 'tag'));
  },
};

/** A tag's list. */
export const TagList: Story = {
  loaders: [() => world(FULL)],
  play: async (context) => {
    await shows('ready', 7)(context);
    await userEvent.click(sideEntry(context.canvasElement, '[data-tag="tag-teaching"]'));
    await waitFor(() => expect(context.canvasElement.querySelectorAll('[data-slot="project-row"]').length).toBe(2));
  },
};

/** The trash, empty: it says nothing is deleted on its own. */
export const EmptyTrash: Story = {
  loaders: [() => world(FULL)],
  play: async (context) => {
    await shows('ready', 7)(context);
    await userEvent.click(sideEntry(context.canvasElement, '[data-list="trashed"]'));
    await waitFor(() => expect(context.canvasElement.querySelector('[data-slot="list-empty"]')).toHaveAttribute('data-kind', 'trashed'));
  },
};

/** The archive with two projects. */
export const Archived: Story = {
  loaders: [() => world({ ...FULL, organize: (o, key) => withProjectsArchived(TAGS(o, key), [key('Lecture notes'), key('Shared reading list')], true) })],
  play: async (context) => {
    await shows('ready', 5)(context);
    await userEvent.click(sideEntry(context.canvasElement, '[data-list="archived"]'));
    await waitFor(() => expect(context.canvasElement.querySelectorAll('[data-slot="project-row"]').length).toBe(2));
  },
};

/** Two rows selected: the bar of actions says how many. */
export const Selection: Story = {
  loaders: [() => world(FULL)],
  play: async (context) => {
    await shows('ready', 7)(context);
    await userEvent.click(within(row(context.canvasElement, 0)).getByRole('checkbox'));
    await userEvent.click(within(row(context.canvasElement, 2)).getByRole('checkbox'));
    await expect(context.canvasElement.querySelector('[data-slot="selection-bar"]')).not.toBeNull();
    const all = context.canvasElement.querySelector<HTMLInputElement>('thead input[type="checkbox"]');
    await expect(all?.indeterminate).toBe(true);
  },
};

/** The Tags menu of a selection: one tag on both, one on some. */
export const TagsMenu: Story = {
  loaders: [() => world(FULL)],
  play: async (context) => {
    await shows('ready', 7)(context);
    const rows = context.canvasElement.querySelectorAll<HTMLElement>('[data-slot="project-row"]');
    for (const r of rows) {
      if (/Thesis|Conference/.test(r.textContent ?? '')) await userEvent.click(within(r).getByRole('checkbox'));
    }
    const trigger = context.canvasElement.querySelector<HTMLElement>('[data-slot="selection-tags"]');
    await userEvent.click(trigger ?? context.canvasElement);
    const items = await body(context.canvasElement).findAllByRole('menuitemcheckbox');
    await expect(items.length).toBe(4);
  },
};

/** A row's menu. */
export const RowMenu: Story = {
  loaders: [() => world(FULL)],
  play: async (context) => {
    await shows('ready', 7)(context);
    await userEvent.click(within(row(context.canvasElement, 0)).getAllByRole('button').at(-1) ?? context.canvasElement);
    await expect((await body(context.canvasElement).findAllByRole('menuitem')).length).toBeGreaterThan(3);
  },
};

/** "Make a copy": what the copy keeps and what stays with the original. */
export const CopyDialog: Story = {
  loaders: [() => world(FULL)],
  play: async (context) => {
    await shows('ready', 7)(context);
    await userEvent.click(within(row(context.canvasElement, 0)).getAllByRole('button').at(-1) ?? context.canvasElement);
    const items = await body(context.canvasElement).findAllByRole('menuitem');
    const copy = items.find((i) => i.querySelector('svg.lucide-copy'));
    await userEvent.click(copy ?? context.canvasElement);
    await expect(await body(context.canvasElement).findByRole('dialog')).toBeVisible();
  },
};

const TRASH = (o: Organization, key: (name: string) => string): Organization =>
  withProjectsTrashed(TAGS(o, key), [key('Thesis: Habits of the Heron'), key('Notes on Quokkas'), key('Grant proposal: Quokka habitats')], true);

/** The trash list with yours (in Drive and only here) and someone else's. */
export const Trash: Story = {
  loaders: [() => world({ ...FULL, organize: TRASH })],
  play: async (context) => {
    await shows('ready', 4)(context);
    await userEvent.click(sideEntry(context.canvasElement, '[data-list="trashed"]'));
    await waitFor(() => expect(context.canvasElement.querySelectorAll('[data-slot="project-row"]').length).toBe(3));
  },
};

/** A mixed selection in the trash: "Delete or leave", with a confirmation that counts each kind. */
export const DeleteOrLeave: Story = {
  loaders: [() => world({ ...FULL, organize: TRASH })],
  play: async (context) => {
    await shows('ready', 4)(context);
    await userEvent.click(sideEntry(context.canvasElement, '[data-list="trashed"]'));
    await waitFor(() => expect(context.canvasElement.querySelectorAll('[data-slot="project-row"]').length).toBe(3));
    await userEvent.click(context.canvasElement.querySelector<HTMLElement>('thead input[type="checkbox"]') ?? context.canvasElement);
    const bar = context.canvasElement.querySelector<HTMLElement>('[data-slot="selection-bar"]');
    const buttons = within(bar ?? context.canvasElement).getAllByRole('button');
    // The destructive one, before "Clear selection".
    await userEvent.click(buttons.at(-2) ?? context.canvasElement);
    const dialog = await body(context.canvasElement).findByRole('alertdialog');
    await expect(dialog).toHaveAttribute('data-verb', 'mixed');
    await expect(dialog.querySelectorAll('[data-kind]').length).toBe(3);
  },
};

/** Deleting your own Drive project: its file goes to Drive's trash for 30 days. */
export const DeleteFromDrive: Story = {
  loaders: [() => world({ ...FULL, organize: TRASH })],
  play: async (context) => {
    await shows('ready', 4)(context);
    await userEvent.click(sideEntry(context.canvasElement, '[data-list="trashed"]'));
    await waitFor(() => expect(context.canvasElement.querySelectorAll('[data-slot="project-row"]').length).toBe(3));
    const thesis = [...context.canvasElement.querySelectorAll<HTMLElement>('[data-slot="project-row"]')].find((r) => /Thesis/.test(r.textContent ?? ''));
    await userEvent.click(within(thesis ?? context.canvasElement).getAllByRole('button').at(-1) ?? context.canvasElement);
    const items = await body(context.canvasElement).findAllByRole('menuitem');
    await userEvent.click(items.at(-1) ?? context.canvasElement);
    const dialog = await body(context.canvasElement).findByRole('alertdialog');
    await expect(dialog).toHaveAttribute('data-verb', 'delete');
    await expect(dialog.querySelector('[data-kind="delete-drive"]')).not.toBeNull();
  },
};

/** Leaving someone else's project: nothing changes for its owner. */
export const Leave: Story = {
  loaders: [() => world({ ...FULL, organize: TRASH })],
  play: async (context) => {
    await shows('ready', 4)(context);
    await userEvent.click(sideEntry(context.canvasElement, '[data-list="trashed"]'));
    await waitFor(() => expect(context.canvasElement.querySelectorAll('[data-slot="project-row"]').length).toBe(3));
    const grant = [...context.canvasElement.querySelectorAll<HTMLElement>('[data-slot="project-row"]')].find((r) => /Grant/.test(r.textContent ?? ''));
    await userEvent.click(within(grant ?? context.canvasElement).getAllByRole('button').at(-1) ?? context.canvasElement);
    const items = await body(context.canvasElement).findAllByRole('menuitem');
    await userEvent.click(items.at(-1) ?? context.canvasElement);
    const dialog = await body(context.canvasElement).findByRole('alertdialog');
    await expect(dialog).toHaveAttribute('data-verb', 'leave');
  },
};

/** "New tag" with a name another tag has: refused, and it says why. */
export const NewTagRefused: Story = {
  loaders: [() => world(FULL)],
  play: async (context) => {
    await shows('ready', 7)(context);
    await userEvent.click(sideEntry(context.canvasElement, '[data-new-tag]'));
    const dialog = await body(context.canvasElement).findByRole('dialog');
    await userEvent.type(within(dialog).getByRole('textbox'), '  THESIS ');
    await userEvent.keyboard('{Enter}');
    await expect(await within(dialog).findByRole('alert')).toBeVisible();
  },
};

/** Changing a tag's colour: the colours are named radio buttons. */
export const TagColour: Story = {
  loaders: [() => world(FULL)],
  play: async (context) => {
    await shows('ready', 7)(context);
    await userEvent.click(sideEntry(context.canvasElement, '[data-tag-options="tag-thesis"]'));
    const items = await body(context.canvasElement).findAllByRole('menuitem');
    await userEvent.click(items[1] ?? context.canvasElement);
    const dialog = await body(context.canvasElement).findByRole('dialog');
    await waitFor(() => expect(within(dialog).getAllByRole('radio').find((r) => (r as HTMLInputElement).checked)).toHaveFocus());
  },
};

/** Deleting a tag asks first and says how many projects carry it. */
export const DeleteTag: Story = {
  loaders: [() => world(FULL)],
  play: async (context) => {
    await shows('ready', 7)(context);
    await userEvent.click(sideEntry(context.canvasElement, '[data-tag-options="tag-grants"]'));
    const items = await body(context.canvasElement).findAllByRole('menuitem');
    await userEvent.click(items.at(-1) ?? context.canvasElement);
    await expect(await body(context.canvasElement).findByRole('alertdialog')).toBeVisible();
  },
};

/** "New project": a blank project by name, or a template instead. */
export const NewProject: Story = {
  loaders: [() => world(FULL)],
  play: async (context) => {
    await shows('ready', 7)(context);
    await userEvent.click(context.canvasElement.querySelector<HTMLElement>('[data-new-project]') ?? context.canvasElement);
    const dialog = await body(context.canvasElement).findByRole('dialog');
    await expect(dialog.querySelector('[data-slot="from-template"]')).not.toBeNull();
  },
};

/** "Start from a template instead": the gallery opens in place of the name dialog. */
export const FromTemplate: Story = {
  loaders: [() => world(FULL)],
  play: async (context) => {
    await shows('ready', 7)(context);
    await userEvent.click(context.canvasElement.querySelector<HTMLElement>('[data-new-project]') ?? context.canvasElement);
    const dialog = await body(context.canvasElement).findByRole('dialog');
    await userEvent.click(dialog.querySelector<HTMLElement>('[data-slot="from-template"]') ?? dialog);
    await waitFor(() => expect(context.canvasElement.ownerDocument.querySelector('[data-slot="template-gallery"]')).not.toBeNull());
    const gallery = context.canvasElement.ownerDocument.querySelector<HTMLElement>('[data-slot="template-gallery"]');
    await within(gallery ?? context.canvasElement).findAllByRole('listitem');
    await waitFor(() => {
      for (const img of gallery?.querySelectorAll('img') ?? []) expect(img.complete).toBe(true);
    });
  },
};

/** 45 projects: 20 shown, then "Show more". */
export const ShowMore: Story = {
  loaders: [() => world({ drive: 'none', local: Array.from({ length: 45 }, (_, i) => [`Chapter ${i + 1}`, (i + 1) * HOUR] as const) })],
  play: async (context) => {
    await shows('off', 20)(context);
    const more = [...context.canvasElement.querySelectorAll('section button')].at(-1) as HTMLElement;
    await userEvent.click(more);
    await waitFor(() => expect(context.canvasElement.querySelectorAll('[data-slot="project-row"]').length).toBe(40));
    // Focus goes to the first new row.
    await expect(within(row(context.canvasElement, 20)).getByRole('checkbox')).toHaveFocus();
  },
};

/** The dashboard in a 1024 px wide window (German in the feature-de-* projects): nothing pushed out of view. */
export const Width1024: Story = {
  loaders: [() => world(FULL)],
  render: () => (
    <div style={{ width: 1024 }}>
      <ProjectsScreen now={() => STORY_NOW} templates={storyCatalog()} />
    </div>
  ),
  play: async (context) => {
    await shows('ready', 7)(context);
    const main = context.canvasElement.querySelector('main');
    await expect(main?.scrollWidth).toBeLessThanOrEqual((main?.clientWidth ?? 0) + 1);
    const table = context.canvasElement.querySelector('table');
    await expect(table?.scrollWidth).toBeLessThanOrEqual((table?.parentElement?.clientWidth ?? 0) + 1);
  },
};
