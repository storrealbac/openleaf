export type ShareRole = 'editor' | 'viewer';
export interface SharePerson { id: string; email: string | null; name: string | null; role: 'owner' | ShareRole }
export class SharingDeniedError extends Error {}
export class SharingUnavailableError extends Error {}
export interface SharingPort {
  people(remoteId: string): Promise<SharePerson[]>;
  invite(remoteId: string, email: string, role: ShareRole): Promise<SharePerson>;
  setRole(remoteId: string, personId: string, role: ShareRole): Promise<SharePerson>;
  remove(remoteId: string, personId: string): Promise<void>;
  requestAccess(remoteId: string, signal?: AbortSignal): Promise<'granted' | 'cancelled'>;
}
