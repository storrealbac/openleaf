import type { EngineKind } from './types';

export function detectMainFile(texts: ReadonlyMap<string, string>): string | null {
  void texts;
  throw new Error('not implemented');
}

export function detectEngine(texts: ReadonlyMap<string, string>, mainFile: string): EngineKind {
  void texts;
  void mainFile;
  throw new Error('not implemented');
}

/** null for pdflatex. */
export function latexmkrcFor(engine: EngineKind): string | null {
  void engine;
  throw new Error('not implemented');
}
