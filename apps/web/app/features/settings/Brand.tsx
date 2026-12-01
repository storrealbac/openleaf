import { useT } from '@lib/i18n';
import { Leaf } from 'lucide-react';
import { Link } from 'react-router';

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
