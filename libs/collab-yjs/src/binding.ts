import type { Extension } from '@codemirror/state';
import type { ProjectDocument } from '@core/application';

export function editorBinding(document: ProjectDocument, path: string): Extension {
  void document;
  void path;
  throw new Error('not implemented');
}
