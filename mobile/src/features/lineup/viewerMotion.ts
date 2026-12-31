import type { Zoom } from './logic';

const motion = new WeakMap<HTMLImageElement, Animation>();
export const zoomTransform = (z: Zoom) => `translate3d(${z.x}px,${z.y}px,0) scale(${z.scale})`;

/** When a finger takes over an unfinished zoom, start at the displayed pose. */
export function interruptZoom(stage: HTMLElement | null, fallback: Zoom): Zoom {
  const img = stage?.querySelector<HTMLImageElement>('.iv-img');
  const active = img && motion.get(img);
  if (!img || !active || active.playState !== 'running') return fallback;
  const matrix = new DOMMatrixReadOnly(getComputedStyle(img).transform);
  active.cancel();
  return { scale: matrix.a, x: matrix.e, y: matrix.f };
}

/** Only discrete actions are eased. A continuous drag, pinch or wheel tracks input. */
export function animateZoom(stage: HTMLElement | null, from: Zoom, to: Zoom) {
  const img = stage?.querySelector<HTMLImageElement>('.iv-img');
  if (!img?.animate || document.documentElement.dataset.motion === 'off' ||
      window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const start = interruptZoom(stage, from);
  motion.set(img, img.animate([
    { transform: zoomTransform(start) },
    { transform: zoomTransform(to) },
  ], { duration: 175, easing: 'cubic-bezier(.2,.8,.22,1)' }));
}
