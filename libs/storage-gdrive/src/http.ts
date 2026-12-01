import { RemoteAuthError, RemoteNetworkError, RemoteNotFoundError, RemoteQuotaError, holdAccount, type AccountHold, type AuthPort } from '@core/application';

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface HttpContext {
  auth: AuthPort;
  fetch: FetchLike;
  retryDelaysMs: readonly number[];
  random: () => number;
  secrets?: readonly string[];
}

export interface OperationContext extends HttpContext {
  readonly account: AccountHold;
}

export async function operation<T>(ctx: HttpContext, run: (ctx: OperationContext) => Promise<T>): Promise<T> {
  const account = holdAccount(ctx.auth);
  try {
    return await run({ ...ctx, account });
  } finally {
    account.stop();
  }
}

export interface DriveRequest {
  op: string;
  method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
  url: string;
  headers?: Record<string, string>;
  body?: BodyInit;
  retryRateLimit: boolean;
  retryServerErrors: boolean;
  pass?: readonly number[];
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
        cache: 'no-store',
        credentials: 'omit',
      });
    } catch {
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

export function backoff(ctx: HttpContext, attempt: number): Promise<void> {
  const delays = ctx.retryDelaysMs;
  const base = delays[Math.min(attempt, delays.length - 1)] ?? 0;
  return sleep(base + Math.floor(ctx.random() * JITTER_MS));
}

export class RateLimitedError extends RemoteQuotaError {}

export function toPortError(op: string, info: DriveErrorInfo, retries: number | null): Error {
  const what = `${op}: Google Drive answered ${info.status}${info.reason ? ` ${info.reason}` : ''}${info.message ? `: ${info.message}` : ''}`;
  if (info.status === 401) return new RemoteAuthError(what);
  if (info.status === 404) return new RemoteNotFoundError(what);
  if (retries !== null) return new RateLimitedError(`${what} (still rate-limited after ${retries} retries)`);
  if (info.status === 403 && info.reason !== null && QUOTA_REASONS.has(info.reason)) return new RemoteQuotaError(what);
  if (info.status === 403 && info.reason !== null && NO_ACCESS_REASONS.has(info.reason)) return new RemoteNotFoundError(what);
  if (info.status >= 500) return new RemoteNetworkError(what);
  return new Error(what);
}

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
  } catch {}
  const clean = (text: string): string => [token, ...secrets].reduce((t, secret) => scrub(t, secret), text);
  return { status: res.status, reason: reason && clean(reason), message: message && clean(message).slice(0, 300) };
}

export function scrub(text: string, token: string): string {
  return token === '' ? text : text.split(token).join('[token]');
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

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
