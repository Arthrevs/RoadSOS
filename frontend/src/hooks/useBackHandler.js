import { useEffect, useRef } from 'react';
import { pushBackHandler } from '../utils/backStack';

/** While `active`, the Android Back button calls `onBack`. */
export function useBackHandler(active, onBack) {
  const latest = useRef(onBack);
  latest.current = onBack;
  useEffect(() => {
    if (!active) return undefined;
    return pushBackHandler(() => latest.current());
  }, [active]);
}
