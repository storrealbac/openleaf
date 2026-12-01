import type { App } from '@core/application';
import { createContext, useContext } from 'react';
import type { ConfigError } from '../config';
import type { CompilerMonitor } from './instrumented';

export interface DriveServices {
  linkedProjects(): Promise<ReadonlySet<string>>;
}

export interface CollabServices {
  relayCount: number;
  shareLink(remoteId: string): string;
}

export interface Services {
  app: App;
  monitor: CompilerMonitor;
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

export function useOptionalServices(): Services | null {
  return useContext(ServicesContext);
}
