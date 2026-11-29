import { useT } from '@lib/i18n';
import { buttonVariants } from '@lib/ui';
import { FileQuestion } from 'lucide-react';
import { useEffect } from 'react';
import { Link } from 'react-router';
import { AppHeader } from '../features/settings/AppHeader';

/**
 * Any path no other route matches, in the app's language. The static host serves
 * it for missing files too: build/client/404.html is the app's SPA shell
 * (scripts/write-404.mjs), which boots and lands here.
 */
export default function NotFound() {
  const t = useT();
  useEffect(() => {
    document.title = `${t('errors.notFound')} · ${t('appName')}`;
  }, [t]);
  return (
    <div className="flex min-h-svh flex-col">
      <AppHeader />
      <main id="main" className="flex flex-1 flex-col items-center justify-center gap-4 p-6 text-center">
        <span className="flex size-12 items-center justify-center rounded-full bg-muted text-muted-foreground">
          <FileQuestion className="size-5" aria-hidden />
        </span>
        <div className="flex max-w-sm flex-col gap-1">
          <h1 className="text-lg font-medium">{t('errors.notFound')}</h1>
          <p className="text-sm text-muted-foreground">{t('errors.notFoundBody')}</p>
        </div>
        <div className="flex flex-wrap justify-center gap-2">
          {/* Links styled as buttons: they navigate, so they keep the link role. */}
          <Link to="/" className={buttonVariants({ variant: 'outline' })}>
            {t('nav.home')}
          </Link>
          <Link to="/projects" className={buttonVariants()}>
            {t('nav.projects')}
          </Link>
        </div>
      </main>
    </div>
  );
}
