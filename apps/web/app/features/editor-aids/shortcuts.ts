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
