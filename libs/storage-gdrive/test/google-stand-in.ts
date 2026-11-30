import type { Account } from '@core/application';
import type { DriveSimulator } from '../testing/simulator';
import { DRIVE_FILE_SCOPE, type GoogleIdentity, type GoogleTokenClientConfig, type GoogleTokenRequestOverrides, type GoogleTokenResponse } from '../src/index';

/** What the next sign-in window does. */
export type WindowScript =
  | { kind: 'grant'; account: Account; lifetimeMs: number; scope?: string }
  | { kind: 'cancel' }
  | { kind: 'deny' }
  | { kind: 'fail-to-open' }
  /** Stays open until the test calls `release(response)`. */
  | { kind: 'hold' };

export const STAND_IN_DEFAULT: Account = { email: 'ada@example.test', name: 'Ada Lovelace' };

/**
 * A stand-in for Google's script (window.google.accounts.oauth2): each requestAccessToken() is a
 * window, answered on a microtask by the next script. A grant issues a real simulator token for the
 * account, so about.get against the simulator returns that account. It never touches the network.
 */
export function googleStandIn(sim: DriveSimulator) {
  const scripts: WindowScript[] = [];
  const configs: GoogleTokenClientConfig[] = [];
  const requests: GoogleTokenRequestOverrides[] = [];
  const issuedTokens: string[] = [];
  let windows = 0;
  let loads = 0;
  let held: ((r: GoogleTokenResponse) => void) | null = null;

  const google: GoogleIdentity = {
    accounts: {
      oauth2: {
        initTokenClient(config) {
          configs.push(config);
          return {
            requestAccessToken(overrides) {
              windows++;
              requests.push({ ...overrides });
              const script = scripts.shift() ?? { kind: 'grant', account: STAND_IN_DEFAULT, lifetimeMs: 3_600_000 };
              // Promise.then, not setTimeout: the auth suite fakes timers.
              void Promise.resolve().then(() => {
                if (script.kind === 'grant') {
                  // Unscripted scope: what was asked for, less what the simulator's account declines (as a user who
                  // unticks it on the granular consent screen); drive.file is never declined here.
                  const asked = (overrides?.scope ?? config.scope).split(/\s+/).filter((s) => s !== '');
                  const scope = script.scope ?? asked.filter((s) => s === DRIVE_FILE_SCOPE || !sim.declinesScope(script.account.email, s)).join(' ');
                  const token = sim.issueToken(script.account, script.lifetimeMs, scope.split(/\s+/));
                  issuedTokens.push(token);
                  config.callback({ access_token: token, expires_in: script.lifetimeMs / 1000, scope, token_type: 'Bearer' });
                } else if (script.kind === 'cancel') {
                  config.error_callback?.({ type: 'popup_closed' });
                } else if (script.kind === 'deny') {
                  config.callback({ error: 'access_denied' });
                } else if (script.kind === 'fail-to-open') {
                  config.error_callback?.({ type: 'popup_failed_to_open' });
                } else {
                  held = (r) => config.callback(r);
                }
              });
            },
          };
        },
      },
    },
  };

  return {
    google,
    /** Pass as createGoogleAuth's loadScript. */
    loadScript: async (): Promise<GoogleIdentity> => {
      loads++;
      return google;
    },
    next(script: WindowScript): void {
      scripts.push(script);
    },
    grantNext(account: Account, lifetimeMs: number): void {
      scripts.push({ kind: 'grant', account, lifetimeMs });
    },
    cancelNext(): void {
      scripts.push({ kind: 'cancel' });
    },
    /** Answers a held window. */
    release(response: GoogleTokenResponse): void {
      const h = held;
      held = null;
      h?.(response);
    },
    windowsOpened: (): number => windows,
    scriptLoads: (): number => loads,
    configs,
    requests,
    issuedTokens,
  };
}
