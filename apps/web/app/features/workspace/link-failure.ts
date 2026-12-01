import { ProjectDeletedError } from '@core/application';

/** What the editor says when "Save to Google Drive" or "Save as a new file" failed: the message's key. */
export function editorLinkFailure<K extends 'drive.saveFailed' | 'drive.saveAsNewFailed'>(error: unknown, otherwise: K): K | 'drive.deleted' {
  return error instanceof ProjectDeletedError ? 'drive.deleted' : otherwise;
}
