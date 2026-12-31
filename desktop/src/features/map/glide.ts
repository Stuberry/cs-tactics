import type { Size, Viewport } from './viewport';

export function beginPan(id: number, x: number, y: number, time: number, vp: Viewport, moved = false) {
  return { id, x, y, vp, moved, time, previousX: x, previousY: y, vx: 0, vy: 0 };
}

type Pan = ReturnType<typeof beginPan>;

/** Time-based filtering keeps the release speed independent of touch sample rate. */
export function trackPan(pan: Pan, x: number, y: number, time: number) {
  const dt = time - pan.time;
  if (dt <= 0) return;
  const mix = 1 - Math.exp(-dt / 28);
  pan.vx += ((x - pan.previousX) / dt - pan.vx) * mix;
  pan.vy += ((y - pan.previousY) / dt - pan.vy) * mix;
  pan.previousX = x;
  pan.previousY = y;
  pan.time = time;
}

/** The camera's cubic ease-out starts at 3 * distance / duration.
 * Stop at a short, bounded distance so a flick never loses the target. */
export function glideTarget(pan: Pan, now: number, view: Viewport, area: Size) {
  const speed = Math.hypot(pan.vx, pan.vy);
  if (now - pan.time > 65 || speed < .22) return null;
  const ms = Math.min(270, 115 + 95 * speed);
  const factor = Math.min(ms / 3, Math.min(area.width, area.height) * .26 / speed);
  return { ms, vp: { ...view, tx: view.tx + pan.vx * factor, ty: view.ty + pan.vy * factor } };
}
