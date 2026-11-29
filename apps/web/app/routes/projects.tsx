import { useT } from '@lib/i18n';
import { useEffect } from 'react';
import { ProjectsScreen } from '../features/projects/ProjectsScreen';

export default function ProjectsRoute() {
  const t = useT('projects');
  const app = useT();
  useEffect(() => {
    document.title = `${t('title')} · ${app('appName')}`;
  }, [t, app]);
  return <ProjectsScreen />;
}
