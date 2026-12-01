import { useT } from '@lib/i18n';
import { Link } from 'react-router';
import { Wordmark } from './Wordmark';

export function Brand({ to = '/' }: { to?: string }) {
  const t = useT();
  return (
    <Link to={to} aria-label={t('appName')} className="flex items-center rounded-md px-1 outline-none focus-visible:ring-3 focus-visible:ring-ring/50">
      <Wordmark className="h-5.5 w-auto shrink-0" />
    </Link>
  );
}
