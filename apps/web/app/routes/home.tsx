import { useT } from '@lib/i18n';
import { Button } from '@lib/ui';

export function meta() {
  return [{ title: 'OpenLeaf' }];
}

/** Placeholder route (Task 1). Task 10 replaces it with the landing page. */
export default function Home() {
  const t = useT();
  return (
    <main className="flex min-h-svh flex-col items-center justify-center gap-6 p-8">
      <h1 className="text-2xl font-semibold">{t('placeholder.title')}</h1>
      <Button>{t('placeholder.action')}</Button>
    </main>
  );
}
