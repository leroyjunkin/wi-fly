import { useEffect, useState } from 'react';

/**
 * Drives CSS enter transitions (`translate-x-full → translate-x-0` for the
 * detail sheet, fade/scale for the settings dialog). Returns false on the
 * first paint and flips to true on the next frame so the element transitions
 * out of its initial offset state. With the performance mode enabled
 * (`data-motion="off"`) it starts as true, so panels appear instantly
 * (CSS also zeroes every duration).
 */
export function useEnterOpen(): boolean {
  const [open, setOpen] = useState<boolean>(() => {
    if (typeof document === 'undefined') return true;
    return document.documentElement.dataset.motion === 'off';
  });

  useEffect(() => {
    if (open) return;
    let raf2 = 0;
    const raf1 = requestAnimationFrame(() => {
      raf2 = requestAnimationFrame(() => setOpen(true));
    });
    // Safety net: never leave a sheet/dialog hidden if rAF is throttled.
    const timer = window.setTimeout(() => setOpen(true), 120);
    return () => {
      cancelAnimationFrame(raf1);
      cancelAnimationFrame(raf2);
      window.clearTimeout(timer);
    };
  }, [open]);

  return open;
}
