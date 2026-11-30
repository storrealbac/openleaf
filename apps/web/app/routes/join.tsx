import { useT } from '@lib/i18n';
import { useEffect } from 'react';
import { useLocation } from 'react-router';
import { JoinScreen } from '../features/collab/JoinScreen';
import { remoteIdFromHash } from '../features/collab/links';

/** `/join#<file id>`: the link the Share dialog copies. The id is in the fragment, so no server ever sees it. */
export default function JoinRoute() {
  const { hash } = useLocation();
  const t = useT('projects');
  const appName = useT()('appName');
  useEffect(() => {
    document.title = `${t('join.title')} · ${appName}`;
  }, [t, appName]);
  const remoteId = remoteIdFromHash(hash);
  return <JoinScreen key={remoteId ?? ''} remoteId={remoteId} via="link" />;
}
