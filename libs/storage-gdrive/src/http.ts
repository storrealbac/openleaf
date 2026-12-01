import { RemoteAuthError, RemoteNetworkError, RemoteNotFoundError, RemoteQuotaError, holdAccount, type AccountHold, type AuthPort } from '@core/application';

/*
 * One authorised request to Drive, with Drive's errors mapped to the port's, and the port operation it is part of.
 *
 * Error reasons follow https://developers.google.com/workspace/drive/api/guides/handle-errors
 * (read 2026-11-29): 401 authError; 403 storageQuotaExceeded; 403 userRateLimitExceeded and
 * rateLimitExceeded (domain usageLimits) and 429 rateLimitExceeded, to be retried with exponential
 * backoff; 403 insufficientFilePermissions and appNotAuthorizedToFile; 404 notFound; 5xx.
 * Backoff: wait 2^n seconds plus up to 1,000 random milliseconds,
 * https://developers.google.com/workspace/drive/api/guides/limits
 *
 * The token goes only into the Authorization header of requests to the Drive origin. It is never put
 * in an error message: messages are built from the status, Drive's reason and Drive's message, and the
 * token is scrubbed from the last in case a server ever echoes it.
 *
 * The token is read for every request and every retry, so an operation goes on with a new token of the same account.
 * It is tied to the account it began with (operation): a sign-out, or another account's sign-in, ends it before its
 * next request, whose token would be another account's.
 */

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface HttpContext {
  auth: AuthPort;
  fetch: FetchLike;
  /** Waits before each retry of a rate-limited or failed-server answer. Default [1000, 2000, 4000]. */
  retryDelaysMs: readonly number[];
  /** Jitter source in [0, 1): adds up to 1,000 ms to each wait. */
  random: () => number;
  /** Further text never to appear in an error message (the Picker's API key), scrubbed like the token. */
  secrets?: readonly string[];
}

/** The context of one port operation: every request of it carries a token of the account the operation began with. */
export interface OperationContext extends HttpContext {
  readonly account: AccountHold;
}

/** Runs one port operation, from its first request to its last, for the account signed in now. */
export async function operation<T>(ctx: HttpContext, run: (ctx: OperationContext) => Promise<T>): Promise<T> {
  const account = holdAccount(ctx.auth);
  try {
    return await run({ ...ctx, account });
  } finally {
    account.stop();
  }
}

export interface DriveRequest {
  /** What the port call was, for error messages: 'list', 'download', … */
  op: string;
  method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
  url: string;
  headers?: Record<string, string>;
  /** Must be re-sendable (string, Blob, bytes), since a retry sends it again. */
  body?: BodyInit;
  /** Retry rate-limit answers (Drive did no work). False where the caller must re-check something first. */
  retryRateLimit: boolean;
  /** Retry 5xx answers too. False for a request whose repeat could do the work twice (creating a file). */
  retryServerErrors: boolean;
  /** Statuses handed back to the caller instead of mapped to an error (308 and 5xx for resumable uploads). */
  pass?: readonly number[];
  /**
   * Maps an error answer that is not retried (and not a rate limit) before the default mapping; null
   * leaves it to the default. The sharing adapter turns a 403 on a permission change into its own error.
   */
  mapError?: (info: DriveErrorInfo) => Error | null;
}

export const DEFAULT_RETRY_DELAYS_MS: readonly number[] = [1000, 2000, 4000];
const JITTER_MS = 1000;

export interface DriveErrorInfo {
  status: number;
  reason: string | null;
  message: string | null;
}

const RATE_LIMIT_REASONS = new Set(['rateLimitExceeded', 'userRateLimitExceeded']);
const QUOTA_REASONS = new Set(['storageQuotaExceeded', 'quotaExceeded']);
const NO_ACCESS_REASONS = new Set(['insufficientFilePermissions', 'appNotAuthorizedToFile', 'cannotModifyViewersCanCopyContent']);

