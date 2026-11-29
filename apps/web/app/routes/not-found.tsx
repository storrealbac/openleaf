import { useT } from '@lib/i18n';
import { Button } from '@lib/ui';
import { Link } from 'react-router';
import { AppHeader } from '../features/settings/AppHeader';

export default function NotFound() {
  const t = useT();
  return (
    <div className="flex min-h-svh flex-col">
      <AppHeader />
      <main className="flex flex-1 flex-col items-center justify-center gap-4 p-6 text-center">
        <h1 className="text-lg font-medium">{t('errors.notFound')}</h1>
        <Button nativeButton={false} render={<Link to="/projects" />}>{t('nav.projects')}</Button>
      </main>
    </div>
  );
}
