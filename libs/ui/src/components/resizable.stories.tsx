import type { Meta, StoryObj } from '@storybook/react-vite';
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from './resizable';

const meta = { title: 'UI/Resizable', component: ResizablePanelGroup } satisfies Meta<typeof ResizablePanelGroup>;
export default meta;
type Story = StoryObj<typeof meta>;

export const ThreePanes: Story = {
  render: () => (
    <div className="h-64 max-w-2xl rounded-lg border">
      <ResizablePanelGroup orientation="horizontal">
        <ResizablePanel defaultSize="20%">
          <div className="p-3 text-sm">Files</div>
        </ResizablePanel>
        <ResizableHandle withHandle aria-label="Resize files" />
        <ResizablePanel defaultSize="40%">
          <div className="p-3 text-sm">Editor</div>
        </ResizablePanel>
        <ResizableHandle withHandle aria-label="Resize editor" />
        <ResizablePanel defaultSize="40%">
          <div className="p-3 text-sm">PDF</div>
        </ResizablePanel>
      </ResizablePanelGroup>
    </div>
  ),
};
