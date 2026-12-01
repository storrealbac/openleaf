import { useContext, useEffect } from 'react';
import { UNSAFE_FrameworkContext } from 'react-router';

export function useRouteAhead(routeId: string, wanted: boolean): void {
  const module = useContext(UNSAFE_FrameworkContext)?.manifest.routes[routeId]?.module;
  useEffect(() => {
    if (!wanted || module === undefined) return;
    import(/* @vite-ignore */ module).catch(() => {});
  }, [module, wanted]);
}
