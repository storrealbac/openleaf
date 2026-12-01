import { StateEffect, StateField, type Extension } from '@codemirror/state';
import { ViewPlugin } from '@codemirror/view';

const setShown = StateEffect.define<boolean>();
export const editorShown = StateField.define<boolean>({
  create: () => true,
  update(shown, tr) {
    for (const e of tr.effects) if (e.is(setShown)) shown = e.value;
    return shown;
  },
});

const keepPlacePlugin = ViewPlugin.define((view) => {
  let place: StateEffect<unknown> | null = null;
  let hidden = false;

  const remember = () => {
    if (view.scrollDOM.clientHeight > 0) place = view.scrollSnapshot();
  };
  view.scrollDOM.addEventListener('scroll', remember, { passive: true });

  const observer = new ResizeObserver((entries) => {
    const rect = entries[entries.length - 1]?.contentRect;
    if (!rect) return;
    const nowHidden = rect.width === 0 && rect.height === 0;
    if (nowHidden === hidden) return;
    hidden = nowHidden;
    view.dispatch({ effects: !hidden && place ? [setShown.of(true), place] : setShown.of(!hidden) });
  });
  observer.observe(view.dom);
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

export const keepPlaceWhenHidden: Extension = [editorShown, keepPlacePlugin];
