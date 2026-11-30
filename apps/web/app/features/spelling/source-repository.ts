/*
 * The address of the app's public source repository: the offer of source that the AGPL asks a
 * network service to make (section 13). It is read from one place, the build's environment:
 *
 *   VITE_SOURCE_REPOSITORY_URL=https://<host>/<owner>/<repository>
 *
 * (documented in infra/release/env.md). Unset or not an https address: null, and the Licenses
 * page and the footer say that the source will be linked there. infra/release/checks.mjs fails
 * a production build made without it.
 *
 * This module is tiny on purpose: the footer of every public page imports it.
 */

/** An https address, without a trailing slash; anything else is null. */
export function sourceRepositoryUrlFrom(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  try {
    const url = new URL(trimmed);
    if (url.protocol !== 'https:' || url.username || url.password) return null;
    return url.href.replace(/\/$/, '');
  } catch {
    return null;
  }
}

/** The public source repository of this build, or null when the build was made without one. */
export const SOURCE_REPOSITORY_URL: string | null = sourceRepositoryUrlFrom(import.meta.env['VITE_SOURCE_REPOSITORY_URL']);
