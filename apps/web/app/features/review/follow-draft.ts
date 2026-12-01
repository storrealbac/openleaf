import type { ProjectDocument } from '@core/application';
import { useEffect } from 'react';
import type { DraftStore } from './model';

export function useFollowDraft(drafts: DraftStore, document: ProjectDocument): void {
  useEffect(
    () =>
      document.onChange((e) => {
        const d = drafts.get();
        if (!d || !e.paths.has(d.path)) return;
        drafts.follow(textOf(document, d.path));
      }),
    [drafts, document],
  );
}

function textOf(document: ProjectDocument, path: string): string | null {
  try {
    return document.listFiles().get(path)?.kind === 'text' ? document.readText(path) : null;
  } catch {
    return null;
  }
}
