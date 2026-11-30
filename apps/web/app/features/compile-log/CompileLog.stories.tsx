import { ENGINE_REPLACED_MESSAGE } from '@core/application';
import type { Diagnostic } from '@core/domain';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { useState } from 'react';
import type { LogTab } from '../../state/workspace';
import { withApp } from '../story-support';
import { CompileLog } from './CompileLog';

const DIAGNOSTICS: Diagnostic[] = [
  { severity: 'error', file: 'main.tex', line: 12, message: 'Undefined control sequence.' },
  { severity: 'error', file: 'main.tex', line: null, message: "LaTeX Error: File `tikzcd.sty' not found." },
  { severity: 'warning', file: 'chapters/intro.tex', line: 40, message: "Citation `knuth84' on page 2 undefined" },
  { severity: 'warning', file: null, line: null, message: 'There were undefined references.' },
  { severity: 'info', file: 'main.tex', line: 30, message: 'Overfull \\hbox (12.3pt too wide) in paragraph' },
];

const LOG = `This is pdfTeX, Version 3.141592653-2.6-1.40.28 (TeX Live 2026) (preloaded format=pdflatex)
(./main.tex
LaTeX2e <2025-11-01>
! Undefined control sequence.
l.12 \\foo

(./chapters/intro.tex)
LaTeX Warning: Citation \`knuth84' on page 2 undefined on input line 40.
)
Output written on main.pdf (3 pages, 48211 bytes).`;

function Harness({ tab: initial, diagnostics }: { tab: LogTab; diagnostics: readonly Diagnostic[] | null }) {
  const [open, setOpen] = useState(true);
  const [tab, setTab] = useState<LogTab>(initial);
  return (
    <div style={{ height: 360, width: 560 }} className="border">
      <CompileLog diagnostics={diagnostics} log={diagnostics ? LOG : null} open={open} tab={tab} onOpenChange={setOpen} onTabChange={setTab} onJump={() => {}} />
    </div>
  );
}

const meta = {
  title: 'App/CompileLog',
  component: Harness,
  tags: ['feature'],
  decorators: [withApp()],
  args: { tab: 'diagnostics', diagnostics: DIAGNOSTICS },
} satisfies Meta<typeof Harness>;
export default meta;
type Story = StoryObj<typeof meta>;

/** Errors first; a diagnostic without a line (a missing package) is shown but cannot be clicked. */
export const Diagnostics: Story = {};
export const RawLog: Story = { args: { tab: 'raw' } };
export const NoErrors: Story = { args: { diagnostics: [] } };
export const BeforeFirstCompile: Story = { args: { diagnostics: null } };
/** A project that asks for LuaLaTeX, compiled with XeLaTeX: one warning on no line says so, in the reader's language; no error is counted. */
export const EngineReplaced: Story = {
  args: { diagnostics: [{ severity: 'warning', file: null, line: null, message: ENGINE_REPLACED_MESSAGE }] },
};
