import { AuthCancelledError, RemoteAuthError } from '@core/application';
import type { FakeAuth } from '@core/application/fakes';
import type { FetchLike, PersonalRemoteAuth } from '@lib/storage-gdrive';

export interface SimulatorScopes {
  auth: PersonalRemoteAuth;
  fetch: FetchLike;
  windowsOpened(): number;
}

type Answer = 'granted' | 'declined' | 'bad-token';

export function simulatorScopes(auth: FakeAuth, simulatorOrigin: string): SimulatorScopes {
  const answers = new Map<string, Map<string, Answer>>();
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

function insufficientScopes(): Response {
  const message = 'Request had insufficient authentication scopes.';
  return new Response(JSON.stringify({ error: { code: 403, message, errors: [{ message, domain: 'global', reason: 'insufficientPermissions' }] } }), {
    status: 403,
    headers: { 'content-type': 'application/json' },
  });
}
