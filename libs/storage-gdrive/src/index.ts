import type { AuthPort, RemoteProjectStorePort } from '@core/application';

/*
 * AuthPort on Google Identity Services (token model, scope drive.file only) and
 * RemoteProjectStorePort on the Drive v3 REST API over fetch.
 *
 * M2 Task 1 skeleton: both factories throw. M2 Task 3 implements them (src/auth.ts,
 * src/drive.ts, src/http.ts) and adds the Drive simulator under testing/.
 */

/**
 * The part of Google's script (`window.google`) the adapter uses. Task 3 may
 * narrow or extend it; tests pass a stand-in through `loadScript`.
 */
export interface GoogleIdentity {
  accounts: {
    oauth2: {
      initTokenClient(config: unknown): { requestAccessToken(overrides?: unknown): void };
      revoke?(token: string, done?: () => void): void;
    };
  };
}

export interface GoogleAuthOptions {
  clientId: string;
  /** Loads Google's script on the first signIn(). Default: inserts accounts.google.com/gsi/client. */
  loadScript?: () => Promise<GoogleIdentity>;
}

export interface DriveStoreOptions {
  auth: AuthPort;
  /** Default: Google's. Tests and end-to-end runs point it at the Drive simulator. */
  baseUrl?: string;
}

export function createGoogleAuth(_opts: GoogleAuthOptions): AuthPort {
  throw new Error('createGoogleAuth: not implemented (M2 Task 3)');
}

export function createDriveStore(_opts: DriveStoreOptions): RemoteProjectStorePort {
  throw new Error('createDriveStore: not implemented (M2 Task 3)');
}
