import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { sheetHeight, sheetRelease, sheetStep, type SheetSnap } from './sheetLogic';
import { zh } from '../text/zh';
import './Sheet.css';

export interface SheetProps {
  snap: SheetSnap;
  onSnapChange: (s: SheetSnap) => void;
  title: ReactNode;
  children?: ReactNode;
  contained?: boolean | undefined;
  halfRatio?: number | undefined;
  tapToExpand?: boolean | undefined;
}

type Drag = {
  pointerId: number; startY: number; startH: number; lastY: number;
  lastT: number; velocity: number; moved: boolean;
};

export function Sheet({ snap, onSnapChange, title, children, contained = false, halfRatio, tapToExpand = false }: SheetProps) {
  const root = useRef<HTMLDivElement>(null);
  const drag = useRef<Drag | null>(null);
  const frame = useRef(0);
  const pose = useRef<number | null>(null);
  const fallback = useRef(0);
  const [viewport, setViewport] = useState(() => window.innerHeight);
  const max = sheetHeight('full', viewport);
  const target = Math.min(sheetHeight(snap, viewport, halfRatio), max);
  const bounded = (h: number) => Math.min(max, Math.max(56, h));
  const translate = (h: number) => 'translate3d(0,' + (max - h) + 'px,0)';

  useLayoutEffect(() => {
    const host = contained ? root.current?.parentElement : null;
    const measure = () => setViewport(host?.clientHeight || window.innerHeight);
    const observer = host ? new ResizeObserver(measure) : null;
    if (host && observer) observer.observe(host);
    window.addEventListener('resize', measure);
    measure();
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', measure);
      cancelAnimationFrame(frame.current);
      window.clearTimeout(fallback.current);
    };
  }, [contained]);

  // Size the scroll area before expanding, after contracting. Only one layer
  // moves in between; nested lists need no measurements on individual frames.
  const settle = () => {
    const el = root.current;
    if (el && !drag.current) el.style.setProperty('--sheet-inset', (max - target) + 'px');
  };
  const finishSnap = () => {
    window.clearTimeout(fallback.current);
    if (root.current) delete root.current.dataset.travel;
    settle();
  };
  const moveToSnap = () => {
    const el = root.current;
    if (!el) return;
    delete el.dataset.dragging;
    const inset = parseFloat(el.style.getPropertyValue('--sheet-inset'));
    const instant = !el.style.transform || matchMedia('(prefers-reduced-motion: reduce)').matches
      || document.documentElement.dataset.motion === 'off';
    if (!Number.isFinite(inset) || max - target <= inset || instant) settle();
    const previous = pose.current;
    pose.current = target;
    el.style.transform = translate(target);
    if (instant || previous === null || previous === target) { finishSnap(); return; }
    // A fast sheet can travel beyond its grip in the time between a displayed
    // frame and touch dispatch. Extend the hit area behind the grip in transit.
    if (tapToExpand && Math.abs(previous - target) > 52) el.dataset.travel = previous > target ? 'down' : 'up';
    window.clearTimeout(fallback.current);
    fallback.current = window.setTimeout(finishSnap, 300);
  };
  useLayoutEffect(() => {
    cancelAnimationFrame(frame.current);
    frame.current = 0;
    drag.current = null;
    moveToSnap();
  }, [max, target]); // eslint-disable-line react-hooks/exhaustive-deps

  const release = (pointerId: number, next = snap) => {
    if (pointerId !== drag.current?.pointerId) return;
    cancelAnimationFrame(frame.current);
    frame.current = 0;
    drag.current = null;
    if (next === snap) { moveToSnap(); return; }
    // The owner may interpret a collapse as Back. If the snap doesn't change
    // in that case, return to the current snap on the next frame.
    frame.current = requestAnimationFrame(() => { frame.current = 0; moveToSnap(); });
    onSnapChange(next);
  };
  return (
    <div ref={root} className="sheet" data-snap={snap} data-contained={contained || undefined}
      style={{ height: max }} data-touch={tapToExpand || undefined}
      onTransitionEnd={e => { if (e.target === e.currentTarget && e.propertyName === 'transform') finishSnap(); }}>
      <div className="sheet-handle" role="slider" tabIndex={0} aria-label={zh.ui.sheetHandle}
        aria-valuemin={0} aria-valuemax={2} aria-valuenow={snap === 'collapsed' ? 0 : snap === 'half' ? 1 : 2}
        onKeyDown={e => {
          if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
            e.preventDefault();
            onSnapChange(sheetStep(snap, e.key === 'ArrowUp' ? 1 : -1));
          }
        }}
        onPointerDown={e => {
          const el = root.current;
          if (!el || drag.current || e.button !== 0) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          // Take over an interrupted animation at its displayed position.
          const bottom = contained ? el.parentElement!.getBoundingClientRect().bottom : window.innerHeight;
          const startH = bounded(bottom - el.getBoundingClientRect().top);
          drag.current = { pointerId: e.pointerId, startY: e.clientY, startH, lastY: e.clientY, lastT: e.timeStamp, velocity: 0, moved: false };
          cancelAnimationFrame(frame.current);
          frame.current = 0;
          window.clearTimeout(fallback.current);
          delete el.dataset.travel;
          pose.current = startH;
          el.dataset.dragging = 'true';
          el.style.transform = translate(startH);
        }}
        onPointerMove={e => {
          const d = drag.current;
          if (!d || d.pointerId !== e.pointerId) return;
          const dt = e.timeStamp - d.lastT;
          if (dt > 0) {
            const v = (e.clientY - d.lastY) / dt;
            d.velocity = d.moved && dt < 70 ? d.velocity * .35 + v * .65 : v;
          }
          d.lastY = e.clientY;
          d.lastT = e.timeStamp;
          if (!d.moved && Math.abs(d.lastY - d.startY) < 3) return;
          if (!d.moved) root.current?.style.setProperty('--sheet-inset', '0px');
          d.moved = true;
          if (frame.current) return;
          frame.current = requestAnimationFrame(() => {
            frame.current = 0;
            if (root.current && drag.current === d) {
              pose.current = bounded(d.startH + d.startY - d.lastY);
              root.current.style.transform = translate(pose.current);
            }
          });
        }}
        onPointerCancel={e => release(e.pointerId)} onLostPointerCapture={e => release(e.pointerId)}
        onPointerUp={e => {
          const d = drag.current;
          if (!d || d.pointerId !== e.pointerId) return;
          if (!d.moved && Math.abs(e.clientY - d.startY) < 5) {
            release(e.pointerId, tapToExpand ? snap === 'full' ? 'half' : 'full' : snap);
            return;
          }
          const speed = e.timeStamp - d.lastT < 90 ? d.velocity : 0;
          release(e.pointerId, sheetRelease(snap, bounded(d.startH + d.startY - e.clientY), viewport, speed, halfRatio));
        }}>
        <span className="sheet-grip" />
      </div>
      <div className="sheet-title">{title}</div>
      <div className="sheet-body">{children}</div>
    </div>
  );
}
