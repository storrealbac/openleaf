import { ProjectDeletedError } from '@core/application';

export function editorLinkFailure<K extends 'drive.saveFailed' | 'drive.saveAsNewFailed'>(error: unknown, otherwise: K): K | 'drive.deleted' {
  return error instanceof ProjectDeletedError ? 'drive.deleted' : otherwise;
}
