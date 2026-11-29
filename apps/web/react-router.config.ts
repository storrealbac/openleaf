import type { Config } from '@react-router/dev/config';

export default {
  // Static files only: no server. Public pages become HTML at build time; every
  // other path is served the SPA fallback (build/client/__spa-fallback.html).
  ssr: false,
  prerender: ['/'],
} satisfies Config;
