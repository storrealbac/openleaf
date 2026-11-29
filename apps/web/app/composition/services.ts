import type { App } from '@core/application';
import { createContext, useContext } from 'react';
import type { CompilerMonitor } from './instrumented';

/** What the screens use: the core's App plus what only the composition knows. */
export interface Services {
  app: App;
  monitor: CompilerMonitor;
  assetsBaseUrl: string;
}

export const ServicesContext = createContext<Services | null>(null);

export function useServices(): Services {
  const services = useContext(ServicesContext);
  if (!services) throw new Error('useServices: no ServicesContext provider');
  return services;
}
