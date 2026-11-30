import type { CompileChoices, CompileState, PdfBox } from '@core/application';
import type { Diagnostic } from '@core/domain';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { useState } from 'react';
import { expect, waitFor } from 'storybook/test';
import type { LocateNoticeState } from '../compile-tools/LocateNotice';
import { withApp } from '../story-support';
import { PdfPane } from './PdfPane';

// The PDF pane in each state of M4d: a fresh PDF, a kept one, a fresh one with
// errors, the compile choices that are not the default, a located box, and the
// quiet note when a place has no source.

const sampleUrl = new URL('./fixtures/sample.pdf', import.meta.url);

async function samplePdf(): Promise<Uint8Array> {
  return new Uint8Array(await (await fetch(sampleUrl)).arrayBuffer());
}

const ERRORS: Diagnostic[] = [
  { severity: 'error', file: 'main.tex', line: 9, message: 'Undefined control sequence.' },
  { severity: 'error', file: 'chapters/habitat.tex', line: 2, message: 'Missing $ inserted.' },
  { severity: 'warning', file: 'main.tex', line: 14, message: 'Overfull \\hbox (1.2pt too wide) in paragraph' },
];

function done(pdf: Uint8Array, outcome: 'ok' | 'latex-error', pdfFresh: boolean, diagnostics: readonly Diagnostic[] = []): CompileState {
  return { status: 'done', outcome, pdf, pdfFresh, synctex: null, diagnostics, log: '', passes: 2, ms: 812 };
}

/** A paragraph near the top of the sample's first page, in PDF points from the bottom left. */
const BOX: PdfBox = { page: 1, x: 72, y: 560, width: 468, height: 64 };

interface Args {
  build(pdf: Uint8Array): CompileState;
  choices?: CompileChoices;
  highlight?: boolean;
  notice?: LocateNoticeState | null;
}

function Harness({ state, choices: initial, highlight, notice }: { state: CompileState; choices: CompileChoices; highlight: boolean; notice: LocateNoticeState | null }) {
  const [choices, setChoices] = useState(initial);
  return (
    <div style={{ height: 800, width: 560 }} className="border-e">
      <PdfPane
        state={state}
        pdf={state.status === 'done' ? state.pdf : null}
        onRetry={() => undefined}
        onShowLog={() => undefined}
        choices={choices}
        onChoicesChange={(patch) => setChoices((c) => ({ ...c, ...patch }))}
        highlight={highlight ? { box: BOX, token: 1 } : null}
        onLocate={() => undefined}
        locateReady
        notice={notice}
        testHighlightDurationMs={Number.POSITIVE_INFINITY}
      />
    </div>
  );
}

const meta = {
  title: 'App/PDF pane',
  tags: ['feature'],
  parameters: { layout: 'fullscreen' },
  decorators: [withApp({ router: false })],
  loaders: [async () => ({ pdf: await samplePdf() })],
  render: (args: Args, context) => {
    const { pdf } = context.loaded as { pdf: Uint8Array };
    return <Harness state={args.build(pdf)} choices={args.choices ?? { stopOnFirstError: false, draft: false }} highlight={args.highlight ?? false} notice={args.notice ?? null} />;
  },
} satisfies Meta<Args>;
export default meta;
type Story = StoryObj<typeof meta>;

async function pageDrawn(canvasElement: HTMLElement) {
  await waitFor(() => expect(canvasElement.ownerDocument.querySelector('[data-slot="pdf-page"][data-page="1"][data-rendered]')).not.toBeNull(), { timeout: 10_000 });
}

const drawn = async ({ canvasElement }: { canvasElement: HTMLElement }) => pageDrawn(canvasElement);

/** The last compile wrote this PDF and found no error: nothing above it. */
export const FreshPdf: Story = {
  args: { build: (pdf) => done(pdf, 'ok', true) },
  play: drawn,
};

/** The last compile made no PDF (TeX gave up, or "stop at the first error" stopped it): the last good one stays, greyed and said. */
export const KeptPdf: Story = {
  args: { build: (pdf) => done(pdf, 'latex-error', false, ERRORS) },
  play: drawn,
};

/** TeX went on past two errors and wrote this PDF: said, with how many, and not greyed. */
export const PdfWithErrors: Story = {
  args: { build: (pdf) => done(pdf, 'latex-error', true, ERRORS) },
  play: drawn,
};

/** Draft mode is on: said in words above the PDF, with a way to turn it off. */
export const DraftOn: Story = {
  args: { build: (pdf) => done(pdf, 'ok', true), choices: { stopOnFirstError: false, draft: true } },
  play: drawn,
};

/** Both choices away from the default, and the PDF kept after the compile stopped at the first error. */
export const DraftAndStopOnFirstError: Story = {
  args: { build: (pdf) => done(pdf, 'latex-error', false, ERRORS.slice(0, 1)), choices: { stopOnFirstError: true, draft: true } },
  play: drawn,
};

/** "Show in PDF" found this box: it is ringed (held for the screenshot). */
export const LocatedBox: Story = {
  args: { build: (pdf) => done(pdf, 'ok', true), highlight: true },
  play: async ({ canvasElement }) => {
    await pageDrawn(canvasElement);
    await waitFor(() => expect(canvasElement.ownerDocument.querySelector('[data-slot="pdf-highlight"]')).not.toBeNull());
  },
};

/** A double click on a place that comes from a class or package file: a quiet note, not an error. */
export const NothingFoundHere: Story = {
  args: { build: (pdf) => done(pdf, 'ok', true), notice: { where: 'pdf', kind: 'nothing-in-source', token: 1 } },
  play: drawn,
};

/** A jump before the compile's location data was read. */
export const NotReadyYet: Story = {
  args: { build: (pdf) => done(pdf, 'ok', true), notice: { where: 'pdf', kind: 'not-ready', token: 1 } },
  play: drawn,
};
