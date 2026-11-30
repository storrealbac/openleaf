import type { StateEffect } from '@codemirror/state';
import { ViewPlugin } from '@codemirror/view';

/*
 * The place of an editor that is hidden (an ancestor with display: none, as the app hides
 * the files whose tab is not shown) and shown again.
 *
 * While hidden, the editor cannot be measured and its scroll position reads 0, so a scroll
 * snapshot taken then (LatexEditor takes one when the font size or the wrapping changes)
 * puts the top of the text at the top. Here the place is remembered while the editor is
 * visible: a snapshot (EditorView.scrollSnapshot, the position of the text at the top and
 * the offset from it) taken after each scroll. While hidden it is moved through every change
 * of the text (a collaborator's edit), and when the editor is shown again it is put back.
 *
 * Visibility comes from a ResizeObserver on the editor: a size of zero is hidden. Nothing
 * polls; the observer and the scroll listener go with the view.
 */
export const keepPlaceWhenHidden = ViewPlugin.define((view) => {
  let place: StateEffect<unknown> | null = null;
  let hidden = false;

  // No check of visibility here: an element under display: none cannot scroll, and the
  // browser fires no scroll event when hiding or showing resets its scroll position (measured
  // in Chromium, and pinned by a test), so every scroll event comes from a visible editor.
  const remember = () => {
    place = view.scrollSnapshot();
  };
  view.scrollDOM.addEventListener('scroll', remember, { passive: true });

  const observer = new ResizeObserver((entries) => {
    const rect = entries[entries.length - 1]?.contentRect;
    if (!rect) return;
    const nowHidden = rect.width === 0 && rect.height === 0;
    if (nowHidden === hidden) return;
    hidden = nowHidden;
    if (!hidden && place) view.dispatch({ effects: place });
  });
  observer.observe(view.dom);
  // The place before any scroll: wherever the view is once it has been measured.
  view.requestMeasure({ read: () => null, write: () => (place === null ? remember() : undefined) });

  return {
    update(u) {
      if (place && u.docChanged) place = place.map(u.changes) ?? null;
    },
    destroy() {
      observer.disconnect();
      view.scrollDOM.removeEventListener('scroll', remember);
    },
  };
});
