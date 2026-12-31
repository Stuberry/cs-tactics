import { useMobileBack } from '../platform/mobileBack';
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { place, type Side } from './placement';
import './Popover.css';

export interface PopoverProps {
  open: boolean;
  onClose: () => void;
  anchorRef: RefObject<HTMLElement | null>;
  children: ReactNode;
  label?: string | undefined;
  tail?: boolean | undefined;
}

const FOCUSABLE = 'button:not(:disabled), [href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])';
const TAIL = 14;

export function Popover({ open, onClose, anchorRef, children, label, tail = true }: PopoverProps) {
  const box = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ side: Side; x: number; y: number; tailOffset: number; maxHeight: number | null } | null>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useMobileBack('popover', open, () => closeRef.current());

  // Follow the anchor every frame; close if the trigger is unmounted.
  useLayoutEffect(() => {
    if (!open) { setPos(null); return; }
    let raf = 0;
    const tick = () => {
      const a = anchorRef.current, b = box.current;
      if (!a || !a.isConnected) { closeRef.current(); return; }
      if (b) {
        const ar = a.getBoundingClientRect();
        const p = place({ left: ar.left, top: ar.top, width: ar.width, height: ar.height }, { width: b.offsetWidth, height: b.scrollHeight },
          { left: 8, top: 8, width: window.innerWidth - 16, height: window.innerHeight - 16 }, [], { gap: tail ? 10 : 6 });
        setPos(prev => prev && prev.x === p.x && prev.y === p.y && prev.side === p.side && prev.tailOffset === p.tailOffset && prev.maxHeight === p.maxHeight ? prev : p);
      }
      raf = requestAnimationFrame(tick);
    };
    tick();
    return () => cancelAnimationFrame(raf);
  }, [open, anchorRef, tail]);

  // Focus in on open, back to the trigger on close.
  useEffect(() => {
    if (!open) return;
    const trigger = anchorRef.current;
    const id = requestAnimationFrame(() => (box.current?.querySelector<HTMLElement>(FOCUSABLE) ?? box.current)?.focus());
    return () => { cancelAnimationFrame(id); if (trigger?.isConnected) trigger.focus(); };
  }, [open, anchorRef]);

  useEffect(() => {
    if (!open) return;
    const down = (e: PointerEvent) => {
      const t = e.target as Node;
      if (box.current?.contains(t) || anchorRef.current?.contains(t)) return;
      // Floating layers opened from inside (e.g. a Combobox list portaled to body) count as inside.
      if (t instanceof Element && t.closest('[data-floating]')) return;
      closeRef.current();
    };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape' && !e.defaultPrevented) { e.stopPropagation(); closeRef.current(); } };
    document.addEventListener('pointerdown', down, true);
    document.addEventListener('keydown', key);
    return () => { document.removeEventListener('pointerdown', down, true); document.removeEventListener('keydown', key); };
  }, [open, anchorRef]);

  if (!open) return null;
  return createPortal(
    <div ref={box} className="popover" role="dialog" aria-label={label} tabIndex={-1} data-side={pos?.side}
      style={pos ? { left: pos.x, top: pos.y, maxHeight: pos.maxHeight ?? undefined } : { left: 0, top: 0, visibility: 'hidden' }}>
      {children}
      {tail && pos && <span className="popover-tail" aria-hidden="true"
        style={pos.side === 'top' || pos.side === 'bottom' ? { left: pos.tailOffset - TAIL / 2 } : { top: pos.tailOffset - TAIL / 2 }} />}
    </div>,
    document.body,
  );
}
