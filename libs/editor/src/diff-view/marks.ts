import { getChunks, getOriginalDoc, type Chunk } from '@codemirror/merge';
import { RangeSet, RangeSetBuilder, type EditorState, type Extension, type Range, type Text } from '@codemirror/state';
import {
  Decoration,
  gutter,
  GutterMarker,
  ViewPlugin,
  WidgetType,
  type DecorationSet,
  type EditorView,
  type ViewUpdate,
} from '@codemirror/view';
import { chunkLines } from './texts';

/*
 * A change is told by more than colour (WCAG 1.4.1):
 * - a sign in a gutter of its own, `+` beside each added line and `−` beside each removed
 *   one (the package's own change gutter is a 3px coloured bar, so it is turned off with
 *   `gutter: false`: https://codemirror.net/docs/ref/#merge.MergeConfig.gutter);
 * - text for assistive technology at the start of each changed line ("Added line",
 *   "Removed line", through EditorState.phrases), in an element that is visually hidden
 *   but read by screen readers. Gutters are aria-hidden in CodeMirror, so the gutter
 *   signs alone would not reach them.
 * The package also wraps changed text in <ins> and <del>, which some screen readers
 * announce as well.
 */

export const ADDED_PHRASE = 'Added line';
export const REMOVED_PHRASE = 'Removed line';

type Sign = 'added' | 'removed';

function signElement(sign: Sign): HTMLElement {
  const el = document.createElement('span');
  el.dataset['sign'] = sign;
  el.textContent = sign === 'added' ? '+' : '−';
  return el;
}

class SignMarker extends GutterMarker {
  constructor(readonly sign: Sign) {
    super();
  }
  override eq(other: GutterMarker): boolean {
    return other instanceof SignMarker && other.sign === this.sign;
  }
  override toDOM(): Node {
    return signElement(this.sign);
  }
}

const ADDED = new SignMarker('added');
const REMOVED = new SignMarker('removed');

/** Sizes the gutter before any sign is shown (CodeMirror renders it hidden). */
const SPACER = new (class extends GutterMarker {
  override toDOM(): Node {
    return document.createTextNode('+');
  }
})();

/** One `−` per line of a removed block in the unified view (a single widget holds them all). */
class RemovedBlockMarker extends GutterMarker {
  constructor(readonly lines: number) {
    super();
  }
  override eq(other: GutterMarker): boolean {
    return other instanceof RemovedBlockMarker && other.lines === this.lines;
  }
  override toDOM(): Node {
    const box = document.createElement('div');
    for (let i = 0; i < this.lines; i++) box.appendChild(signElement('removed')).style.display = 'block';
    return box;
  }
}

/**
 * Visually hidden text, read by screen readers. Rendered as a text node, never as markup.
 * Its own `dir` keeps it out of the line's `dir="auto"` detection, so a right-to-left
 * line stays right to left after the (left-to-right) words "Added line".
 */
export function srOnlyElement(text: string): HTMLElement {
  const el = document.createElement('span');
  el.className = 'cm-diffSr';
  el.dir = 'auto';
  el.textContent = `${text} `;
  return el;
}

class SrText extends WidgetType {
  constructor(readonly text: string) {
    super();
  }
  override eq(other: SrText): boolean {
    return other.text === this.text;
  }
  override toDOM(): HTMLElement {
    return srOnlyElement(this.text);
  }
}

function sideOf(state: EditorState): Sign | null {
  const info = getChunks(state);
  if (!info) return null;
  return info.side === 'a' ? 'removed' : 'added';
}

function chunkRange(chunk: Chunk, sign: Sign): [number, number] {
  return sign === 'removed' ? [chunk.fromA, chunk.toA] : [chunk.fromB, chunk.toB];
}

/** Line starts of the changed lines of this side that fall in the viewport. */
function changedLineStarts(doc: Text, chunks: readonly Chunk[], sign: Sign, from: number, to: number): number[] {
  const out: number[] = [];
  for (const chunk of chunks) {
    const [start, end] = chunkRange(chunk, sign);
    if (start >= to) break;
    if (start >= end || end <= from) continue;
    const last = Math.min(doc.length, Math.max(start, end - 1));
    for (let pos = Math.max(start, doc.lineAt(Math.max(from, start)).from); pos <= last; ) {
      const line = doc.lineAt(pos);
      out.push(line.from);
      if (line.to >= last || line.to + 1 > to) break;
      pos = line.to + 1;
    }
  }
  return out;
}

