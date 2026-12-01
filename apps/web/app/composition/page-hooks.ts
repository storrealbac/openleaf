import { ConfigError } from '../config';

declare global {
  interface Window {
    __driveSimulator?: string;
    __driveAccount?: { email: string; name: string | null; tokenPrefix: string };
    __collabRelays?: readonly string[];
    __zoteroSimulator?: string;
  }
}

export interface PageHooks {
  driveSimulator?: unknown;
  driveAccount?: unknown;
  collabRelays?: unknown;
  zoteroSimulator?: unknown;
}

export function pageHooks(e2eHooks: boolean): PageHooks | null {
  if (!e2eHooks || typeof window === 'undefined') return null;
  return {
    driveSimulator: window.__driveSimulator,
    driveAccount: window.__driveAccount,
    collabRelays: window.__collabRelays,
    zoteroSimulator: window.__zoteroSimulator,
  };
}

const LOOPBACK_ORIGIN = /^http:\/\/(localhost|127\.0\.0\.1|\[::1\]):\d{1,5}$/;

export function loopbackOrigin(value: unknown, variable: '__driveSimulator' | '__zoteroSimulator'): string | null | ConfigError {
  if (value === undefined) return null;
  if (typeof value === 'string' && LOOPBACK_ORIGIN.test(value)) return value;
  return new ConfigError(variable, 'not-loopback', `${JSON.stringify(value)} is not an http origin on this machine (localhost, 127.0.0.1 or [::1], with a port)`);
}
