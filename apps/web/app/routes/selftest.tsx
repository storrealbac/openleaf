import { useT } from '@lib/i18n';
import { useEffect, useMemo } from 'react';
import { sharedCompiler } from '../composition/production';
import { selftestServices } from '../composition/selftest';
import { browserChecks } from '../features/selftest/checks';
import { SelftestScreen } from '../features/selftest/SelftestScreen';

export default function SelftestRoute() {
  const t = useT('selftest');
  const appName = useT()('appName');
  const checks = useMemo(() => {
    const services = selftestServices();
    return browserChecks({ app: services.app, compiler: sharedCompiler(), assetsBaseUrl: services.assetsBaseUrl });
  }, []);
  useEffect(() => {
    document.title = `${t('title')} · ${appName}`;
  }, [t, appName]);
  return <SelftestScreen checks={checks} />;
}
