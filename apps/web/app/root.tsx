import type { ReactNode } from 'react';
import { Links, Meta, Outlet, Scripts, ScrollRestoration, useLocation } from 'react-router';
import { isPublicPath, languageOfPath, useLanguageStore } from './state/language';
import { THEME_BOOT_SCRIPT, useThemeSync } from './state/theme';
import './app.css';

export function Layout({ children }: { children: ReactNode }) {
  const { pathname } = useLocation();
  const appLanguage = useLanguageStore((s) => s.language);
  const lang = isPublicPath(pathname) ? languageOfPath(pathname) : appLanguage;
  return (
    // The theme class and color-scheme are set by THEME_BOOT_SCRIPT and useThemeSync, not by React.
    <html lang={lang} suppressHydrationWarning>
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

export default function Root() {
  useThemeSync();
  return <Outlet />;
}
