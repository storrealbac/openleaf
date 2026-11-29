import { LanguageSwitcher, useT } from '@lib/i18n';
import { I18nextProvider } from 'react-i18next';
import { Link, Outlet, useLocation, useNavigate } from 'react-router';
import { publicI18n } from '../features/public/i18n';
import { Brand } from '../features/settings/AppHeader';
import { ThemeMenu } from '../features/settings/ThemeMenu';
import { languageOfPath, pathInLanguage } from '../state/language';

export default function PublicLayout() {
  const { pathname } = useLocation();
  const language = languageOfPath(pathname);
  return (
    <I18nextProvider i18n={publicI18n(language)} key={language}>
      <PublicShell />
    </I18nextProvider>
  );
}

function PublicShell() {
  const t = useT();
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const language = languageOfPath(pathname);
  const home = pathInLanguage('/', language);
  const privacy = pathInLanguage('/privacy', language);
  return (
    <div className="flex min-h-svh flex-col">
      <a href="#main" className="sr-only focus:not-sr-only focus:absolute focus:start-2 focus:top-2 focus:z-50 focus:rounded-md focus:bg-background focus:px-3 focus:py-2 focus:text-sm focus:ring-3 focus:ring-ring/50">
        {t('nav.skipToContent')}
      </a>
      <header className="border-b">
        <div className="mx-auto flex h-14 max-w-5xl items-center gap-3 px-4">
          <Brand to={home} />
          <nav aria-label={t('nav.main')} className="ms-auto flex items-center gap-1">
            <Link to={privacy} className="rounded-md px-2 py-1 text-sm text-muted-foreground outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50">
              {t('nav.privacy')}
            </Link>
            <Link to="/projects" className="rounded-md px-2 py-1 text-sm text-muted-foreground outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50">
              {t('nav.projects')}
            </Link>
          </nav>
          <LanguageSwitcher className="h-7 w-auto min-w-28 text-xs" onChange={(l) => void navigate(pathInLanguage(pathname, l))} />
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
          <Link to="/selftest" className="hover:text-foreground">
            {t('nav.selftest')}
          </Link>
        </div>
      </footer>
    </div>
  );
}
