import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import { fakeServices } from '../../composition/selftest';
import type { Services } from '../../composition/services';
import { STORY_NOW, storyDrive, withApp } from '../story-support';
import { ProjectsScreen } from './ProjectsScreen';

const DAY = 86_400_000;

async function withProjects(names: readonly [string, number][]): Promise<{ services: Services }> {
  let clock = 0;
  const services = fakeServices({ runs: [] }, () => clock);
  for (const [name, age] of names) {
    clock = STORY_NOW - age;
    await services.app.createProject(name);
  }
  return { services };
}

const meta = {
  title: 'App/Projects',
  component: ProjectsScreen,
  tags: ['feature'],
  parameters: { layout: 'fullscreen' },
  decorators: [withApp({ path: '/projects' })],
  render: () => <ProjectsScreen now={() => STORY_NOW} />,
} satisfies Meta<typeof ProjectsScreen>;
export default meta;
type Story = StoryObj<typeof meta>;

/** First visit: no projects yet. */
export const Empty: Story = {
  loaders: [() => withProjects([])],
  play: async ({ canvasElement }) => {
    await within(canvasElement).findByText(/./, { selector: 'h2' });
  },
};

const SOME: [string, number][] = [
  ['Thesis: Habits of the Heron', 3 * DAY],
  ['Conference talk', 2 * 3_600_000],
  ['Notes on Quokkas', 5 * 60_000],
];

export const List: Story = {
  loaders: [() => withProjects(SOME)],
  play: async ({ canvasElement }) => {
    await within(canvasElement).findAllByRole('listitem');
  },
};

export const NewProjectDialog: Story = {
  loaders: [() => withProjects(SOME)],
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await canvas.findAllByRole('listitem');
    const buttons = canvas.getAllByRole('button');
    // The primary button of the header.
    const create = buttons.find((b) => b.querySelector('svg.lucide-file-plus2, svg.lucide-file-plus-2, svg.lucide-file-plus-corner'));
    await userEvent.click(create ?? buttons[buttons.length - 1] ?? canvasElement);
    await expect(await within(canvasElement.ownerDocument.body).findByRole('dialog')).toBeVisible();
  },
};

export const DeleteConfirmation: Story = {
  loaders: [() => withProjects(SOME)],
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const rows = await canvas.findAllByRole('listitem');
    const menu = within(rows[0] ?? canvasElement).getAllByRole('button').at(-1);
    await userEvent.click(menu ?? canvasElement);
    const body = within(canvasElement.ownerDocument.body);
    const items = await body.findAllByRole('menuitem');
    await userEvent.click(items.at(-1) ?? canvasElement);
    await expect(await body.findByRole('alertdialog')).toBeVisible();
  },
};

type DriveCase = 'signed-out' | 'loading' | 'failed' | 'empty' | 'projects';

/**
 * Projects with Google Drive configured. "Thesis" is saved to Drive, the others
 * only here; with `projects`, two more are in Drive from another device.
 */
async function withDrive(state: DriveCase): Promise<{ services: Services }> {
  let clock = 0;
  const drive = storyDrive({ signedIn: state !== 'signed-out', clock: () => clock });
  const services = fakeServices({ runs: [] }, () => clock, drive);
  const ids: string[] = [];
  for (const [name, age] of SOME) {
    clock = STORY_NOW - age;
    ids.push(await services.app.createProject(name));
  }
  const thesis = ids[0];
  if (state !== 'signed-out' && thesis !== undefined) {
    clock = STORY_NOW - 3 * DAY;
    const session = await services.app.openProject(thesis);
    await session.linkToRemote();
    await session.close();
  }
  if (state === 'projects') {
    clock = STORY_NOW - 40 * 60_000;
    drive.remote.seed('Grant proposal: Quokka habitats.texproj', new Uint8Array(182_340));
    clock = STORY_NOW - 9 * DAY;
    drive.remote.seed('Lecture notes.texproj', new Uint8Array(1_204_000));
  }
  if (state === 'loading') drive.remote.pause();
  if (state === 'failed') drive.remote.failWith('network');
  return { services };
}

const driveShows = (status: string) => async ({ canvasElement }: { canvasElement: HTMLElement }) => {
  const canvas = within(canvasElement);
  await canvas.findAllByRole('listitem');
  await waitFor(() => expect(canvasElement.querySelector('[data-slot="drive-section"]')?.getAttribute('data-status')).toBe(status));
  // Each project row says where it is saved once the links are read.
  await waitFor(() => expect(canvasElement.querySelector('li[data-remote]')).not.toBeNull());
};

/** Drive configured, signed out: the section asks to sign in and lists nothing. */
export const DriveSignedOut: Story = { loaders: [() => withDrive('signed-out')], play: driveShows('signed-out') };

/** Signed in, Drive still answering. */
export const DriveLoading: Story = { loaders: [() => withDrive('loading')], play: driveShows('loading') };

/** Drive could not be reached. */
export const DriveFailed: Story = { loaders: [() => withDrive('failed')], play: driveShows('failed') };

/** Everything in Drive is already here. */
export const DriveEmpty: Story = { loaders: [() => withDrive('empty')], play: driveShows('ready') };

/** Two projects in Drive that are not here yet, each with Open; "Thesis" shows as saved in Drive. */
export const DriveWithProjects: Story = {
  loaders: [() => withDrive('projects')],
  play: async (context) => {
    await driveShows('ready')(context);
    await expect(context.canvasElement.querySelectorAll('li[data-remote-id]').length).toBe(2);
    await expect(context.canvasElement.querySelector('li[data-remote="linked"]')).not.toBeNull();
  },
};

/** The row menu of a project only in this browser offers to save it to Drive. */
export const SaveToDriveMenu: Story = {
  loaders: [() => withDrive('empty')],
  play: async ({ canvasElement }) => {
    await driveShows('ready')({ canvasElement });
    const rows = canvasElement.querySelectorAll<HTMLElement>('li[data-remote="local"]');
    const menu = within(rows[0] ?? canvasElement).getAllByRole('button').at(-1);
    await userEvent.click(menu ?? canvasElement);
    const items = await within(canvasElement.ownerDocument.body).findAllByRole('menuitem');
    await expect(items.length).toBe(3);
  },
};
