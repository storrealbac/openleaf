import type { Chunk } from '@codemirror/merge';
import type { Text } from '@codemirror/state';

export type LineEnding = 'crlf' | 'cr' | 'lf' | 'none';

export interface PreparedTexts {
  /** `before` and `after` with every line ending turned into `\n`. */
  before: string;
  after: string;
  /** Equal once line endings are normalised. */
  identical: boolean;
  /** One side uses Windows (or old Mac) line endings and the other Unix ones. */
  lineEndingsDiffer: boolean;
}

/** The line ending a text uses: Windows `\r\n` wins over a lone `\r`, which wins over `\n`. */
export function lineEnding(text: string): LineEnding {
  if (text.includes('\r\n')) return 'crlf';
  if (text.includes('\r')) return 'cr';
  if (text.includes('\n')) return 'lf';
  return 'none';
}

/**
 * Line endings are not compared. CodeMirror splits lines on `\r\n`, `\r` and `\n` alike
 * (https://codemirror.net/docs/ref/#state.EditorState^lineSeparator), and so does LaTeX, so
 * a file whose endings changed from Windows to Unix would otherwise show every line as
 * changed while nothing in the document changed. The view says instead that the endings
 * differ (`lineEndingsDiffer`).
 */
export function prepareTexts(before: string, after: string): PreparedTexts {
  const a = before.replace(/\r\n?/g, '\n');
  const b = after.replace(/\r\n?/g, '\n');
  const ea = lineEnding(before);
  const eb = lineEnding(after);
  return {
    before: a,
    after: b,
    identical: a === b,
    lineEndingsDiffer: ea !== 'none' && eb !== 'none' && ea !== eb,
  };
}

export interface DiffSummary {
  changes: number;
  added: number;
  removed: number;
}

/** Lines a chunk covers on one side (0 when that side is empty). */
export function chunkLines(doc: Text, from: number, to: number): number {
  if (from >= to) return 0;
  const end = Math.min(doc.length, Math.max(from, to - 1));
  return doc.lineAt(end).number - doc.lineAt(Math.min(from, doc.length)).number + 1;
}

export function summarize(chunks: readonly Chunk[], a: Text, b: Text): DiffSummary {
  let added = 0;
  let removed = 0;
  for (const c of chunks) {
    removed += chunkLines(a, c.fromA, c.toA);
    added += chunkLines(b, c.fromB, c.toB);
  }
  return { changes: chunks.length, added, removed };
}
