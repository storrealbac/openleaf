/*
 * The symbol palette's model (M4e): a catalog of symbols as data (symbol-catalog.ts),
 * each with a key whose name the UI language gives
 * (editor:editorAids.symbols.names.<id>), and a search over those names and the
 * LaTeX commands.
 *
 * - `glyph` is how the symbol looks, as Unicode text (no math renderer), so a person
 *   can find it by its shape.
 * - `insert` is the text put at the cursor, and `cursorOffset` where the cursor goes
 *   in it (inside the first braces of `\frac{}{}`); at its end when not given.
 * - `command` is the LaTeX shown beside the glyph and searched; `insert` when not given.
 * - `package` names the package the symbol needs. The palette says so beside the
 *   symbol; it never edits the preamble.
 */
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

/** What is shown and searched as the symbol's LaTeX. */
export const commandOf = (s: SymbolEntry): string => s.command ?? s.insert;

/** Lower case, without accents, with `’` as `'`: "Bêta" and "beta" match. */
export function fold(text: string): string {
  return text.normalize('NFD').replace(/\p{M}/gu, '').replace(/[’‘]/g, "'").toLowerCase();
}

/**
 * The symbols that match `query`, best first, in catalog order within a rank:
 * 1. the command is the query (`\alpha` or `alpha`);
 * 2. the command starts with it (`\le` finds `\leq`, `\leqslant`, `\leftarrow`);
 * 3. a word of the name starts with it ("alf" finds "alfa minúscula");
 * 4. the name or the command contains it.
 * Case and accents are ignored. An empty query matches nothing.
 */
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
