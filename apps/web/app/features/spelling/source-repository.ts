/*
 * The address of the app's source repository: the offer of source that the AGPL asks a network
 * service to make (section 13). The Licenses page and the footer of every public page link to it.
 *
 * Its value is the owner's repository (decision of 2026-11-30), DEFAULT_SOURCE_REPOSITORY_URL in
 * app/config.ts, unless the build's environment names another one:
 *
 *   VITE_SOURCE_REPOSITORY_URL=https://<host>/<owner>/<repository>
 *
 * (documented in infra/release/env.md; a fork that publishes its own build sets it). Set to an
 * empty value: null, and the Licenses page and the footer say that the source will be linked
 * there. Set to anything but an https address: a ConfigError (app/config.ts). A build stops on it;
 * a page that has it anyway writes it once to the console and shows the link as for an empty value.
 * infra/release/checks.mjs fails a production build whose page does not link a source.
 *
 * The page calls it "source code" with the address and says nothing about whether the
 * repository is public: the owner publishes it.
 *
 * This module is tiny on purpose: the footer of every public page imports it.
 */
import { BUILD_CONFIG, ConfigError, reportConfigError } from '../../config';

function sourceRepositoryUrl(): string | null {
  const value = BUILD_CONFIG.sourceRepositoryUrl;
  if (!(value instanceof ConfigError)) return value;
  reportConfigError(value);
  return null;
}

/** The source repository of this build, or null when the build was made with an empty or invalid address. */
export const SOURCE_REPOSITORY_URL: string | null = sourceRepositoryUrl();
