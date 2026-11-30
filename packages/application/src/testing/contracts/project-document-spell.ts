// The M4f cases of the ProjectDocumentPort contract: the project's spell check
// language in its settings. Registered by projectDocumentContract.
//
// That a document from before M4f reads with no language (absent or null)
// depends on each adapter's old format, so each adapter tests that with a state
// of its own (memory-project-document.test.ts, libs/collab-yjs).
import { expect } from 'vitest';
import type { ProjectDocument, ProjectDocumentPort, ProjectSettings } from '../../ports/project-document';

const SETTINGS: ProjectSettings = { name: 'Thesis', mainFile: 'main.tex', engine: 'pdflatex' };

const S = {
  basics: 'spellLanguage: a new document has none (absent or null); setSettings sets it, null clears it, the other settings stay, and onChange says settings',
  persist: 'spellLanguage: it survives encode and decode, and reaches another copy through an update and through merge, with onChange saying settings',
  versions: 'spellLanguage: restoring a version leaves it as it is',
} as const;

/** The names of the M4f cases, for `expectedFailures`. */
export const PROJECT_DOCUMENT_SPELL_CASES: readonly string[] = Object.values(S);

type Factory = () => ProjectDocumentPort | Promise<ProjectDocumentPort>;

const languageOf = (doc: ProjectDocument): unknown => doc.getSettings().spellLanguage ?? null;

function settingsEvents(doc: ProjectDocument): boolean[] {
  const out: boolean[] = [];
  doc.onChange((e) => out.push(e.settings));
  return out;
}

export function spellCases(test: (name: string, fn: () => Promise<void>) => void, factory: Factory): void {
  test(S.basics, async () => {
    const doc = (await factory()).create(SETTINGS);
    expect(languageOf(doc)).toBeNull();
    const seen = settingsEvents(doc);
    doc.setSettings({ spellLanguage: 'de' });
    expect(doc.getSettings()).toEqual({ ...SETTINGS, spellLanguage: 'de' });
    expect(seen).toEqual([true]);
    doc.setSettings({ engine: 'xelatex' });
    expect(languageOf(doc)).toBe('de');
    doc.setSettings({ spellLanguage: null });
    expect(languageOf(doc)).toBeNull();
    expect(doc.getSettings().engine).toBe('xelatex');
  });

  test(S.persist, async () => {
    const port = await factory();
    const a = port.create(SETTINGS);
    a.createText('main.tex', 'x');
    const b = (await factory()).decode(a.encode());
    const updates: Uint8Array[] = [];
    a.onLocalUpdate((u) => updates.push(u.slice()));
    a.setSettings({ spellLanguage: 'fr' });
    expect(languageOf((await factory()).decode(a.encode()))).toBe('fr');
    const seen = settingsEvents(b);
    for (const u of updates) b.applyUpdate(u);
    expect(languageOf(b)).toBe('fr');
    expect(seen).toContain(true);
    const c = (await factory()).decode(b.encode());
    b.setSettings({ spellLanguage: 'es' });
    const seenC = settingsEvents(c);
    c.merge(b.encode());
    expect(languageOf(c)).toBe('es');
    expect(seenC).toContain(true);
  });

  test(S.versions, async () => {
    const doc = (await factory()).create(SETTINGS);
    doc.createText('main.tex', 'one');
    const v = doc.createVersion(1_800_000_000_000, 'first');
    doc.setSettings({ spellLanguage: 'en-GB' });
    doc.createText('main.tex', 'two');
    doc.restoreVersion(v.id);
    expect(doc.readText('main.tex')).toBe('one');
    expect(languageOf(doc)).toBe('en-GB');
  });
}
