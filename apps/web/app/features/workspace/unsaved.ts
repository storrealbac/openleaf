import type { ProjectSession } from '@core/application';

export function asksBeforeClose(session: Pick<ProjectSession, 'hasRefusedSave' | 'hasUnsynced'>, driveOn: boolean): boolean {
  return session.hasRefusedSave() || (driveOn && session.hasUnsynced());
}
