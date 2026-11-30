import { StreamLanguage, type StringStream } from '@codemirror/language';

/*
 * A small BibTeX tokenizer for highlighting only, as a CodeMirror stream language
 * (https://codemirror.net/docs/ref/#language.StreamLanguage). Token names are
 * @lezer/highlight tag names, so the editor's highlight style (theme.ts) colours them:
 * the entry type (`@article`) as a keyword, the citation key as a label, field names
 * as environment names, values as strings, numbers as numbers. Text outside entries
 * is ignored by BibTeX, so it is shown as a comment.
 */

interface BibState {
  /** 0 outside entries, 1 inside an entry, 2 or more inside a braced value. */
  depth: number;
  /** The next word inside the entry is its citation key. */
  expectKey: boolean;
  /** Inside a quoted value that continues on the next line. */
  inQuote: boolean;
}

function quoted(stream: StringStream, state: BibState): string {
  let depth = 0;
  while (!stream.eol()) {
    const ch = stream.next();
    if (ch === '\\') stream.next();
    else if (ch === '{') depth++;
    else if (ch === '}') depth = Math.max(0, depth - 1);
    else if (ch === '"' && depth === 0) {
      state.inQuote = false;
      return 'string';
    }
  }
  state.inQuote = true;
  return 'string';
}

export const bibtexLanguage = StreamLanguage.define<BibState>({
  name: 'bibtex',
  startState: () => ({ depth: 0, expectKey: false, inQuote: false }),
  copyState: (s) => ({ ...s }),
  token(stream, state) {
    if (state.inQuote) return quoted(stream, state);
    if (stream.eatSpace()) return null;
    if (state.depth === 0) {
      if (stream.match(/^@[A-Za-z]+/)) {
        state.expectKey = true;
        return 'keyword';
      }
      if (stream.match(/^[{(]/)) {
        state.depth = 1;
        return 'bracket';
      }
      if (stream.match(/^[^@]+/)) return 'comment';
      stream.next();
      return 'comment';
    }
    if (state.depth >= 2) {
      if (stream.match(/^[^{}]+/)) return 'string';
      const ch = stream.next();
      state.depth += ch === '{' ? 1 : -1;
      return 'string';
    }
    // Inside an entry, between fields.
    if (state.expectKey) {
      state.expectKey = false;
      if (stream.match(/^[^,\s{}()=]+/)) return 'labelName';
    }
    if (stream.match(/^[})]/)) {
      state.depth = 0;
      return 'bracket';
    }
    if (stream.match('{')) {
      state.depth = 2;
      return 'string';
    }
    if (stream.match('"')) return quoted(stream, state);
    if (stream.match(/^\d+/)) return 'number';
    if (stream.match(/^[A-Za-z_][\w:.+-]*(?=\s*=)/)) return 'className';
    if (stream.match(/^[A-Za-z_][\w:.+-]*/)) return 'variableName';
    if (stream.match(/^[=#]/)) return 'operator';
    stream.next();
    return null;
  },
  languageData: { commentTokens: { line: '%' } },
});
