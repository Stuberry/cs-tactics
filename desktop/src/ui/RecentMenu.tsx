// Recent-input quick fill: wraps one input; a click (or Alt+↓) shows 2–3 recent values under it.
// Items are fetched only when the menu opens, so idle fields and keystrokes cost nothing.
// ui/ may not import features/, so the caller supplies `items` (features/recent's recentFor).
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { zhRecent } from '../text/zhRecent';
import './RecentMenu.css';

export interface RecentMenuProps {
  /** Called on open; the caller excludes the current value. */
  items(): readonly string[];
  onPick(value: string): void;
  disabled?: boolean | undefined;
  children: ReactNode;
}

export function RecentMenu({ items, onPick, disabled, children }: RecentMenuProps) {
  const [list, setList] = useState<readonly string[] | null>(null);
  const [hi, setHi] = useState(-1);
  const menuRef = useRef<HTMLDivElement>(null);
  // Fields near the bottom of a scrolling card (怎么扔, 备注) would open the menu out of sight; bring it into view once.
  useLayoutEffect(() => { if (list) menuRef.current?.scrollIntoView({ block: 'nearest' }); }, [list]);
  const open = () => { if (!disabled && !list) { const xs = items(); if (xs.length) { setList(xs); setHi(-1); } } };
  const close = () => { if (list) setList(null); };
  const pick = (v: string) => { setList(null); onPick(v); };
  return (
    // Opens on click only (and Alt+↓): opening on Tab focus would drop a menu over the next controls while tabbing through.
    <div className="recent" onClick={open} onInput={close} onBlur={close}
      onKeyDown={e => {
        if (!list) { if (e.key === 'ArrowDown' && e.altKey) { e.preventDefault(); open(); } return; }
        // Stopping the synthetic event keeps it from the editor's document-level Esc (close card) handler.
        if (e.key === 'Escape') { e.stopPropagation(); setList(null); }
        else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); const n = list.length; setHi(h => (e.key === 'ArrowDown' ? (h + 1) % n : h <= 0 ? n - 1 : h - 1)); }
        else if (e.key === 'Enter' && hi >= 0 && !e.nativeEvent.isComposing) { e.preventDefault(); e.stopPropagation(); pick(list[hi]!); }
      }}>
      {children}
      {list && (
        // mousedown preventDefault keeps focus in the input, so blur doesn't close the menu before the click lands.
        <div ref={menuRef} className="recent-menu" role="listbox" aria-label={zhRecent.listLabel} onMouseDown={e => e.preventDefault()}>
          <div className="recent-head" aria-hidden="true">{zhRecent.heading}</div>
          {list.map((v, i) => (
            <div key={v} role="option" aria-selected={i === hi} className="recent-row" title={v} onMouseEnter={() => setHi(i)}
              onClick={e => { e.stopPropagation(); pick(v); }}>{v}</div>
          ))}
        </div>
      )}
    </div>
  );
}
