import type { ProjectSession } from '@core/application';
import { useT } from '@lib/i18n';
import { buttonVariants } from '@lib/ui';
import { LoaderCircle } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router';
import { useServices } from '../composition/services';
import { Workspace } from '../features/workspace/Workspace';
import { useRouteAhead } from '../lazy/route-ahead';

type Opening = { id: string } & ({ status: 'open'; session: ProjectSession; runsSince: number } | { status: 'not-found' } | { status: 'failed' });

/** `/p/:id`: opens the project's session, compiles once, closes it (saving) on leave. */
export default function ProjectRoute() {
  const { id = '' } = useParams();
  const { app, monitor } = useServices();
  const t = useT('projects');
  const [result, setOpening] = useState<Opening | null>(null);
  const opening = result !== null && result.id === id ? result : ({ status: 'loading' } as const);
  // Opened by its address, the project is in a page that never had the list: the way back must not need the network.
  useRouteAhead('routes/projects', opening.status === 'open');

  useEffect(() => {
    let cancelled = false;
    let session: ProjectSession | null = null;
    // A session of this project may still be closing (its compile in the engine) after the route left and came back:
    // the runs asked for until now are its, not the new session's.
    const runsSince = monitor.calls();
    app.openProject(id).then(
      (s) => {
        session = s;
        if (cancelled) {
          void s.close();
          return;
        }
        setOpening({ id, status: 'open', session: s, runsSince });
        // A session does not compile when it opens.
        s.compileNow();
      },
      (error: unknown) => {
        if (cancelled) return;
        const notFound = error instanceof Error && /not found/i.test(error.message);
        setOpening({ id, status: notFound ? 'not-found' : 'failed' });
      },
    );
    // The page may be gone after this event: flush() hands the store its write
    // before returning, so nothing waits for a later task. A hidden tab (switched
    // away from, or about to be discarded on mobile) is saved too.
    const flush = () => void session?.flush().catch(() => {});
    const onHidden = () => {
      if (document.visibilityState === 'hidden') flush();
    };
    window.addEventListener('pagehide', flush);
    document.addEventListener('visibilitychange', onHidden);
    return () => {
      cancelled = true;
      window.removeEventListener('pagehide', flush);
      document.removeEventListener('visibilitychange', onHidden);
      void session?.close();
    };
  }, [app, monitor, id]);

  if (opening.status === 'open') return <Workspace key={opening.session.id} session={opening.session} runsSince={opening.runsSince} />;
  if (opening.status === 'loading') {
    return (
      <div className="flex h-svh items-center justify-center gap-2 text-sm text-muted-foreground" role="status">
        <LoaderCircle className="size-4 animate-spin" aria-hidden />
        {t('open.loading')}
      </div>
    );
  }
  return (
    <main className="flex h-svh flex-col items-center justify-center gap-4 p-6 text-center">
      <p role="alert" className="text-sm">
        {opening.status === 'not-found' ? t('open.notFound') : t('open.failed')}
      </p>
      <Link to="/projects" className={buttonVariants()}>
        {t('editor:backToProjects')}
      </Link>
    </main>
  );
}
