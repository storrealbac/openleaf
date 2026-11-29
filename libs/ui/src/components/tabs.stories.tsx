import type { Meta, StoryObj } from '@storybook/react-vite';
import { Tabs, TabsContent, TabsList, TabsTrigger } from './tabs';

const meta = { title: 'UI/Tabs', component: Tabs } satisfies Meta<typeof Tabs>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  render: () => (
    <Tabs defaultValue="diagnostics" className="max-w-md">
      <TabsList>
        <TabsTrigger value="diagnostics">Diagnostics</TabsTrigger>
        <TabsTrigger value="log">Raw log</TabsTrigger>
      </TabsList>
      <TabsContent value="diagnostics">No errors.</TabsContent>
      <TabsContent value="log">This is pdfTeX.</TabsContent>
    </Tabs>
  ),
};
