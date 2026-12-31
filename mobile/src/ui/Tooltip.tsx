import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { place } from './placement';
import './Tooltip.css';

export interface TooltipProps { text: string; children: ReactNode; side?: 'top' | 'bottom' | undefined }

// P0-T5: 500ms hover delay, immediate on keyboard focus, hidden on leave. Plain single-line text only.
export function Tooltip({ text, children, side = 'top' }: TooltipProps) {
  const wrap = useRef<HTMLSpanElement>(null);
  const tip = useRef<HTMLDivElement>(null);
  const timer = useRef<number | undefined>(undefined);
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ x: number; y: number } | null>(null);
  const hide = () => { window.clearTimeout(timer.current); setOpen(false); setPos(null); };
  useEffect(() => () => window.clearTimeout(timer.current), []);
  useLayoutEffect(() => {
    if (!open || !wrap.current || !tip.current) return;
    const a = wrap.current.getBoundingClientRect(), t = tip.current.getBoundingClientRect();
    const p = place({ left: a.left, top: a.top, width: a.width, height: a.height }, { width: t.width, height: t.height },
      { left: 4, top: 4, width: window.innerWidth - 8, height: window.innerHeight - 8 }, [],
      { gap: 6, order: side === 'top' ? ['top', 'bottom'] : ['bottom', 'top'] });
    setPos({ x: p.x, y: p.y });
  }, [open, side, text]);
  return (
    <span
      ref={wrap}
      className="tooltip-anchor"
      onMouseEnter={() => { window.clearTimeout(timer.current); timer.current = window.setTimeout(() => setOpen(true), 500); }}
      onMouseLeave={hide}
      onFocus={e => { if ((e.target as HTMLElement).matches(':focus-visible')) setOpen(true); }}
      onBlur={hide}
      onPointerDown={hide}
    >
      {children}
      {open && createPortal(
        <div ref={tip} role="tooltip" className="tooltip" style={pos ? { left: pos.x, top: pos.y } : { visibility: 'hidden', left: 0, top: 0 }}>{text}</div>,
        document.body,
      )}
    </span>
  );
}
