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

const SPACER = new (class extends GutterMarker {
  override toDOM(): Node {
    return document.createTextNode('+');
  }
})();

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

export function diffMarks(unified: boolean): Extension {
  return [
    marksPlugin,
    gutter({
      class: 'cm-diffSigns',
      markers: (view) => view.plugin(marksPlugin)?.marks.signs ?? RangeSet.empty,
      initialSpacer: () => SPACER,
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
