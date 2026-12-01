// The templates gallery's data. The build (apps/web/scripts/templates.ts) writes
// /templates/templates.json (the records, in gallery order), /templates/<id>.zip and
// /templates/<id>.png into the app's static files; this reads them.
import type { TemplateCategory, TemplateRecord } from '../../../scripts/templates';
import { BUILD_CONFIG } from '../../config';

export type { TemplateCategory, TemplateRecord };

/** The gallery's categories, in its order (as TEMPLATE_CATEGORIES of the build script, which imports Node modules). */
export const CATEGORIES: readonly TemplateCategory[] = ['article', 'report', 'presentation', 'letter', 'cv', 'poster', 'assignment', 'bibliography'];

export interface TemplateCatalog {
  /** The records, in gallery order. Rejects when the list cannot be read. */
  list(): Promise<readonly TemplateRecord[]>;
  /** A template's zip, as the build wrote it. */
  zip(id: string): Promise<Uint8Array>;
  /** The URL of a template's first page as an image (it may be missing: the card still works). */
  imageUrl(id: string): string;
}

const ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** The records of templates.json that are well formed; anything else is left out (the gallery never fails on one odd record). */
export function parseCatalog(json: unknown): TemplateRecord[] {
  if (!Array.isArray(json)) return [];
  const out: TemplateRecord[] = [];
  for (const item of json as unknown[]) {
    if (typeof item !== 'object' || item === null) continue;
    const r = item as Record<string, unknown>;
    const { id, category, engine, mainFile, pages, uses } = r;
    if (typeof id !== 'string' || !ID.test(id) || out.some((t) => t.id === id)) continue;
    if (!CATEGORIES.some((c) => c === category)) continue;
    if (engine !== 'pdflatex' && engine !== 'xelatex' && engine !== 'lualatex') continue;
    if (typeof mainFile !== 'string' || typeof pages !== 'number' || !Array.isArray(uses)) continue;
    out.push({
      id,
      category: category as TemplateCategory,
      engine,
      mainFile,
      pages,
      uses: (uses as unknown[]).filter((u): u is string => typeof u === 'string').slice(0, 12),
    });
  }
  return out;
}

/** The catalog the build serves at `<base>templates/`; by default under the app's own base path. */
export function httpTemplateCatalog(base: string = BUILD_CONFIG.baseUrl): TemplateCatalog {
  const root = `${base.endsWith('/') ? base : `${base}/`}templates/`;
  return {
    async list() {
      const res = await fetch(`${root}templates.json`);
      if (!res.ok) throw new Error(`templates.json: ${res.status}`);
      return parseCatalog(await res.json());
    },
    async zip(id) {
      if (!ID.test(id)) throw new Error('not a template id');
      const res = await fetch(`${root}${id}.zip`);
      if (!res.ok) throw new Error(`${id}.zip: ${res.status}`);
      return new Uint8Array(await res.arrayBuffer());
    },
    imageUrl: (id) => `${root}${encodeURIComponent(id)}.png`,
  };
}