/** Sends one request, retrying rate limits (and 5xx when allowed) with backoff. Resolves only on 2xx or a `pass` status. */
export async function driveRequest(ctx: OperationContext, req: DriveRequest): Promise<Response> {
  for (let attempt = 0; ; attempt++) {
    if (ctx.account.ended) throw new RemoteAuthError(`${req.op}: the Google account this began with is no longer signed in`);
    const token = ctx.auth.token();
    if (token === null) throw new RemoteAuthError(`${req.op}: not signed in to Google Drive, or the sign-in has expired`);
    let res: Response;
    try {
      res = await ctx.fetch(req.url, {
        method: req.method,
        headers: { ...req.headers, Authorization: `Bearer ${token}` },
        ...(req.body !== undefined ? { body: req.body } : {}),
        // The token must never end up in a cache or a cookie jar.
        cache: 'no-store',
        credentials: 'omit',
      });
    } catch {
      // The browser's TypeError says nothing useful and must not be passed on as a cause.
      throw new RemoteNetworkError(`${req.op}: the request to Google Drive did not get through`);
    }
    if (res.ok || req.pass?.includes(res.status)) return res;
    const info = await readError(res, token, ctx.secrets);
    const rateLimited = res.status === 429 || (res.status === 403 && info.reason !== null && RATE_LIMIT_REASONS.has(info.reason));
    const serverError = res.status >= 500;
    if (((rateLimited && req.retryRateLimit) || (serverError && req.retryServerErrors)) && attempt < ctx.retryDelaysMs.length) {
      await backoff(ctx, attempt);
      continue;
    }
    const mapped = rateLimited ? null : (req.mapError?.(info) ?? null);
    throw mapped ?? toPortError(req.op, info, rateLimited ? attempt : null);
  }
}

/** Waits before retry number `attempt` (0-based): the configured delay plus jitter. */
export function backoff(ctx: HttpContext, attempt: number): Promise<void> {
  const delays = ctx.retryDelaysMs;
  const base = delays[Math.min(attempt, delays.length - 1)] ?? 0;
  return sleep(base + Math.floor(ctx.random() * JITTER_MS));
}

/** Drive is still rate-limiting. A RemoteQuotaError for the port; its own class so a caller can retry after re-checking. */
export class RateLimitedError extends RemoteQuotaError {}

/** Maps a Drive error answer to the port's error classes. `retries` is set for a rate limit (retries already made). */
export function toPortError(op: string, info: DriveErrorInfo, retries: number | null): Error {
  const what = `${op}: Google Drive answered ${info.status}${info.reason ? ` ${info.reason}` : ''}${info.message ? `: ${info.message}` : ''}`;
  if (info.status === 401) return new RemoteAuthError(what);
  if (info.status === 404) return new RemoteNotFoundError(what);
  if (retries !== null) return new RateLimitedError(`${what} (still rate-limited after ${retries} retries)`);
  if (info.status === 403 && info.reason !== null && QUOTA_REASONS.has(info.reason)) return new RemoteQuotaError(what);
  // No write access any more (a reader, or the app's grant removed) is "access removed" for the port.
  if (info.status === 403 && info.reason !== null && NO_ACCESS_REASONS.has(info.reason)) return new RemoteNotFoundError(what);
  if (info.status >= 500) return new RemoteNetworkError(what);
  return new Error(what);
}

/** Reads Drive's error body: `{ error: { code, message, errors: [{ reason, message, domain }] } }`. */
export async function readError(res: Response, token: string, secrets: readonly string[] = []): Promise<DriveErrorInfo> {
  let reason: string | null = null;
  let message: string | null = null;
  try {
    const body: unknown = JSON.parse(await res.text());
    const error = isRecord(body) && isRecord(body['error']) ? body['error'] : null;
    if (error) {
      const first = Array.isArray(error['errors']) ? error['errors'][0] : undefined;
      if (isRecord(first) && typeof first['reason'] === 'string') reason = first['reason'];
      if (typeof error['message'] === 'string') message = error['message'];
    }
  } catch {
    // Not JSON (a proxy's page, an empty body): the status is all there is.
  }
  const clean = (text: string): string => [token, ...secrets].reduce((t, secret) => scrub(t, secret), text);
  return { status: res.status, reason: reason && clean(reason), message: message && clean(message).slice(0, 300) };
}

/** Removes the token from text that came from a server. */
export function scrub(text: string, token: string): string {
  return token === '' ? text : text.split(token).join('[token]');
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Parses a JSON answer, or throws a plain Error naming the call. */
export async function readJson(op: string, res: Response): Promise<Record<string, unknown>> {
  let body: unknown;
  try {
    body = JSON.parse(await res.text());
  } catch {
    throw new RemoteNetworkError(`${op}: Google Drive's answer was cut short or was not JSON`);
  }
  if (!isRecord(body)) throw new Error(`${op}: Google Drive's answer was not a JSON object`);
  return body;
}
