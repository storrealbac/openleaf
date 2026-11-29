import type { ProjectSession } from '@core/application';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, within } from 'storybook/test';
import { fakeServices } from '../../composition/selftest';
import { useWorkspaceStore } from '../../state/workspace';
import { useFiles, useSettings } from '../workspace/hooks';
import { withApp } from '../story-support';
import { FileTree } from './FileTree';

async function project(setup: (session: ProjectSession) => Promise<void> | void, emptyFolders: string[] = []) {
  const services = fakeServices({ runs: [] });
  const id = await services.app.createProject('Tree');
  const session = await services.app.openProject(id);
  session.setAutoCompile(false);
  await setup(session);
  useWorkspaceStore.getState().reset('main.tex');
  for (const f of emptyFolders) useWorkspaceStore.getState().addEmptyFolder(f);
  return { services, session };
}

function Harness({ session, width = 280 }: { session: ProjectSession; width?: number }) {
  const files = useFiles(session.document);
  const settings = useSettings(session.document);
  return (
    <div style={{ height: 420, width }} className="border">
      <FileTree session={session} files={files} mainFile={settings.mainFile} onOpen={(p) => useWorkspaceStore.getState().open(p, true)} onBeforeRename={() => {}} />
    </div>
  );
}

const meta = {
  title: 'App/FileTree',
  tags: ['feature'],
  decorators: [withApp()],
  render: (args: { width?: number }, context) => <Harness session={(context.loaded as { session: ProjectSession }).session} {...args} />,
} satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

export const Project: Story = {
  loaders: [
    () =>
      project(async (s) => {
        s.document.createText('chapters/introduction.tex', 'Intro\n');
        s.document.createText('chapters/background.tex', 'Background\n');
        s.document.createText('references.bib', '@book{k, title={T}}\n');
        await s.addBinary('figures/heron.png', new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]));
      }),
  ],
};

export const EmptyFolder: Story = {
  loaders: [() => project(() => {}, ['figures'])],
};

export const NoFiles: Story = {
  loaders: [() => project((s) => s.document.remove('main.tex'))],
};

/**
 * A narrow file pane (the tree near its minimum width): the main file's name
 * is shown in full; the "Main file" badge gives way first.
 */
export const NarrowPane: Story = {
  args: { width: 128 },
  loaders: [() => project(() => {})],
  play: async ({ canvasElement }) => {
    await canvasElement.ownerDocument.fonts.ready;
    const label = within(canvasElement).getByText('main.tex', { selector: 'span' });
    // The text's own width against its box (scrollWidth rounds away a cut of under a pixel,
    // which already shows an ellipsis).
    const range = canvasElement.ownerDocument.createRange();
    range.selectNodeContents(label);
    await expect(range.getBoundingClientRect().width).toBeLessThanOrEqual(label.getBoundingClientRect().width);
  },
};
