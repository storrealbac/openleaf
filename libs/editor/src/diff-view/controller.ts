import { getChunks, getOriginalDoc, MergeView, type Chunk, unifiedMergeView, type DiffConfig } from '@codemirror/merge';
import { EditorSelection, EditorState, Text, type Extension } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { commonExtensions, diffCompartments, labelExtension, languageExtension, phrasesExtension, type DiffLanguage } from './extensions';
import { diffMarks, removedLinesText, REMOVED_PHRASE } from './marks';
import { summarize, type DiffSummary } from './texts';

export interface DiffSettings {
  before: string;
  after: string;
  mode: 'unified' | 'side-by-side';
  language: DiffLanguage;
  expanded: boolean;
  labels: { before: string; after: string; unified: string; sideBySide: string };
  phrases: Readonly<Record<string, string>>;
}

export interface DiffStatus extends DiffSummary {
  index: number;
  current: DiffSummary | null;
}

const COLLAPSE = { margin: 3, minSize: 4 } as const;

const DIFF_CONFIG: DiffConfig = { scanLimit: 500, timeout: 200 };

const SCROLLER_STYLE = 'height: 100%; overflow: auto;';

function sameStrings(a: DiffSettings, b: DiffSettings): boolean {
  return (
    a.labels.before === b.labels.before &&
    a.labels.after === b.labels.after &&
    a.labels.unified === b.labels.unified &&
    a.labels.sideBySide === b.labels.sideBySide &&
    a.phrases === b.phrases
  );
}

export class DiffController {
  private unified: EditorView | null = null;
  private merge: MergeView | null = null;
  private settings: DiffSettings | null = null;
  private index = -1;
  private destroyed = false;

  constructor(
    private readonly host: HTMLElement,
    private readonly onStatus: (status: DiffStatus) => void,
  ) {}

  update(next: DiffSettings): void {
    if (this.destroyed) return;
    const prev = this.settings;
    this.settings = next;
    const textsChanged = !prev || prev.before !== next.before || prev.after !== next.after;
    const anchor = textsChanged ? null : this.topPosition();
    if (textsChanged) this.index = -1;

    if (next.mode === 'unified') {
      if (this.merge) {
        this.merge.destroy();
        this.merge = null;
      }
      if (!this.unified) {
        this.unified = new EditorView({ state: this.unifiedState(next), parent: this.host });
      } else if (!prev || textsChanged || prev.expanded !== next.expanded || prev.language !== next.language || prev.phrases !== next.phrases) {
        this.unified.setState(this.unifiedState(next));
      } else if (!sameStrings(prev, next)) {
        this.reconfigure([this.unified], next);
      }
    } else {
      if (this.unified) {
        this.unified.destroy();
        this.unified = null;
      }
      if (!this.merge || textsChanged) {
        this.merge?.destroy();
        this.merge = this.mergeView(next);
      } else if (prev) {
        if (prev.expanded !== next.expanded) {
          this.merge.reconfigure({ collapseUnchanged: next.expanded ? undefined : COLLAPSE });
        }
        if (prev.language !== next.language || !sameStrings(prev, next)) {
          this.reconfigure([this.merge.a, this.merge.b], next);
        }
      }
    }
    if (anchor !== null) this.scrollTo(anchor, 'start');
    this.report();
  }

  clear(): void {
    this.unified?.destroy();
    this.merge?.destroy();
    this.unified = null;
    this.merge = null;
    this.settings = null;
    this.index = -1;
  }

  next(): boolean {
    return this.go(1);
  }

  previous(): boolean {
    return this.go(-1);
  }

  destroy(): void {
    this.destroyed = true;
    this.unified?.destroy();
    this.merge?.destroy();
    this.unified = null;
    this.merge = null;
  }

  private chunks(): readonly Chunk[] {
    if (this.merge) return this.merge.chunks;
    if (this.unified) return getChunks(this.unified.state)?.chunks ?? [];
    return [];
  }

