import { LanguageSwitcher, useT } from '@lib/i18n';
import { cn } from '@lib/ui';
import { Leaf } from 'lucide-react';
import type { ReactNode } from 'react';
import { Link, NavLink } from 'react-router';
import { AccountControl } from '../drive/AccountControl';
import { ThemeMenu } from './ThemeMenu';

/** The product mark and name, linking home. */
export function Brand({ to = '/' }: { to?: string }) {
  const t = useT();
  return (
    <Link to={to} className="flex items-center gap-2 rounded-md px-1 text-sm font-semibold tracking-tight outline-none focus-visible:ring-3 focus-visible:ring-ring/50">
      <span className="flex size-6 items-center justify-center rounded-md bg-primary text-primary-foreground">
        <Leaf className="size-3.5" aria-hidden />
      </span>
      {t('appName')}
    </Link>
  );
}

const navLink = ({ isActive }: { isActive: boolean }) =>
  cn(
    'rounded-md px-2 py-1 text-sm outline-none transition-colors hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50',
    isActive ? 'text-foreground font-medium' : 'text-muted-foreground',
  );

/** Top bar of the projects and self-test pages. */
export function AppHeader({ children }: { children?: ReactNode }) {
  const t = useT();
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
          <LanguageSwitcher className="h-7 w-auto min-w-28 text-xs" />
          <ThemeMenu />
          {/* Google account: shown only when Drive is configured. */}
          <AccountControl />
        </div>
      </div>
    </header>
  );
}
