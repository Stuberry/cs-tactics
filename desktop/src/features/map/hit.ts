// Marker hit-testing on display positions (screen px). Throw rings are drawn above effect squares.
import type { MarkerRole } from './markers';

export interface HitItem { readonly key: string; readonly pointId: string; readonly role: MarkerRole; readonly x: number; readonly y: number }
export const EFFECT_HALF = 15, EFFECT_SLOP = 4;
export const THROW_RADIUS = 10, THROW_SLOP = 6;
export const POINT_RADIUS = 7, POINT_SLOP = 6;
/** Dual-role offset: the ring of a point that is also an effect point shifts right-down by this much. */
export const DUAL_OFFSET = 10;

export function hitsItem(it: HitItem, x: number, y: number): boolean {
  if (it.role === 'effect') return Math.abs(x - it.x) <= EFFECT_HALF + EFFECT_SLOP && Math.abs(y - it.y) <= EFFECT_HALF + EFFECT_SLOP;
  const r = it.role === 'throw' ? THROW_RADIUS + THROW_SLOP : POINT_RADIUS + POINT_SLOP;
  const dx = x - it.x, dy = y - it.y;
  return dx * dx + dy * dy <= r * r;
}
const layer = (r: MarkerRole) => (r === 'effect' ? 0 : 1);
/** Top-most hit: throw/point over effect; within a layer the later item is on top. */
export function hitTest(items: readonly HitItem[], x: number, y: number): HitItem | null {
  let best: HitItem | null = null, bestRank = -1;
  items.forEach((it, i) => {
    if (!hitsItem(it, x, y)) return;
    const rank = layer(it.role) * 1e9 + i;
    if (rank > bestRank) { best = it; bestRank = rank; }
  });
  return best;
}
