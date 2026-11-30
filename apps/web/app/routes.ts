import { type RouteConfig, index, layout, route } from '@react-router/dev/routes';

/** Languages whose public pages live under their own prefix; English has none. */
const prefixed = ['es', 'de', 'fr'] as const;

export default [
  // Public pages, prerendered once per language.
  layout('routes/public-layout.tsx', [
    index('routes/landing.tsx', { id: 'landing-en' }),
    route('privacy', 'routes/privacy.tsx', { id: 'privacy-en' }),
    route('licenses', 'routes/licenses.tsx', { id: 'licenses-en' }),
    ...prefixed.flatMap((lang) => [
      route(lang, 'routes/landing.tsx', { id: `landing-${lang}` }),
      route(`${lang}/privacy`, 'routes/privacy.tsx', { id: `privacy-${lang}` }),
      route(`${lang}/licenses`, 'routes/licenses.tsx', { id: `licenses-${lang}` }),
    ]),
  ]),
  // The editor: rendered in the browser only.
  layout('routes/app-layout.tsx', [
    route('projects', 'routes/projects.tsx'),
    route('p/:id', 'routes/project.tsx'),
    route('selftest', 'routes/selftest.tsx'),
    route('join', 'routes/join.tsx'),
    route('open', 'routes/open-with.tsx'),
    route('*', 'routes/not-found.tsx'),
  ]),
] satisfies RouteConfig;
