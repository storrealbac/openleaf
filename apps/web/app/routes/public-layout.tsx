import { LanguageSwitcher, useT } from '@lib/i18n';
import { bundledCatalogs } from '@lib/i18n/bundled';
import type { ReactNode } from 'react';
import { I18nextProvider } from 'react-i18next';
import { Link, Outlet, useLoaderData, useLocation, useNavigate, type LoaderFunctionArgs, type ShouldRevalidateFunctionArgs } from 'react-router';
import { PUBLIC_NAMESPACES, publicI18n, type PublicCatalogs } from '../features/public/i18n';
// Brand.tsx, not AppHeader.tsx: the app header's account control would bring the core's
// application package into the public pages (apps/web/CODE-SPLITTING.md).
import { Brand } from '../features/settings/Brand';
import { ThemeMenu } from '../features/settings/ThemeMenu';
import { SOURCE_REPOSITORY_URL } from '../features/spelling/source-repository';
import { languageOfPath, pathInLanguage } from '../state/language';

/**
 * Runs at build time only: the public pages are prerendered (react-router.config.ts),
 * so this loader and the catalogs it imports never reach the browser's bundle.
 * Each page's HTML (and its `.data` file, for navigation) carries the catalogs
 * of its own language.
 */
export function loader({ request }: LoaderFunctionArgs): PublicCatalogs {
  // Prerendering asks for the page (`/de`) and for its data file (`/de.data`, `/_.data` for `/`).
  const language = languageOfPath(new URL(request.url).pathname.replace(/\.data$/, ''));
  return { language, catalogs: bundledCatalogs(language, PUBLIC_NAMESPACES) };
}

/**
 * The layout has no URL params, so by default its data would not reload when
 * the page's language changes (`/fr` to `/de`): reload it then.
 */
export function shouldRevalidate({ currentUrl, nextUrl, defaultShouldRevalidate }: ShouldRevalidateFunctionArgs): boolean {
  return languageOfPath(currentUrl.pathname) !== languageOfPath(nextUrl.pathname) || defaultShouldRevalidate;
}

export default function PublicLayout() {
  const data = useLoaderData<typeof loader>();
  return (
    <PublicI18n data={data}>
      <PublicShell />
    </PublicI18n>
  );
}

/** The public pages' translations, from the catalogs of the page's language. */
export function PublicI18n({ data, children }: { data: PublicCatalogs; children: ReactNode }) {
  return (
    <I18nextProvider i18n={publicI18n(data)} key={data.language}>
      {children}
    </I18nextProvider>
  );
}

export function PublicShell() {
  const t = useT();
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const language = languageOfPath(pathname);
  const home = pathInLanguage('/', language);
  const privacy = pathInLanguage('/privacy', language);
  const licenses = pathInLanguage('/licenses', language);
  return (
    <div className="flex min-h-svh flex-col">
      <a href="#main" className="sr-only focus:not-sr-only focus:absolute focus:start-2 focus:top-2 focus:z-50 focus:rounded-md focus:bg-background focus:px-3 focus:py-2 focus:text-sm focus:ring-3 focus:ring-ring/50">
        {t('nav.skipToContent')}
      </a>
      <header className="border-b">
        <div className="mx-auto flex h-14 max-w-5xl items-center gap-2 px-3 sm:gap-3 sm:px-4">
          <Brand to={home} />
          <nav aria-label={t('nav.main')} className="ms-auto flex items-center gap-1">
            {/* On a phone the bar has no room for it: the page's foot has the same link. */}
            <Link to={privacy} className="rounded-md px-2 py-1 text-sm text-muted-foreground outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 max-sm:hidden">
              {t('nav.privacy')}
            </Link>
            <Link to="/projects" className="rounded-md px-2 py-1 text-sm text-muted-foreground outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50">
              {t('nav.projects')}
            </Link>
          </nav>
          <LanguageSwitcher className="h-7 w-auto min-w-24 text-xs sm:min-w-28" onNavigate={(l) => void navigate(pathInLanguage(pathname, l))} />
          <ThemeMenu />
        </div>
      </header>
      <Outlet />
      <footer className="border-t">
        <div className="mx-auto flex max-w-5xl flex-wrap items-center gap-x-4 gap-y-2 px-4 py-6 text-xs text-muted-foreground">
          <span>{t('footer.license')}</span>
          <Link to={privacy} className="hover:text-foreground">
            {t('nav.privacy')}
          </Link>
          <Link to={licenses} className="hover:text-foreground">
            {t('nav.licenses')}
          </Link>
          {/* The AGPL's offer of source. Unset in this build: the Licenses page says where it will be. */}
          {SOURCE_REPOSITORY_URL ? (
            <a href={SOURCE_REPOSITORY_URL} rel="noopener noreferrer" className="hover:text-foreground" data-slot="footer-source">
              {t('privacy:licenses.source.footer')}
            </a>
          ) : (
            <Link to={`${licenses}#source`} className="hover:text-foreground" data-slot="footer-source">
              {t('privacy:licenses.source.footer')}
            </Link>
          )}
          <Link to="/selftest" className="hover:text-foreground">
            {t('nav.selftest')}
          </Link>
        </div>
      </footer>
    </div>
  );
}
