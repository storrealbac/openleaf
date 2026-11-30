import type { Config } from '@react-router/dev/config';

/** Public pages, one per language (English unprefixed). Keep in step with app/routes.ts. */
export const PUBLIC_PATHS = ['', '/es', '/de', '/fr'].flatMap((prefix) => [prefix || '/', `${prefix}/privacy`, `${prefix}/licenses`]);

export default {
  // Static files only: no server. Public pages become HTML at build time; every
  // other path is served the SPA fallback (build/client/__spa-fallback.html).
  ssr: false,
  prerender: PUBLIC_PATHS,
} satisfies Config;
