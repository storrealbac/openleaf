import { directionOf, textsWithoutCatalogs } from '@lib/i18n';
import { Button, buttonVariants } from '@lib/ui';
import { useEffect, type ReactNode } from 'react';
import { Link, Links, Meta, Outlet, Scripts, ScrollRestoration, useLocation, useRouteError } from 'react-router';
import { MessagePage } from './features/settings/MessagePage';
import { isPublicPath, languageOfPath, useLanguageStore } from './state/language';
import { THEME_BOOT_SCRIPT, useThemeSync } from './state/theme';
import './app.css';

export function Layout({ children }: { children: ReactNode }) {
  const { pathname } = useLocation();
  const appLanguage = useLanguageStore((s) => s.language);
  const lang = isPublicPath(pathname) ? languageOfPath(pathname) : appLanguage;
  return (
    // The theme class and color-scheme are set by THEME_BOOT_SCRIPT and useThemeSync, not by React.
    <html lang={lang} dir={directionOf(lang)} suppressHydrationWarning>
      <head>
        <meta charSet="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <script dangerouslySetInnerHTML={{ __html: THEME_BOOT_SCRIPT }} />
        <Meta />
        <Links />
      </head>
      <body className="bg-background text-foreground antialiased">
        {children}
        <ScrollRestoration />
        <Scripts />
      </body>
    </html>
  );
}

/**
 * Any page that cannot be shown: its data did not arrive, or an error was thrown while it was drawn. The catalogs may
 * be what is missing, so the texts are in the code. What was thrown goes to the console, never to the person.
 */
export function ErrorBoundary() {
  useThemeSync();
  const error = useRouteError();
  useEffect(() => {
    console.error(error);
  }, [error]);
  const { pathname } = useLocation();
  const texts = textsWithoutCatalogs(isPublicPath(pathname) ? languageOfPath(pathname) : useLanguageStore.getState().language);
  return (
    <MessagePage message={texts.pageFailed}>
      <Link to="/projects" className={buttonVariants({ variant: 'outline' })}>
        {texts.projects}
      </Link>
      <Button onClick={() => window.location.reload()}>{texts.reload}</Button>
    </MessagePage>
  );
}

export default function Root() {
  useThemeSync();
  return <Outlet />;
}
