import { useT } from '@lib/i18n';
import { parseOpenWithState } from '@lib/storage-gdrive';
import { useEffect } from 'react';
import { useLocation } from 'react-router';
import { JoinScreen } from '../features/collab/JoinScreen';

/**
 * `/open?state=…`: the page Google Drive's "Open with" calls (the app's Open URL in
 * the Drive UI integration). Opening a file this way already grants this app access
 * to it, so no approval is asked for. The state's userId is not checked here: with
 * another account signed in, opening answers "not found" and the page says which
 * account it tried.
 */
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
