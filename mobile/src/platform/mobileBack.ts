import { useLayoutEffect, useRef } from 'react';
import { isMobileApp } from './mobilePlatform';

// A single native gesture dismisses just the foremost active surface, including portals.
const layers = { workspace: 10, search: 20, presentation: 30, library: 40, viewer: 50, popover: 60 } as const;
type Entry = { priority: number; run: () => void };
const handlers = new Set<Entry>();

function goBack(event: Event) {
  if (event.defaultPrevented) return;
  let top: Entry | undefined;
  for (const h of handlers) if (!top || h.priority >= top.priority) top = h;
  if (!top) return;
  event.preventDefault();
  event.stopImmediatePropagation();
  top.run();
}

function keyboard(event: KeyboardEvent) {
  if (event.key === 'Escape' && !event.isComposing) goBack(event);
}

export function useMobileBack(layer: keyof typeof layers, active: boolean, handler: () => void) {
  const current = useRef(handler);
  useLayoutEffect(() => { current.current = handler; });
  useLayoutEffect(() => {
    if (!isMobileApp || !active) return;
    const entry = { priority: layers[layer], run: () => current.current() };
    handlers.add(entry);
    if (handlers.size === 1) {
      window.addEventListener('cs2-mobile-back', goBack, true);
      window.addEventListener('keydown', keyboard, true);
    }
    return () => {
      handlers.delete(entry);
      if (handlers.size === 0) {
        window.removeEventListener('cs2-mobile-back', goBack, true);
        window.removeEventListener('keydown', keyboard, true);
      }
    };
  }, [layer, active]);
}
