// The code of another page, fetched before the person goes there, so that the click needs no network. Not React Router's
// <PrefetchPageLinks> or <Link prefetch>: when their download fails they reload the window (loadRouteModule), and an open
// project must not be replaced because of a page nobody has asked for.
import { useContext, useEffect } from 'react';
import { UNSAFE_FrameworkContext } from 'react-router';

/** Fetches a route's code (its id in routes.ts) while `wanted`. A failure is quiet: a click on the route asks again. */
export function useRouteAhead(routeId: string, wanted: boolean): void {
  const module = useContext(UNSAFE_FrameworkContext)?.manifest.routes[routeId]?.module;
  useEffect(() => {
    if (!wanted || module === undefined) return;
    import(/* @vite-ignore */ module).catch(() => {});
  }, [module, wanted]);
}
