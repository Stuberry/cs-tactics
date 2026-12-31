// 02 P2-T2 card position: docking, temporary list collapse, map yielding. Pure.
// Anchoring itself (point card) is ui/placement `place()`; this file only adds what is card-specific.
import type { Insets, Point2, Size, Viewport } from '../map/viewport';

export interface Box { readonly left: number; readonly top: number; readonly width: number; readonly height: number }

export const DOCK_MARGIN = 14;
export const LINEUP_CARD_W = 436;
export const GROUP_CARD_W = 366;
export const POINT_CARD_W = 330;
export const MIN_MAP_W = 420;
export const YIELD_INSET = 40;
export const ANCHOR_PAD = 6;
export const CONTAINER_PAD = 12;

export const dockWidth = (type: 'lineup' | 'group') => (type === 'group' ? GROUP_CARD_W : LINEUP_CARD_W);

/** Docked inside the map area's right edge; height grows with content up to `maxHeight`. */
export function dockedRect(area: Size, type: 'lineup' | 'group'): Box & { readonly maxHeight: number } {
  const width = Math.min(dockWidth(type), Math.max(0, area.width - DOCK_MARGIN * 2));
  const maxHeight = Math.max(0, area.height - DOCK_MARGIN * 2);
  return { left: area.width - DOCK_MARGIN - width, top: DOCK_MARGIN, width, height: maxHeight, maxHeight };
}

/** Map width left uncovered by a docked card of `cardWidth`. */
export const unobstructed = (mapWidth: number, cardWidth: number) => mapWidth - cardWidth - DOCK_MARGIN;

export type DockDecision = 'fits' | 'collapseList' | 'sheet';
/**
 * `mapWidth`: map area width as laid out now; `mapWidthCollapsed`: what it would be with the list collapsed
 * (equal to `mapWidth` when the list already is).
 */
export function dockDecision(mapWidth: number, mapWidthCollapsed: number, cardWidth: number): DockDecision {
  if (unobstructed(mapWidth, cardWidth) >= MIN_MAP_W) return 'fits';
  if (unobstructed(mapWidthCollapsed, cardWidth) >= MIN_MAP_W) return 'collapseList';
  return 'sheet';
}

/** Largest axis-aligned rectangle of `outer` that does not intersect `card` (one of the four side strips). */
export function largestFreeRect(outer: Box, card: Box | null): Box {
  if (!card) return outer;
  const r = (b: Box) => b.left + b.width, btm = (b: Box) => b.top + b.height;
  const ix = Math.max(outer.left, card.left), iy = Math.max(outer.top, card.top);
  const ir = Math.min(r(outer), r(card)), ib = Math.min(btm(outer), btm(card));
  if (ir <= ix || ib <= iy) return outer;
  const cands: Box[] = [
    { left: outer.left, top: outer.top, width: ix - outer.left, height: outer.height },
    { left: ir, top: outer.top, width: r(outer) - ir, height: outer.height },
    { left: outer.left, top: outer.top, width: outer.width, height: iy - outer.top },
    { left: outer.left, top: ib, width: outer.width, height: btm(outer) - ib },
  ];
  return cands.reduce((a, b) => (b.width * b.height > a.width * a.height ? b : a));
}

export const insetBox = (b: Box, d: number): Box => {
  const w = Math.max(0, b.width - d * 2), h = Math.max(0, b.height - d * 2);
  return { left: b.left + (b.width - w) / 2, top: b.top + (b.height - h) / 2, width: w, height: h };
};

export interface YieldInput {
  readonly vp: Viewport;
  readonly area: Size;
  /** Content pixel size (points are normalised 0–1). */
  readonly content: Size;
  /** Normalised coordinates that must stay visible. */
  readonly points: readonly Point2[];
  /** Card rect in map-area pixels (null in the narrow sheet, which is passed as `insets`). */
  readonly card: Box | null;
  readonly insets?: Insets | undefined;
  readonly fit: number;
  /** The user panned/zoomed since the card opened: no more yielding. */
  readonly manual: boolean;
}

const EPS = 1e-6;

/** Target viewport, or null when nothing needs to move. */
export function yieldViewport(i: YieldInput): Viewport | null {
  if (i.manual || !i.points.length) return null;
  const ins = i.insets ?? { top: 0, right: 0, bottom: 0, left: 0 };
  const outer: Box = { left: ins.left, top: ins.top, width: Math.max(1, i.area.width - ins.left - ins.right), height: Math.max(1, i.area.height - ins.top - ins.bottom) };
  const vis = insetBox(largestFreeRect(outer, i.card), YIELD_INSET);
  const px = i.points.map(p => ({ x: p.x * i.content.width, y: p.y * i.content.height }));
  const onScreen = (p: Point2, vp: Viewport) => ({ x: p.x * vp.scale + vp.tx, y: p.y * vp.scale + vp.ty });
  const within = (p: Point2) => p.x >= vis.left - EPS && p.x <= vis.left + vis.width + EPS && p.y >= vis.top - EPS && p.y <= vis.top + vis.height + EPS;
  if (px.every(p => within(onScreen(p, i.vp)))) return null;
  const minX = Math.min(...px.map(p => p.x)), maxX = Math.max(...px.map(p => p.x));
  const minY = Math.min(...px.map(p => p.y)), maxY = Math.max(...px.map(p => p.y));
  const bw = maxX - minX, bh = maxY - minY;
  let scale = i.vp.scale;
  if (bw > EPS || bh > EPS) {
    const need = Math.min(bw > EPS ? vis.width / bw : Infinity, bh > EPS ? vis.height / bh : Infinity);
    scale = Math.max(i.fit * 0.5, Math.min(i.vp.scale, need));
  }
  const cx = (minX + maxX) / 2, cy = (minY + maxY) / 2;
  const mx = vis.left + vis.width / 2, my = vis.top + vis.height / 2;
  return { scale, tx: mx - cx * scale, ty: my - cy * scale };
}
