/**
 * The workspace's window-level shortcuts, as documented in the More menu, the
 * palette and the editor's keyBindingCollisions (Mod is Ctrl, Cmd on macOS):
 *
 * - Mod-s and Mod-Enter compile;
 * - Mod-k and Mod-Shift-p open the command palette.
 *
 * Nothing else: Mod-Shift-k is CodeMirror's "delete line", Mod-Alt-Enter is the
 * editor's "show in PDF", and Mod-Shift-s, Mod-Alt-s, Mod-Shift-Enter belong to
 * nobody here (the browser or the editor keep them).
 */
export type WindowShortcut = 'compile' | 'palette';

export interface ShortcutKey {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
}

export function windowShortcut(e: ShortcutKey): WindowShortcut | null {
  if (!(e.ctrlKey || e.metaKey)) return null;
  const key = e.key.toLowerCase();
  const plain = !e.shiftKey && !e.altKey;
  if ((key === 's' || key === 'enter') && plain) return 'compile';
  if (key === 'k' && plain) return 'palette';
  if (key === 'p' && e.shiftKey && !e.altKey) return 'palette';
  return null;
}
