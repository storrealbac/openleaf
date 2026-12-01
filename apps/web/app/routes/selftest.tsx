import { useT } from '@lib/i18n';
import { useEffect, useMemo } from 'react';
import { selftestChecks } from '../composition/selftest';
import { SelftestScreen } from '../features/selftest/SelftestScreen';

export default function SelftestRoute() {
  const t = useT('selftest');
  const appName = useT()('appName');
  const checks = useMemo(() => selftestChecks(), []);
  useEffect(() => {
    document.title = `${t('title')} · ${appName}`;
  }, [t, appName]);
  return <SelftestScreen checks={checks} />;
}
