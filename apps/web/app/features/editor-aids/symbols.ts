export type SymbolCategory = 'greek' | 'operators' | 'relations' | 'arrows' | 'delimiters' | 'accents' | 'constructs';
export const SYMBOL_CATEGORIES: readonly SymbolCategory[] = ['greek', 'operators', 'relations', 'arrows', 'delimiters', 'accents', 'constructs'];

export interface SymbolEntry {
  readonly id: string;
  readonly category: SymbolCategory;
  readonly glyph: string;
  readonly insert: string;
  readonly cursorOffset?: number;
  readonly command?: string;
  readonly package?: 'amsmath' | 'amssymb' | 'mathtools';
}

export const commandOf = (s: SymbolEntry): string => s.command ?? s.insert;

export function fold(text: string): string {
  return text.normalize('NFD').replace(/\p{M}/gu, '').replace(/[’‘]/g, "'").toLowerCase();
}

export function searchSymbols<S extends SymbolEntry>(symbols: readonly S[], query: string, nameOf: (s: S) => string): S[] {
  const q = fold(query.trim());
  if (q === '') return [];
  const bare = q.startsWith('\\') ? q.slice(1) : q;
  if (bare === '') return symbols.filter((s) => commandOf(s).startsWith('\\'));
  const ranked: { s: S; rank: number; i: number }[] = [];
  symbols.forEach((s, i) => {
    const command = fold(commandOf(s));
    const commandBare = command.startsWith('\\') ? command.slice(1) : command;
    const name = fold(nameOf(s));
    let rank = 0;
    if (commandBare === bare || command === q) rank = 1;
    else if (commandBare.startsWith(bare)) rank = 2;
    else if (name.startsWith(q) || name.split(/[\s,()'-]+/).some((w) => w.startsWith(q))) rank = 3;
    else if (name.includes(q) || command.includes(q)) rank = 4;
    if (rank > 0) ranked.push({ s, rank, i });
  });
  return ranked.sort((a, b) => a.rank - b.rank || a.i - b.i).map((r) => r.s);
}
