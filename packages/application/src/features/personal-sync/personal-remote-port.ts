import type { PersonalData } from '@core/domain';

export class PersonalAccessError extends Error {}
export class PersonalDataNewerError extends Error {}

export interface PersonalRemotePort {
  granted(): boolean;
  request(): Promise<'granted' | 'declined' | 'ended'>;
  read(): Promise<{ data: PersonalData; revision: string } | null>;
  write(data: PersonalData, expectedRevision: string | null): Promise<{ saved: boolean; revision: string }>;
  askAtSignIn?(on: boolean): void;
}
