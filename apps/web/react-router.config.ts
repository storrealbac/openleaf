import type { Config } from '@react-router/dev/config';

export const PUBLIC_PATHS = ['', '/es', '/de', '/fr'].flatMap((prefix) => [prefix || '/', `${prefix}/privacy`, `${prefix}/licenses`]);

export default {
  ssr: false,
  prerender: PUBLIC_PATHS,
} satisfies Config;
