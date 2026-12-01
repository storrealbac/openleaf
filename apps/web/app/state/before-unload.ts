import { useEffect, useRef } from 'react';

export function useAskBeforeUnload(asks: () => boolean): void {
  const latest = useRef(asks);
  useEffect(() => {
    latest.current = asks;
  });
  useEffect(() => {
    const ask = (event: BeforeUnloadEvent) => {
      if (!latest.current()) return;
      event.preventDefault();
      event.returnValue = true;
    };
    window.addEventListener('beforeunload', ask);
    return () => window.removeEventListener('beforeunload', ask);
  }, []);
}
