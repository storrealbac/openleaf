import type { App } from '@core/application';
import { createContext, useContext } from 'react';
import type { ConfigError } from '../config';
import type { CompilerMonitor } from './instrumented';

/**
 * What the screens need for Google Drive beyond the core's App. Present only
 * when a Drive account can be used (a Google client id is configured, or an
 * end-to-end run points the app at the Drive simulator). Null otherwise: then
 * every Drive control is hidden and the app looks and behaves as without Drive.
 */
export interface DriveServices {
  /** Ids of the local projects linked to a Drive file. Reads the local store only; never contacts Drive. */
  linkedProjects(): Promise<ReadonlySet<string>>;
}

/**
 * Live collaboration, beyond the core's App. Present only when a project can be
 * shared at all: Google Drive is usable and at least one relay is configured.
 * Null otherwise: no Share control, no people, no collaboration state, and the
 * core opens no socket (its transport has no relay).
 */
export interface CollabServices {
  /** How many relays the page's rooms use. */
  relayCount: number;
  /** The link that opens a project shared through Google Drive: `<origin>/join#<file id>`. */
  shareLink(remoteId: string): string;
}

/** What the screens use: the core's App plus what only the composition knows. */
export interface Services {
  app: App;
  monitor: CompilerMonitor;
  /** Where the TeX files are served, or why the build has no valid address (the self-test shows it). */
  assetsBaseUrl: string | ConfigError;
  drive: DriveServices | null;
  collab: CollabServices | null;
}

export const ServicesContext = createContext<Services | null>(null);

export function useServices(): Services {
  const services = useContext(ServicesContext);
  if (!services) throw new Error('useServices: no ServicesContext provider');
  return services;
}

/** The services when a provider is there, else null (for views also shown outside the app, such as the header). */
export function useOptionalServices(): Services | null {
  return useContext(ServicesContext);
}