  private report(): void {
    const chunks = this.chunks();
    const docs = this.merge
      ? { a: this.merge.a.state.doc, b: this.merge.b.state.doc }
      : this.unified
        ? { a: getOriginalDoc(this.unified.state), b: this.unified.state.doc }
        : null;
    const empty: DiffSummary = { changes: 0, added: 0, removed: 0 };
    const summary = docs ? summarize(chunks, docs.a, docs.b) : empty;
    const chunk = chunks[this.index];
    const current = docs && chunk ? summarize([chunk], docs.a, docs.b) : null;
    this.onStatus({ ...summary, index: this.index, current });
  }

  private go(dir: 1 | -1): boolean {
    const chunks = this.chunks();
    if (chunks.length === 0) return false;
    const index = Math.min(Math.max(this.index + dir, 0), chunks.length - 1);
    if (index === this.index) return true;
    this.index = index;
    const chunk = chunks[index];
    if (!chunk) return false;
    const after = this.merge?.b ?? this.unified;
    if (this.merge) this.merge.a.dispatch({ selection: { anchor: chunk.fromA } });
    after?.dispatch({
      selection: { anchor: chunk.fromB },
      effects: EditorView.scrollIntoView(EditorSelection.range(chunk.fromB, chunk.endB), { y: 'center' }),
    });
    this.report();
    return true;
  }

  private topPosition(): number | null {
    const view = this.merge?.b ?? this.unified;
    const scroller = this.merge ? this.merge.dom : this.unified?.scrollDOM;
    if (!view || !scroller) return null;
    const height = scroller.getBoundingClientRect().top - view.documentTop;
    return view.lineBlockAtHeight(Math.max(0, height)).from;
  }

  private scrollTo(pos: number, y: 'start' | 'center'): void {
    const scroll = () => {
      const view = this.merge?.b ?? this.unified;
      if (!view || this.destroyed) return;
      const at = Math.min(pos, view.state.doc.length);
      view.dispatch({ effects: EditorView.scrollIntoView(at, { y }) });
    };
    scroll();
    if (this.merge) requestAnimationFrame(scroll);
  }

  private reconfigure(views: readonly EditorView[], s: DiffSettings): void {
    const labels = this.merge ? [s.labels.before, s.labels.after] : [s.labels.unified];
    views.forEach((view, i) => {
      view.dispatch({
        effects: [
          diffCompartments.language.reconfigure(languageExtension(s.language)),
          diffCompartments.label.reconfigure(labelExtension(labels[i] ?? '')),
          diffCompartments.phrases.reconfigure(phrasesExtension(s.phrases)),
        ],
      });
    });
    if (this.merge) this.merge.dom.setAttribute('aria-label', s.labels.sideBySide);
  }

  private common(s: DiffSettings, label: string): Extension[] {
    return commonExtensions({
      language: s.language,
      label,
      phrases: s.phrases,
      next: () => this.next(),
      previous: () => this.previous(),
    });
  }

  private unifiedState(s: DiffSettings): EditorState {
    return EditorState.create({
      doc: s.after,
      extensions: [
        this.common(s, s.labels.unified),
        unifiedMergeView({
          original: Text.of(s.before.split('\n')),
          gutter: false,
          highlightChanges: true,
          syntaxHighlightDeletions: true,
          mergeControls: removedLinesText(() => this.settings?.phrases[REMOVED_PHRASE] ?? REMOVED_PHRASE),
          collapseUnchanged: s.expanded ? undefined : COLLAPSE,
          diffConfig: DIFF_CONFIG,
        }),
        diffMarks(true),
      ],
    });
  }

  private mergeView(s: DiffSettings): MergeView {
    const view = new MergeView({
      a: { doc: s.before, extensions: [this.common(s, s.labels.before), diffMarks(false)] },
      b: { doc: s.after, extensions: [this.common(s, s.labels.after), diffMarks(false)] },
      parent: this.host,
      orientation: 'a-b',
      gutter: false,
      highlightChanges: true,
      collapseUnchanged: s.expanded ? undefined : COLLAPSE,
      diffConfig: DIFF_CONFIG,
    });
    view.dom.setAttribute('style', SCROLLER_STYLE);
    view.dom.setAttribute('tabindex', '0');
    view.dom.setAttribute('role', 'group');
    view.dom.setAttribute('aria-label', s.labels.sideBySide);
    return view;
  }
}
