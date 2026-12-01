export interface DiffColours {
  added: string;
  addedText: string;
  removed: string;
  removedText: string;
  addedMark: string;
  removedMark: string;
}

export const diffColours: Readonly<Record<'light' | 'dark', DiffColours>> = {
  light: {
    added: '#f5fef6',
    addedText: '#e6faea',
    removed: '#fff6f5',
    removedText: '#fff1f0',
    addedMark: '#15803d',
    removedMark: '#b91c1c',
  },
  dark: {
    added: '#132a19',
    addedText: '#1c3a24',
    removed: '#2e1614',
    removedText: '#3d1d1a',
    addedMark: '#86efac',
    removedMark: '#fca5a5',
  },
};

export function diffBackgrounds(c: DiffColours): readonly string[] {
  return [c.added, c.addedText, c.removed, c.removedText];
}
