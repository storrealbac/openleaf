// The templates gallery's data for stories: the repository's own template.json and
// preview.png files, through Vite (no build step, no network). Not used by the app.
import type { TemplateCatalog, TemplateRecord } from './catalog';
import { CATEGORIES, parseCatalog } from './catalog';

const records = import.meta.glob<unknown>('../../../templates/*/template.json', { eager: true, import: 'default' });
const images = import.meta.glob<string>('../../../templates/*/preview.png', { eager: true, query: '?url', import: 'default' });

const idOf = (path: string): string => path.split('/').at(-2) ?? '';

/** Every template, in gallery order (by category, then id), as the build writes them. */
export const STORY_TEMPLATES: readonly TemplateRecord[] = parseCatalog(Object.values(records)).sort(
  (a, b) => CATEGORIES.indexOf(a.category) - CATEGORIES.indexOf(b.category) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
);

const imageUrls = new Map(Object.entries(images).map(([path, url]) => [idOf(path), url]));

/**
 * A catalog for a story. `state`: the list arrives at once, never (loading), or
 * fails; `missingImages`: those templates' images are not found.
 */
export function storyCatalog(options: { state?: 'ready' | 'loading' | 'failed'; missingImages?: readonly string[] } = {}): TemplateCatalog {
  const state = options.state ?? 'ready';
  const missing = new Set(options.missingImages ?? []);
  return {
    list: () => (state === 'ready' ? Promise.resolve(STORY_TEMPLATES) : state === 'loading' ? new Promise(() => undefined) : Promise.reject(new Error('offline'))),
    zip: () => Promise.reject(new Error('stories do not create projects from templates')),
    imageUrl: (id) => (missing.has(id) ? `/missing-template-image/${id}.png` : (imageUrls.get(id) ?? `/missing-template-image/${id}.png`)),
  };
}
