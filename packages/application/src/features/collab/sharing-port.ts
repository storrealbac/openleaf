// Other failures use the errors of remote-store.ts (RemoteAuthError,
// RemoteNetworkError, RemoteNotFoundError).
export type ShareRole = 'editor' | 'viewer';
export interface SharePerson { id: string; email: string | null; name: string | null; role: 'owner' | ShareRole }
export class SharingDeniedError extends Error {}        // this account may not change who the file is shared with
export class SharingUnavailableError extends Error {}   // the provider's file chooser could not load here
export interface SharingPort {
  people(remoteId: string): Promise<SharePerson[]>;
  invite(remoteId: string, email: string, role: ShareRole): Promise<SharePerson>;   // the provider sends its own email
  setRole(remoteId: string, personId: string, role: ShareRole): Promise<SharePerson>;
  remove(remoteId: string, personId: string): Promise<void>;
  /**
   * Asks the user to approve this app for a file that was shared with them. Only inside a user gesture. For the account
   * signed in now: once it no longer is, the chooser closes and this rejects with RemoteAuthError. When `signal` aborts
   * (the person gives up from the page), the chooser closes and this answers 'cancelled', also while it loads.
   */
  requestAccess(remoteId: string, signal?: AbortSignal): Promise<'granted' | 'cancelled'>;
}
