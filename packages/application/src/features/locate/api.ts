import type { PdfBox } from '@core/domain';

export interface ProjectLocate {
  available(): boolean;
  onChange(listener: () => void): () => void;
  toPdf(path: string, line: number, column?: number): PdfBox | null;
  toSource(page: number, x: number, y: number): { path: string; line: number; column: number | null } | null;
}

export { SessionLocate } from './locate';
