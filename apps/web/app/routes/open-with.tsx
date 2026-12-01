import { useT } from '@lib/i18n';
import { parseOpenWithState } from '@lib/storage-gdrive';
import { useEffect } from 'react';
import { useLocation } from 'react-router';
import { JoinScreen } from '../features/collab/JoinScreen';

export default function OpenWithRoute() {
  const { search } = useLocation();
  const t = useT('projects');
  const appName = useT()('appName');
  useEffect(() => {
    document.title = `${t('join.title')} · ${appName}`;
  }, [t, appName]);
  const remoteId = parseOpenWithState(search)?.fileId ?? null;
  return <JoinScreen key={remoteId ?? ''} remoteId={remoteId} via="open-with" />;
}
