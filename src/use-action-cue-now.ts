import { useEffect, useState } from 'react';
import { nextWindowCueAt } from './needs-action';

export function useActionCueNow(windowEnds: readonly number[]) {
  const [now, setNow] = useState(() => Date.now());
  const signature = windowEnds.join(',');
  useEffect(() => {
    const ends = signature ? signature.split(',').map(Number) : [];
    const at = nextWindowCueAt(now, ends);
    if (at === null) return;
    const delay = Math.min(Math.max(0, at - Date.now()), 2_147_483_647);
    const timer = window.setTimeout(() => setNow(Date.now()), delay);
    return () => window.clearTimeout(timer);
  }, [signature, now]);
  return now;
}
