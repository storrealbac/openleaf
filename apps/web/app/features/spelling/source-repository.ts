/*
 * The address of the app's source repository: the offer of source that the AGPL asks a network
 * service to make (section 13). The Licenses page and the footer of every public page link to it.
 *
 * Its value is the owner's repository (decision of 2026-11-30), DEFAULT_SOURCE_REPOSITORY_URL,
 * unless the build's environment names another one:
 *
 *   VITE_SOURCE_REPOSITORY_URL=https://<host>/<owner>/<repository>
 *
 * (documented in infra/release/env.md; a fork that publishes its own build sets it). Set to an
 * empty value, or to anything but an https address: null, and the Licenses page and the footer
 * say that the source will be linked there. infra/release/checks.mjs fails a production build
 * whose page does not link a source.
 *
 * The page calls it "source code" with the address and says nothing about whether the
 * repository is public: the owner publishes it.
 *
 * This module is tiny on purpose: the footer of every public page imports it.
 */

/** The owner's repository, linked when the build names no other (decision of 2026-11-30). */
export const DEFAULT_SOURCE_REPOSITORY_URL = 'https://github.com/storrealbac/openleaf';

/**
 * An https address, without a trailing slash; anything else is null. `fallback` is used only
 * when `value` is undefined (the variable is not set at all).
 */
export function sourceRepositoryUrlFrom(value: unknown, fallback?: string): string | null {
  const raw = value === undefined ? fallback : value;
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const url = new URL(trimmed);
    if (url.protocol !== 'https:' || url.username || url.password) return null;
    return url.href.replace(/\/$/, '');
  } catch {
    return null;
  }
}

/** The source repository of this build, or null when the build was made with an empty or invalid address. */
export const SOURCE_REPOSITORY_URL: string | null = sourceRepositoryUrlFrom(import.meta.env['VITE_SOURCE_REPOSITORY_URL'], DEFAULT_SOURCE_REPOSITORY_URL);
