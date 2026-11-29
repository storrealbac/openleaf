import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, userEvent, within } from 'storybook/test';
import { fakeServices } from '../../composition/selftest';
import type { Services } from '../../composition/services';
import { STORY_NOW, withApp } from '../story-support';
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
