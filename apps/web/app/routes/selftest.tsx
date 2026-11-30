import { useT } from '@lib/i18n';
import { useEffect, useMemo } from 'react';
import { GOOGLE_API_KEY, GOOGLE_APP_ID, RELAY_URLS } from '../composition/collab';
import { GOOGLE_CLIENT_ID, sharedCompiler } from '../composition/production';
import { selftestServices } from '../composition/selftest';
import { browserChecks } from '../features/selftest/checks';
import { SelftestScreen } from '../features/selftest/SelftestScreen';

export default function SelftestRoute() {
  const t = useT('selftest');
  const appName = useT()('appName');
  const checks = useMemo(() => {
    const services = selftestServices();
    return browserChecks({
      app: services.app,
      compiler: sharedCompiler(),
      assetsBaseUrl: services.assetsBaseUrl,
      config: { relays: RELAY_URLS, google: { clientId: GOOGLE_CLIENT_ID !== null, apiKey: GOOGLE_API_KEY !== null, appId: GOOGLE_APP_ID !== null } },
    });
  }, []);
  useEffect(() => {
    document.title = `${t('title')} · ${appName}`;
  }, [t, appName]);
  return <SelftestScreen checks={checks} />;
}
