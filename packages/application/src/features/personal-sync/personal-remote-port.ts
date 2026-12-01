// One person's own data in their Google Drive (M4g, Task 6): one small JSON
// document in the app's own hidden folder (`appDataFolder`, scope
// `drive.appdata`, which the user gives only when asked). It holds tag names
// and colours, project keys (`remote:` only) and personal words: nothing else.
// The real adapter is libs/storage-gdrive (personal-remote.ts); the fake is
// FakePersonalRemote, and both pass personalRemoteContract.
//
// Errors: the remote store's (RemoteAuthError when nobody is signed in or the
// token was refused; RemoteNetworkError; RemoteQuotaError), plus the two below.
// read() and write() never send a request before granted() is true: they
// reject with PersonalAccessError instead.
import type { PersonalData } from '@core/domain';

/** The permission for the app's hidden folder is missing (never given, declined, or taken back in the Google account). */
export class PersonalAccessError extends Error {}
/** The document was written by a newer version of the app (a higher format number): it is left alone, never overwritten. */
export class PersonalDataNewerError extends Error {}

export interface PersonalRemotePort {                                // one small JSON document in the app's own hidden folder in the user's Drive
  granted(): boolean;                                                // the extra permission was given in this session
  /**
   * Asks Google for it. Only ever called from a user's action. 'declined': the user closed Google's window or refused in
   * it. 'ended': nobody answered, a sign-out (here or in another tab), another sign-in or a later window came first.
   * Rejects with AuthOtherAccountError when another account answers in Google's window.
   */
  request(): Promise<'granted' | 'declined' | 'ended'>;
  read(): Promise<{ data: PersonalData; revision: string } | null>;  // null: nothing saved yet
  write(data: PersonalData, expectedRevision: string | null): Promise<{ saved: boolean; revision: string }>;   // saved false: someone wrote first; read again
  /**
   * Addition to the plan's contract (Task 6): this device's choice. On, the adapter asks for the permission together
   * with every later sign-in (Google's token lasts an hour, and a new sign-in would otherwise drop it), with no window
   * of its own; off, it stops. Optional: an adapter without it keeps the permission for the session only.
   */
  askAtSignIn?(on: boolean): void;
}
