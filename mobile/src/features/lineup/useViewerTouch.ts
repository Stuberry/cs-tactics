import { useEffect, useRef, type PointerEvent, type RefObject } from 'react';
import { animateZoom, interruptZoom } from './viewerMotion';
import { toggleZoom, zoomAbout, ZOOM_FIT, type Zoom } from './logic';

type Point = { x: number; y: number };
type Stage = PointerEvent<HTMLDivElement>;
const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);
const midpoint = (a: Point, b: Point) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });

export function useViewerTouch(stage: RefObject<HTMLDivElement | null>, zoom: Zoom, setZoom: (z: Zoom) => void, go: (step: number) => void, canSwipe: boolean) {
  const touches = useRef(new Map<number, Point>());
  const origin = useRef<Point>({ x: 0, y: 0 });
  const lastTap = useRef<{ at: number; p: Point } | null>(null);
  const start = useRef<{ p: Point; zoom: Zoom; span: number; image: boolean } | null>(null);
  const moved = useRef(false);
  const size = useRef({ w: 0, h: 0, iw: 0, ih: 0 });
  const pending = useRef(zoom);
  const frame = useRef(0);
  useEffect(() => () => cancelAnimationFrame(frame.current), []);

  function update(z: Zoom, smooth = false) {
    const { w, h, iw, ih } = size.current;
    const limit = (x: number, max: number) => max <= 0 ? 0 : Math.max(-max, Math.min(x, max));
    pending.current = z.scale <= 1 ? ZOOM_FIT : {
      scale: z.scale, x: limit(z.x, (iw * z.scale - w) / 2), y: limit(z.y, (ih * z.scale - h) / 2),
    };
    if (smooth) {
      cancelAnimationFrame(frame.current);
      frame.current = 0;
      animateZoom(stage.current, zoom, pending.current);
      setZoom(pending.current);
      return;
    }
    if (!frame.current) frame.current = requestAnimationFrame(() => { frame.current = 0; setZoom(pending.current); });
  }
  const point = (e: Stage) => ({ x: e.clientX - origin.current.x, y: e.clientY - origin.current.y });
  function down(e: Stage) {
    if (e.button !== 0 || !stage.current || touches.current.size >= 2) return;
    if (!touches.current.size) {
      const box = stage.current.getBoundingClientRect();
      const img = stage.current.querySelector('img');
      size.current = { w: box.width, h: box.height, iw: img?.offsetWidth ?? 0, ih: img?.offsetHeight ?? 0 };
      origin.current = { x: box.left + box.width / 2, y: box.top + box.height / 2 };
      moved.current = false;
      if (!frame.current) {
        pending.current = interruptZoom(stage.current, zoom);
        if (pending.current !== zoom) setZoom(pending.current);
      }
    }
    (e.target as Element).setPointerCapture?.(e.pointerId);
    touches.current.set(e.pointerId, point(e));
    const [a, b] = touches.current.values();
    if (!a) return;
    if (b) { clearOffset(false); moved.current = true; lastTap.current = null; }
    start.current = { p: b ? midpoint(a, b) : a, span: b ? Math.max(1, distance(a, b)) : 0,
      zoom: pending.current, image: e.target instanceof HTMLImageElement };
  }

  const slide = useRef(0);
  const offset = useRef(0);
  useEffect(() => () => cancelAnimationFrame(slide.current), []);
  function showOffset(x: number) {
    offset.current = x;
    if (slide.current) return;
    slide.current = requestAnimationFrame(() => {
      slide.current = 0;
      if (!stage.current) return;
      stage.current.style.transform = 'translate3d(' + offset.current + 'px,0,0)';
    });
  }
  function clearOffset(restore: boolean) {
    if (slide.current) cancelAnimationFrame(slide.current);
    slide.current = 0;
    const el = stage.current;
    if (el && offset.current) {
      const from = el.style.transform;
      el.style.transform = '';
      if (restore && from && document.documentElement.dataset.motion !== 'off' && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
        el.animate?.([{ transform: from }, { transform: 'none' }], { duration: 155, easing: 'cubic-bezier(.2,.8,.22,1)' });
      }
    }
    offset.current = 0;
  }

  function move(e: Stage) {
    const d = start.current;
    if (!d || !touches.current.has(e.pointerId)) return;
    touches.current.set(e.pointerId, point(e));
    const [a, b] = touches.current.values();
    if (!a) return;
    const p = b ? midpoint(a, b) : a;
    if (distance(p, d.p) > 8) moved.current = true;
    if (!moved.current) return;
    if (!b && d.zoom.scale === 1) {
      const dx = p.x - d.p.x;
      if (Math.abs(dx) > Math.abs(p.y - d.p.y)) showOffset(Math.sign(dx) * Math.min(size.current.w * .44, Math.abs(dx) * .84));
      return;
    }
    clearOffset(false);
    const z = b && d.span ? zoomAbout(d.zoom, distance(a, b) / d.span, d.p) : d.zoom;
    update({ scale: z.scale, x: z.x + p.x - d.p.x, y: z.y + p.y - d.p.y });
  }

  function end(e: Stage) {
    const d = start.current;
    if (!d || !touches.current.delete(e.pointerId)) return;
    const [remaining] = touches.current.values();
    if (e.type === 'pointercancel') moved.current = true;
    start.current = remaining ? { p: remaining, zoom: pending.current, span: 0, image: true } : null;
    if (remaining || e.type === 'pointercancel') { clearOffset(true); return; }
    const p = point(e), dx = p.x - d.p.x, dy = p.y - d.p.y;
    if (distance(p, d.p) > 8) moved.current = true;
    if (moved.current) {
      lastTap.current = null;
      const change = canSwipe && d.span === 0 && d.zoom.scale === 1 && Math.abs(dx) >= 48 && Math.abs(dx) > Math.abs(dy) * 1.4;
      clearOffset(!change);
      if (change) go(dx < 0 ? 1 : -1);
    } else if (d.image) {
      const last = lastTap.current;
      if (last && e.timeStamp - last.at < 320 && distance(p, last.p) < 32) {
        update(toggleZoom(d.zoom, p), true);
        lastTap.current = null;
      } else lastTap.current = { at: e.timeStamp, p };
    }
  }
  return { onPointerDown: down, onPointerMove: move, onPointerUp: end, onPointerCancel: end, moved };
}
