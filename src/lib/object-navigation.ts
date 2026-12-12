import { useEffect, useRef, useState } from 'react';

/** Keep the selected row when narrow object workspaces move between list and detail. */
export function useObjectNavigation(initialId = '') {
  const [selected, setSelected] = useState(initialId);
  const [detailOpen, setDetailOpen] = useState(Boolean(initialId));
  const rows = useRef(new Map<string, HTMLButtonElement>());
  const back = useRef<HTMLButtonElement>(null);
  const listScroll = useRef<number | null>(null);

  function select(id: string) {
    if (!detailOpen) listScroll.current = window.scrollY;
    setSelected(id);
    setDetailOpen(true);
  }

  useEffect(() => {
    if (!detailOpen || !window.matchMedia('(max-width: 620px)').matches) return;
    const frame = requestAnimationFrame(() => back.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [detailOpen, selected]);

  function returnToList() {
    setDetailOpen(false);
    requestAnimationFrame(() => {
      const row = rows.current.get(selected);
      row?.focus({ preventScroll: listScroll.current !== null });
      if (listScroll.current !== null) window.scrollTo(0, listScroll.current);
    });
  }

  function rowRef(id: string, element: HTMLButtonElement | null) {
    if (element) rows.current.set(id, element);
    else rows.current.delete(id);
  }

  return { selected, select, detailOpen, back, rowRef, returnToList };
}
