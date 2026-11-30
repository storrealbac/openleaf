import { WidgetType } from '@codemirror/view';

/*
 * The small things drawn in place of markup. Plain DOM; every text in them comes from the
 * document or the UI language and is set as text, never as markup. Clicks inside them reach
 * CodeMirror (ignoreEvent false), which puts the cursor at the construct's edge, and that shows
 * its source.
 *
 * Assistive technology:
 * - a chip (citation, reference, label, footnote) is named: role img with "Citation: key";
 * - an environment's quiet label is real text in the UI language ("Figure", "End of figure"),
 *   read as part of the text, since it says where a block starts and ends;
 * - a list marker and the line-break sign are hidden (aria-hidden): the item's text and the
 *   line that follows are what is read.
 */

export type ChipKind = 'cite' | 'ref' | 'label' | 'footnote';

/** A citation, reference, label or footnote: its key or text in a small mark. */
export class ChipWidget extends WidgetType {
  constructor(
    readonly kind: ChipKind,
    readonly text: string,
    readonly name: string,
  ) {
    super();
  }

  override eq(other: ChipWidget): boolean {
    return other.kind === this.kind && other.text === this.text && other.name === this.name;
  }

  toDOM(): HTMLElement {
    const dom = document.createElement('span');
    dom.className = `cm-ol-visual-chip cm-ol-visual-${this.kind}`;
    dom.setAttribute('role', 'img');
    dom.setAttribute('aria-label', this.name);
    dom.dir = 'auto';
    dom.textContent = this.text;
    return dom;
  }

  override ignoreEvent(): boolean {
    return false;
  }
}

/** The begin or end line of a labelled environment: a quiet line of its own (the abstract's begin line: a heading). */
export class EnvironmentLabelWidget extends WidgetType {
  constructor(
    readonly text: string,
    readonly edge: 'begin' | 'end',
    readonly heading = false,
  ) {
    super();
  }

  override eq(other: EnvironmentLabelWidget): boolean {
    return other.text === this.text && other.edge === this.edge && other.heading === this.heading;
  }

  toDOM(): HTMLElement {
    const dom = document.createElement('div');
    dom.className = `cm-ol-visual-envLabel cm-ol-visual-env-${this.edge}`;
    if (this.heading) dom.classList.add('cm-ol-visual-envHeading');
    dom.textContent = this.text;
    return dom;
  }

  override ignoreEvent(): boolean {
    return false;
  }
}

/** A list item's marker: a bullet, a number or a description's indent; hidden from assistive technology. */
export class ItemMarkerWidget extends WidgetType {
  constructor(
    readonly marker: string,
    readonly depth: number,
  ) {
    super();
  }

  override eq(other: ItemMarkerWidget): boolean {
    return other.marker === this.marker && other.depth === this.depth;
  }

  toDOM(): HTMLElement {
    const dom = document.createElement('span');
    dom.className = 'cm-ol-visual-item';
    dom.setAttribute('aria-hidden', 'true');
    dom.style.setProperty('--cm-ol-list-depth', String(this.depth));
    const marker = document.createElement('span');
    marker.className = 'cm-ol-visual-itemMarker';
    marker.textContent = this.marker;
    dom.append(marker);
    return dom;
  }

  override ignoreEvent(event: Event): boolean {
    return event.type !== 'mousedown' && event.type !== 'mouseup';
  }
}

/** `~`: a space that does not break. */
export class TildeWidget extends WidgetType {
  override eq(): boolean {
    return true;
  }

  toDOM(): HTMLElement {
    const dom = document.createElement('span');
    dom.className = 'cm-ol-visual-tilde';
    dom.textContent = ' ';
    return dom;
  }

  override ignoreEvent(): boolean {
    return false;
  }
}

/** `\\`: a small sign at the end of the line; hidden from assistive technology. */
export class LineBreakWidget extends WidgetType {
  override eq(): boolean {
    return true;
  }

  toDOM(): HTMLElement {
    const dom = document.createElement('span');
    dom.className = 'cm-ol-visual-lineBreak';
    dom.setAttribute('aria-hidden', 'true');
    dom.textContent = '↵';
    return dom;
  }

  override ignoreEvent(): boolean {
    return false;
  }
}
