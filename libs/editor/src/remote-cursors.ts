import { Facet, StateEffect, StateField, type Extension, type Range, type Text } from '@codemirror/state';
import { Decoration, EditorView, ViewPlugin, WidgetType, type DecorationSet } from '@codemirror/view';

export interface RemoteCursor { id: string; name: string; color: string; anchor: number; head: number }
export interface RemoteCursorSource {
  current(): readonly RemoteCursor[];
  subscribe(listener: () => void): () => void;
}

export const MAX_LABEL_LENGTH = 40;
const HEX = /^#[0-9a-f]{6}$/i;
const SHORT_HEX = /^#[0-9a-f]{3}$/i;
const FALLBACK_COLOR = '#868e96';
const SELECTION_ALPHA = '40';

export function cleanColor(color: string): string {
  if (HEX.test(color)) return color.toLowerCase();
  if (SHORT_HEX.test(color)) return `#${[...color.slice(1).toLowerCase()].map((c) => c + c).join('')}`;
  return FALLBACK_COLOR;
}

// eslint-disable-next-line no-control-regex
export const HIDDEN = /[\u0000-\u001f\u007f-\u009f؜‎‏‪-‮⁦-⁩]/g;

export function cleanName(name: string, max = MAX_LABEL_LENGTH): string {
  const cut = Array.from(name.replace(HIDDEN, '').trim()).slice(0, max).join('');
  return cut === '' ? '?' : cut;
}

export function luminance(colour: string): number {
  const hex = cleanColor(colour);
  const channel = (i: number) => {
    const v = parseInt(hex.slice(i, i + 2), 16) / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
}

export function labelTextColor(background: string): string {
  const l = luminance(cleanColor(background));
  return (l + 0.05) / 0.05 >= 1.05 / (l + 0.05) ? '#000000' : '#ffffff';
}

class CaretWidget extends WidgetType {
  constructor(
    readonly name: string,
    readonly color: string,
    readonly below: boolean,
  ) {
    super();
  }

  override eq(other: CaretWidget): boolean {
    return other.name === this.name && other.color === this.color && other.below === this.below;
  }

  toDOM(): HTMLElement {
    const caret = document.createElement('span');
    caret.className = this.below ? 'cm-remoteCaret cm-remoteCaret-below' : 'cm-remoteCaret';
    caret.setAttribute('aria-hidden', 'true');
    caret.style.borderLeftColor = this.color;
    const label = document.createElement('span');
    label.className = 'cm-remoteCaretLabel';
    label.style.backgroundColor = this.color;
    label.style.color = labelTextColor(this.color);
    label.textContent = this.name;
    caret.append(label);
    return caret;
  }

  override ignoreEvent(): boolean {
    return true;
  }
}

const setCursors = StateEffect.define<readonly RemoteCursor[]>();

type CaretPlace = (pos: number) => { pos: number; side: -1 | 1 };

export const visibleCaretPlace = Facet.define<CaretPlace, CaretPlace | null>({ combine: (values) => values.at(-1) ?? null });

const cursorsField = StateField.define<readonly RemoteCursor[]>({
  create: () => [],
  update(cursors, tr) {
    let next = cursors;
    if (tr.docChanged && next.length > 0) {
      next = next.map((c) => ({ ...c, anchor: tr.changes.mapPos(c.anchor), head: tr.changes.mapPos(c.head) }));
    }
    for (const e of tr.effects) {
      if (!e.is(setCursors)) continue;
      const length = tr.newDoc.length;
      const valid = (n: number) => Number.isInteger(n) && n >= 0 && n <= length;
      next = e.value
        .filter((c) => valid(c.anchor) && valid(c.head))
        .map((c) => ({ id: String(c.id), name: cleanName(String(c.name)), color: cleanColor(String(c.color)), anchor: c.anchor, head: c.head }));
    }
    return next;
  },
  provide: (field) =>
    EditorView.decorations.compute([field, visibleCaretPlace], (state) => decorationsFor(state.field(field), state.doc, state.facet(visibleCaretPlace))),
});

function decorationsFor(cursors: readonly RemoteCursor[], doc: Text, place: CaretPlace | null): DecorationSet {
  if (cursors.length === 0) return Decoration.none;
  const ranges: Range<Decoration>[] = [];
  for (const c of cursors) {
    const from = Math.min(c.anchor, c.head);
    const to = Math.max(c.anchor, c.head);
    if (from < to) {
      ranges.push(Decoration.mark({ class: 'cm-remoteSelection', attributes: { style: `background-color: ${c.color}${SELECTION_ALPHA}` } }).range(from, to));
    }
    const at = place ? place(c.head) : { pos: c.head, side: 1 as const };
    const below = doc.lineAt(at.pos).number === 1;
    ranges.push(Decoration.widget({ widget: new CaretWidget(c.name, c.color, below), side: at.side }).range(at.pos));
  }
  return Decoration.set(ranges, true);
}

const theme = EditorView.baseTheme({
  '.cm-remoteCaret': {
    position: 'relative',
    display: 'inline-block',
    width: '0',
    height: '1.2em',
    verticalAlign: 'text-bottom',
    borderLeft: '2px solid',
    marginLeft: '-1px',
    marginRight: '-1px',
    pointerEvents: 'none',
  },
  '.cm-remoteCaretLabel': {
    position: 'absolute',
    left: '-2px',
    bottom: '100%',
    padding: '0 4px',
    borderRadius: '3px 3px 3px 0',
    fontFamily: 'ui-sans-serif, system-ui, sans-serif',
    fontSize: '11px',
    fontWeight: '600',
    lineHeight: '16px',
    whiteSpace: 'nowrap',
    userSelect: 'none',
    zIndex: '10',
  },
  '.cm-remoteCaret-below .cm-remoteCaretLabel': { bottom: 'auto', top: '100%', borderRadius: '0 3px 3px 3px' },
});

export function remoteCursorsExtension(source: RemoteCursorSource): Extension {
  const reader = ViewPlugin.define((view) => {
    let scheduled = false;
    let destroyed = false;
    const schedule = (): void => {
      if (scheduled) return;
      scheduled = true;
      queueMicrotask(() => {
        scheduled = false;
        if (destroyed) return;
        view.dispatch({ effects: setCursors.of(source.current()) });
      });
    };
    const unsubscribe = source.subscribe(schedule);
    schedule();
    return {
      destroy() {
        destroyed = true;
        unsubscribe();
      },
    };
  });
  return [cursorsField, reader, theme];
}
