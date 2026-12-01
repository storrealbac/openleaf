import { LanguageSwitcher, useT } from '@lib/i18n';
import { cn } from '@lib/ui';
import type { ReactNode } from 'react';
import { NavLink } from 'react-router';
import { AccountControl } from '../drive/AccountControl';
import { Brand } from './Brand';
import { useLanguageFailed } from './language';
import { ThemeMenu } from './ThemeMenu';

export { Brand };

const navLink = ({ isActive }: { isActive: boolean }) =>
  cn(
    'rounded-md px-2 py-1 text-sm outline-none transition-colors hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50',
    isActive ? 'text-foreground font-medium' : 'text-muted-foreground',
  );

/** Top bar of the projects and self-test pages. */
export function AppHeader({ children }: { children?: ReactNode }) {
  const t = useT();
  const languageFailed = useLanguageFailed();
  return (
    <header className="sticky top-0 z-10 border-b bg-background/90 backdrop-blur supports-backdrop-filter:bg-background/75">
      <div className="mx-auto flex h-12 max-w-5xl items-center gap-3 px-4">
        <Brand />
        <nav aria-label={t('nav.main')} className="flex items-center gap-1">
          <NavLink to="/projects" className={navLink}>
            {t('nav.projects')}
          </NavLink>
          <NavLink to="/selftest" className={navLink}>
            {t('nav.selftest')}
          </NavLink>
        </nav>
        <div className="ms-auto flex min-w-0 items-center gap-1">
          {children}
          <LanguageSwitcher className="h-7 w-auto min-w-28 text-xs" onFailed={languageFailed} />
          <ThemeMenu />
          {/* Google account: shown only when Drive is configured. */}
          <AccountControl />
        </div>
      </div>
    </header>
  );
}
