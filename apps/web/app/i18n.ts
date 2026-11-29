import type { Namespace } from '@lib/i18n';
import { useTranslation } from 'react-i18next';

/** The namespaces the editor's pages load up front (routes/app-layout.tsx). */
export const APP_NAMESPACES = ['common', 'projects', 'files', 'editor', 'compile', 'pdf', 'selftest'] as const satisfies readonly Namespace[];

/**
 * The translate function for one namespace that also takes keys of the other
 * app namespaces as `ns:key` (typed). `useT` from @lib/i18n types one namespace only.
 */
export function useAppT<N extends (typeof APP_NAMESPACES)[number]>(namespace: N) {
  const rest = APP_NAMESPACES.filter((n) => n !== namespace);
  return useTranslation([namespace, ...rest]).t;
}
