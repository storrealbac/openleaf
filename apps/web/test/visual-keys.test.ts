// The formatting toolbar's keys and folding (app/features/visual/commands.ts, M4h). Apart from
// visual.test.ts because this imports @lib/editor's key tables at run time.
import { describe, expect, it } from 'vitest';
import { FOLD_ORDER, TOOLBAR_GROUPS, commandOf, formatCollisionsOf, keyHintFor, visibleCount } from '../app/features/visual/commands';

describe('keyHintFor', () => {
  it('shows Ctrl+B and Ctrl+I with the standard keys, Cmd on macOS', () => {
    expect(keyHintFor('bold', 'default', false)).toEqual({ label: 'Ctrl+B', aria: 'Control+B', insertOnly: false });
    expect(keyHintFor('italic', 'default', false)).toEqual({ label: 'Ctrl+I', aria: 'Control+I', insertOnly: false });
    expect(keyHintFor('bold', 'default', true)).toEqual({ label: 'Cmd+B', aria: 'Meta+B', insertOnly: false });
  });

  it('says the truth for Vim (insert mode only) and Emacs (Ctrl+B is Emacs’s)', () => {
    expect(keyHintFor('bold', 'vim', false)).toEqual({ label: 'Ctrl+B', insertOnly: true });
    expect(keyHintFor('italic', 'vim', false)).toEqual({ label: 'Ctrl+I', insertOnly: true });
    expect(keyHintFor('bold', 'emacs', false)).toBeNull();
    expect(keyHintFor('italic', 'emacs', false)).toEqual({ label: 'Ctrl+I', aria: 'Control+I', insertOnly: false });
    // macOS: Cmd is bound by neither mode.
    expect(keyHintFor('bold', 'vim', true)).toEqual({ label: 'Cmd+B', aria: 'Meta+B', insertOnly: false });
    expect(keyHintFor('bold', 'emacs', true)?.label).toBe('Cmd+B');
  });

  it('has no key for the other commands', () => {
    for (const c of TOOLBAR_GROUPS.flat().filter((c) => c !== 'bold' && c !== 'italic')) expect(keyHintFor(c, 'default', false)).toBeNull();
  });

  it('lists the format keys a mode keeps, for the settings dialog', () => {
    expect(formatCollisionsOf('default', false)).toEqual([]);
    expect(formatCollisionsOf('vim', false)).toEqual(['bold', 'italic']);
    expect(formatCollisionsOf('emacs', false)).toEqual(['bold']);
    expect(formatCollisionsOf('emacs', true)).toEqual([]);
  });
});

describe('the toolbar', () => {
  it('folds every command but none twice, the insert dialogs first, bold last', () => {
    expect([...FOLD_ORDER].sort()).toEqual(TOOLBAR_GROUPS.flat().sort());
    expect(FOLD_ORDER.slice(0, 2)).toEqual(['insertTable', 'insertFigure']);
    expect(TOOLBAR_GROUPS.at(-1)).toEqual(['insertFigure', 'insertTable']);
    expect(FOLD_ORDER.at(-1)).toBe('bold');
  });

  it('shows every button when there is room, fewer as it narrows, never a negative count', () => {
    const all = FOLD_ORDER.length;
    expect(visibleCount(2000, 160)).toBe(all);
    // 8 + 160 + 5 dividers × 9 + 13 × 30 = 603.
    expect(visibleCount(603, 160)).toBe(all);
    expect(visibleCount(602, 160)).toBeLessThan(all);
    let last = all;
    for (let width = 603; width >= 0; width -= 10) {
      const shown = visibleCount(width, 160);
      expect(shown).toBeLessThanOrEqual(last);
      expect(shown).toBeGreaterThanOrEqual(0);
      last = shown;
    }
    expect(visibleCount(100, 160)).toBe(0);
  });

  it('maps each button to its editor command', () => {
    expect(commandOf('itemize')).toEqual({ kind: 'list', list: 'itemize' });
    expect(commandOf('displayMath')).toEqual({ kind: 'math', display: true });
    expect(commandOf('inlineMath')).toEqual({ kind: 'math', display: false });
    expect(commandOf('cite')).toEqual({ kind: 'cite' });
  });
});