interface Marks {
  decorations: DecorationSet;
  signs: RangeSet<GutterMarker>;
}

/**
 * Each line takes the direction of its first strong character (`dir="auto"`), so a
 * right-to-left line reads right to left. CodeMirror reads the direction from the DOM
 * when perLineTextDirection is on (https://codemirror.net/docs/ref/#view.EditorView^perLineTextDirection),
 * so cursor motion follows it.
 */
const AUTO_DIRECTION = Decoration.line({ attributes: { dir: 'auto' } });

function buildMarks(view: EditorView): Marks {
  const sign = sideOf(view.state);
  const chunks = getChunks(view.state)?.chunks ?? [];
  const doc = view.state.doc;
  const deco: Range<Decoration>[] = [];
  const signs = new RangeSetBuilder<GutterMarker>();
  for (const { from, to } of view.visibleRanges) {
    for (let pos = from; pos <= to; ) {
      const line = doc.lineAt(pos);
      deco.push(AUTO_DIRECTION.range(line.from));
      pos = line.to + 1;
    }
  }
  if (sign) {
    const text = view.state.phrase(sign === 'added' ? ADDED_PHRASE : REMOVED_PHRASE);
    const widget = Decoration.widget({ widget: new SrText(text), side: -1 });
    const marker = sign === 'added' ? ADDED : REMOVED;
    for (const { from, to } of view.visibleRanges) {
      for (const start of changedLineStarts(doc, chunks, sign, from, to)) {
        deco.push(widget.range(start));
        signs.add(start, start, marker);
      }
    }
  }
  return { decorations: Decoration.set(deco, true), signs: signs.finish() };
}

const marksPlugin = ViewPlugin.fromClass(
  class {
    marks: Marks;
    constructor(view: EditorView) {
      this.marks = buildMarks(view);
    }
    update(update: ViewUpdate) {
      if (
        update.docChanged ||
        update.viewportChanged ||
        getChunks(update.startState)?.chunks !== getChunks(update.state)?.chunks
      ) {
        this.marks = buildMarks(update.view);
      }
    }
  },
  { decorations: (p) => p.marks.decorations },
);

/** The sign gutter and the screen reader text, for one side or for the unified view. */
export function diffMarks(unified: boolean): Extension {
  return [
    marksPlugin,
    gutter({
      class: 'cm-diffSigns',
      markers: (view) => view.plugin(marksPlugin)?.marks.signs ?? RangeSet.empty,
      initialSpacer: () => SPACER,
      // In the unified view the removed lines are one block widget above the change
      // (https://codemirror.net/docs/ref/#merge.unifiedMergeView); its gutter element gets
      // one `−` per removed line. Lines do not wrap in the diff, so each sign sits beside its line.
      widgetMarker: (view, widget, block) => {
        if (!unified || (widget as { type?: unknown }).type === 'collapsed-unchanged-code') return null;
        const chunks = getChunks(view.state)?.chunks ?? [];
        const chunk = chunks.find((c) => c.fromB === block.from && c.fromA < c.toA);
        if (!chunk) return null;
        return new RemovedBlockMarker(chunkLines(getOriginalDoc(view.state), chunk.fromA, chunk.toA));
      },
    }),
  ];
}

/**
 * The unified view draws removed lines itself, in a widget we cannot decorate. Its
 * `mergeControls` option takes a function that renders the accept and reject controls
 * (https://codemirror.net/docs/ref/#merge.unifiedMergeView^config.mergeControls); the
 * diff shows no controls, so the function returns empty hidden elements, and uses the
 * call to add the screen reader text to each removed line of that widget once it is built.
 */
export function removedLinesText(text: () => string): (type: 'reject' | 'accept') => HTMLElement {
  return (type) => {
    const el = document.createElement('span');
    el.setAttribute('aria-hidden', 'true');
    if (type === 'accept') {
      queueMicrotask(() => {
        const block = el.closest('.cm-deletedChunk');
        if (!block) return;
        for (const line of block.querySelectorAll('.cm-deletedLine')) {
          line.setAttribute('dir', 'auto');
          if (!line.querySelector('.cm-diffSr')) line.prepend(srOnlyElement(text()));
        }
      });
    }
    return el;
  };
}
