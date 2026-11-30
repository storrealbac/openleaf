import { isRecord } from './http';

/*
 * The page Google Drive's "Open with" calls: Drive "redirects the user to that app's Open URL" with a
 * `state` query parameter, "URL-encoded, so your app must handle the escape characters and parse it as
 * JSON": { ids, resourceKeys, action: 'open', userId } for the app's own files, { exportIds, … } for
 * Google Docs files (which this app does not open). The app should "Verify that the action field has a
 * value of open and the ids field is present", and use userId to check the signed-in account.
 * https://developers.google.com/workspace/drive/api/guides/integrate-open (read 2026-11-30)
 *
 * Opening a file this way also grants the app drive.file access to it for that account ("files that you
 * open with an app"), https://developers.google.com/workspace/drive/api/guides/api-specific-auth
 */

/** Drive file ids are letters, digits, '-' and '_'. Anything else is refused before it reaches a URL. */
const FILE_ID = /^[A-Za-z0-9_-]{1,200}$/;

export interface OpenWithState {
  fileId: string;
  /** Drive's id of the account that chose "Open with" (its about.get user.permissionId), when given. */
  userId: string | null;
}

/**
 * The file that Drive's "Open with" asks the app to open, from `location.search`; null when the page
 * was not opened that way, or the state is malformed. With several files selected, the first.
 */
export function parseOpenWithState(search: string): OpenWithState | null {
  let raw: string | null;
  try {
    raw = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search).get('state');
  } catch {
    return null;
  }
  if (raw === null || raw === '') return null;
  let state: unknown;
  try {
    state = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRecord(state) || state['action'] !== 'open') return null;
  const ids = state['ids'];
  if (!Array.isArray(ids) || ids.length === 0) return null;
  const [first] = ids as unknown[];
  if (typeof first !== 'string' || !FILE_ID.test(first)) return null;
  const userId = state['userId'];
  if (userId !== undefined && typeof userId !== 'string') return null;
  return { fileId: first, userId: userId ?? null };
}
