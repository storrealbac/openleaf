import type { ReferenceSourcePort } from '@core/application';
import { createZoteroSource } from '@lib/refs-zotero';
import { BUILD_CONFIG, ConfigError, reportConfigError } from '../config';
import { loopbackOrigin, pageHooks, type PageHooks } from './page-hooks';
import { inertReferences } from './references-inert';

export function zoteroSimulatorOrigin(hooks: PageHooks | null = pageHooks(BUILD_CONFIG.e2eHooks)): string | null | ConfigError {
  return hooks ? loopbackOrigin(hooks.zoteroSimulator, '__zoteroSimulator') : null;
}

export function zoteroReferences(hooks: PageHooks | null): ReferenceSourcePort {
  const simulator = zoteroSimulatorOrigin(hooks);
  if (simulator instanceof ConfigError) {
    reportConfigError(simulator);
    return inertReferences;
  }
  return simulator ? createZoteroSource({ baseUrl: simulator }) : createZoteroSource();
}

export function restoreOnce(references: ReferenceSourcePort): void {
  references.restore().catch(() => {});
}
