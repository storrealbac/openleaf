import type { Account, AuthState, ProjectStorePort } from '@core/application';
import type { FakeAuth } from '@core/application/fakes';
import type { PickerOutcome } from '@lib/storage-gdrive/testing/picker';
import { ConfigError } from '../config';
import type { DriveServices } from './services';

declare global {
  interface Window {
    __driveTest?: DriveTestHooks;
  }
}

export interface DriveTestHooks {
  grant(): void;
  expire(): void;
  revoke(): void;
  cancelNextSignIn(): void;
  authState(): AuthState['status'];
  windowsOpened(): number;
  scopeWindowsOpened(): number;
  simulatorDown(on: boolean): Promise<void>;
  nextPicker(outcome: Extract<PickerOutcome, 'grant' | 'cancel' | 'unavailable' | 'error' | 'silent'>): void;
}

const TOKEN_PREFIX = /^[a-z][a-z0-9]{0,15}-token-$/;
const EMAIL = /^[^\s@]{1,64}@[a-z0-9.-]{1,64}\.test$/;

export function testAccount(wanted: unknown): { account: Account; tokenPrefix: string } | null | ConfigError {
  if (wanted === undefined) return null;
  const invalid = new ConfigError('__driveAccount', 'not-a-test-account', 'is not a test account: { email: "<name>@<host>.test", name, tokenPrefix: "<name>-token-" }');
  if (!wanted || typeof wanted !== 'object') return invalid;
  const { email, name, tokenPrefix } = wanted as { email?: unknown; name?: unknown; tokenPrefix?: unknown };
  if (typeof email !== 'string' || !EMAIL.test(email) || typeof tokenPrefix !== 'string' || !TOKEN_PREFIX.test(tokenPrefix)) return invalid;
  return { account: { email, name: typeof name === 'string' && name !== '' ? name : null }, tokenPrefix };
}

export function installDriveTestHooks(
  auth: FakeAuth,
  simulatorOrigin: string,
  picker: { next(outcome: PickerOutcome): void },
  scopes: { windowsOpened(): number } = { windowsOpened: () => 0 },
): void {
  window.__driveTest = {
    grant: () => auth.grant(),
    expire: () => auth.expire(),
    revoke: () => auth.revoke(),
    cancelNextSignIn: () => {
      auth.cancelNextSignIn();
    },
    authState: () => auth.getState().status,
    windowsOpened: () => auth.windowsOpened,
    scopeWindowsOpened: () => scopes.windowsOpened(),
    async simulatorDown(on) {
      await fetch(`${simulatorOrigin}/__sim/down`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ on }) });
    },
    nextPicker: (outcome) => picker.next(outcome),
  };
}

export function driveServices(store: ProjectStorePort): DriveServices {
  return {
    async linkedProjects() {
      return new Set((await store.list()).filter((meta) => meta.remoteId !== null).map((meta) => meta.id));
    },
  };
}
