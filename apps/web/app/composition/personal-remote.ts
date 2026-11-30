// The personal sync's Google side in an end-to-end run (M4g, Task 6): a stand-in for the part
// of Google Identity Services that grants one more scope, for a FakeAuth account, against the
// Drive simulator. The real Drive adapter (createDrivePersonalRemote) runs unchanged on top of it.
//
// The real thing (libs/storage-gdrive auth.ts): grantScope opens Google's window for
// drive.file + drive.appdata; the user ticks the scope or not; the new token carries it.
// askAtSignIn(scope, true) makes every later sign-in ask for it in the same window.
//
// Here:
// - grantScope(scope) is the window: it sends POST /__sim/consent {token, scope} for the
//   current FakeAuth token. The simulator answers "granted" (the token carries the scope from
//   then on) or "declined" (the account declines it: `POST /__sim/declines`, or the server's
//   `--declines <email>`), which rejects with AuthCancelledError as an unticked scope does.
//   It counts as a window (scopeWindowsOpened), so a test can check none opened by surprise.
// - A token issued while the scope is kept (a later sign-in, FakeAuth's grant()) is taken to
//   carry it, as Google's sign-in window would have asked for it; the simulator is asked for
//   its consent before the first request with that token (`fetch` below). Declined then, the
//   request is answered here with Drive's 403 for a missing scope and never reaches the
//   simulator (the real token would not carry the scope, and the adapter would send nothing).
//
// Only used when the page runs against the simulator (drive.ts): never in a deployed build.
import { AuthCancelledError, RemoteAuthError } from '@core/application';
import type { FakeAuth } from '@core/application/fakes';
import type { FetchLike, PersonalRemoteAuth } from '@lib/storage-gdrive';

export interface SimulatorScopes {
  /** What createDrivePersonalRemote needs of the Google sign-in. */
  auth: PersonalRemoteAuth;
  /** The fetch createDrivePersonalRemote sends its requests with. */
  fetch: FetchLike;
  /** Consent windows opened so far (grantScope calls). */
  windowsOpened(): number;
}

type Answer = 'granted' | 'declined' | 'bad-token';

export function simulatorScopes(auth: FakeAuth, simulatorOrigin: string): SimulatorScopes {
  /** Per token, the scopes the simulator confirmed (granted) or refused (declined). */
  const answers = new Map<string, Map<string, Answer>>();
  /** Scopes asked for with every sign-in (askAtSignIn). */
  const kept = new Set<string>();
  let windows = 0;

  const answerOf = (token: string, scope: string): Answer | undefined => answers.get(token)?.get(scope);
  const remember = (token: string, scope: string, answer: Answer): void => {
    let m = answers.get(token);
    if (!m) answers.set(token, (m = new Map()));
    m.set(scope, answer);
  };

  async function consent(token: string, scope: string): Promise<Answer> {
    const res = await globalThis.fetch(`${simulatorOrigin}/__sim/consent`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token, scope }),
    });
    const body = (await res.json().catch(() => null)) as { result?: unknown } | null;
    const answer: Answer = body?.result === 'granted' ? 'granted' : body?.result === 'declined' ? 'declined' : 'bad-token';
    remember(token, scope, answer);
    return answer;
  }

  function hasScope(scope: string): boolean {
    const token = auth.token();
    if (token === null) return false;
    const answer = answerOf(token, scope);
    if (answer !== undefined) return answer === 'granted';
    // Not asked yet: a token issued while the scope is kept was asked for it at its sign-in.
    return kept.has(scope);
  }

  const scoped: PersonalRemoteAuth = {
    getState: () => auth.getState(),
    onState: (listener) => auth.onState(listener),
    signIn: () => auth.signIn(),
    prepare: () => auth.prepare(),
    signOut: () => auth.signOut(),
    token: () => auth.token(),
    hasScope,
    askAtSignIn(scope, on) {
      if (on) kept.add(scope);
      else kept.delete(scope);
    },
    async grantScope(scope) {
      const token = auth.token();
      if (token === null) throw new RemoteAuthError('grantScope: not signed in to Google');
      windows++;
      const answer = await consent(token, scope);
      if (answer === 'declined') throw new AuthCancelledError('grantScope: the extra permission was not granted');
      if (answer !== 'granted') throw new RemoteAuthError('grantScope: the simulator does not know this token');
    },
  };

  const fetchWithConsent: FetchLike = async (input, init) => {
    const token = bearerOf(init);
    if (token !== null) {
      // Every scope this adapter's requests need that is kept and not answered for this token yet.
      for (const scope of kept) {
        if (answerOf(token, scope) === undefined) await consent(token, scope);
        if (answerOf(token, scope) === 'declined') return insufficientScopes();
      }
    }
    return globalThis.fetch(input, init);
  };

  return { auth: scoped, fetch: fetchWithConsent, windowsOpened: () => windows };
}

function bearerOf(init: RequestInit | undefined): string | null {
  const headers = new Headers(init?.headers);
  const value = headers.get('Authorization');
  return value?.startsWith('Bearer ') ? value.slice('Bearer '.length) : null;
}

/** Drive's answer to a token that lacks a needed scope (as the simulator gives it). */
function insufficientScopes(): Response {
  const message = 'Request had insufficient authentication scopes.';
  return new Response(JSON.stringify({ error: { code: 403, message, errors: [{ message, domain: 'global', reason: 'insufficientPermissions' }] } }), {
    status: 403,
    headers: { 'content-type': 'application/json' },
  });
}
