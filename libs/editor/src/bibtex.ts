import { StreamLanguage, type StringStream } from '@codemirror/language';

interface BibState {
  depth: number;
  expectKey: boolean;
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
