import { useEffect, useRef } from 'react';

/** The browser asks before the tab closes (or leaves the site) whenever `asks` says so at that moment. */
export function useAskBeforeUnload(asks: () => boolean): void {
  const latest = useRef(asks);
  useEffect(() => {
    latest.current = asks;
  });
  useEffect(() => {
    const ask = (event: BeforeUnloadEvent) => {
      if (!latest.current()) return;
      event.preventDefault();
      // Older browsers ask only when returnValue is set.
      event.returnValue = true;
    };
    window.addEventListener('beforeunload', ask);
    return () => window.removeEventListener('beforeunload', ask);
  }, []);
}
