import type { Meta, StoryObj } from '@storybook/react-vite';
import { withApp } from '../story-support';
import type { Check, CheckRow } from './checks';
import { SelftestScreen } from './SelftestScreen';

const CHECKS: Check[] = [
  { id: 'webassembly', run: async () => ({ ok: true }) },
  { id: 'storage', run: async () => ({ ok: true }) },
  { id: 'crypto', run: async () => ({ ok: true }) },
  { id: 'packageServer', run: async () => ({ ok: true }) },
  { id: 'engineDownload', run: async () => ({ ok: true }) },
  { id: 'compile', run: async () => ({ ok: true }) },
  { id: 'relay', notConfigured: true },
  { id: 'google', notConfigured: true },
];

const PASSED: CheckRow[] = [
  { id: 'webassembly', status: 'pass', ms: 1, details: null },
  { id: 'storage', status: 'pass', ms: 24, details: 'quota 2048 MB, used 31 MB' },
  { id: 'crypto', status: 'pass', ms: 2, details: 'SHA-256' },
  { id: 'packageServer', status: 'pass', ms: 18, details: 'http://localhost:5190 tl2026.1.0-b63c4427d457 (18 ms)' },
  { id: 'engineDownload', status: 'pass', ms: 4120, details: '75.3 MB' },
  { id: 'compile', status: 'pass', ms: 1630, details: '1 pass(es), 412 ms, 14210 bytes' },
  { id: 'relay', status: 'notConfigured', ms: null, details: null },
  { id: 'google', status: 'notConfigured', ms: null, details: null },
];

const FAILED: CheckRow[] = PASSED.map((r) =>
  r.id === 'packageServer'
    ? { ...r, status: 'fail', details: 'Failed to fetch' }
    : r.id === 'engineDownload' || r.id === 'compile'
      ? { ...r, status: 'skipped', ms: null, details: null }
      : r,
);

const meta = {
  title: 'App/Selftest',
  component: SelftestScreen,
  tags: ['feature'],
  parameters: { layout: 'fullscreen' },
  decorators: [withApp({ path: '/selftest' })],
  args: { checks: CHECKS },
} satisfies Meta<typeof SelftestScreen>;
export default meta;
type Story = StoryObj<typeof meta>;

export const NotRun: Story = {};
export const AllPassed: Story = { args: { initial: PASSED } };
export const OneFailed: Story = { args: { initial: FAILED } };
