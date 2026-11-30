import type { PersonalSync, PersonalSyncState } from '@core/application';
import { useCallback, useSyncExternalStore } from 'react';

/** The personal sync's state. PersonalSync.state() returns the same object while nothing changed. */
export function usePersonalSyncState(sync: PersonalSync): PersonalSyncState {
  const subscribe = useCallback((onChange: () => void) => sync.onChange(onChange), [sync]);
  const read = useCallback(() => sync.state(), [sync]);
  return useSyncExternalStore(subscribe, read, read);
}
