// Anchored positioning of a point-style card next to its marker (shared by CardHost's point card and the hover peek).
import type { Size } from '../map/viewport';
import type { MarkerRole } from '../map/markers';
import type { MapViewApi } from '../map/MapView';
import { place, type Rect } from '../../ui/placement';
import { ANCHOR_PAD, CONTAINER_PAD, POINT_CARD_W } from './placement';

export const anchorContainer = (area: Size): Rect => ({ left: CONTAINER_PAD, top: CONTAINER_PAD, width: area.width - CONTAINER_PAD * 2, height: area.height - CONTAINER_PAD * 2 });

// Use an independent translation so positioning and entry transforms compose.
// Some older system WebViews only support absolute coordinates.
const canTranslate = typeof CSS !== 'undefined' && CSS.supports('translate', '1px');
const origins = new WeakMap<HTMLElement, { left: number; top: number }>();
export const cardOrigin = (el: HTMLElement) => origins.get(el) ?? { left: el.offsetLeft, top: el.offsetTop };

export function positionCard(el: HTMLElement, left: number, top: number) {
  const previous = origins.get(el);
  if (previous?.left === left && previous.top === top) return;
  if (canTranslate) {
    if (!previous) { el.style.left = '0px'; el.style.top = '0px'; }
    el.style.translate = `${left}px ${top}px`;
  } else {
    el.style.left = left + 'px';
    el.style.top = top + 'px';
  }
  origins.set(el, { left, top });
}

const rectIn = (host: HTMLElement, el: Element): Rect => {
  const hr = host.getBoundingClientRect(), r = el.getBoundingClientRect();
  return { left: r.left - hr.left, top: r.top - hr.top, width: r.width, height: r.height };
};

export interface AnchorInput {
  el: HTMLElement;
  tail: HTMLElement | null;
  api: MapViewApi;
  area: Size;
  host: HTMLElement | null;
  pointId: string;
  marker: MarkerRole;
  /** Also keep clear of the docked lineup/group card (the peek). */
  avoidDocked?: boolean | undefined;
  moving?: boolean | undefined;
}

// Frame callbacks are geometry-only. Remeasure on content/layout changes, not on camera ticks.
const measurements = new WeakMap<HTMLElement, { height: number; forbidden: Rect[] }>();

/** Positions `el` (and its tail) next to the marker; off-map markers keep the card at the edge without a tail. */
export function anchorToMarker(i: AnchorInput): void {
  const { el, tail, host } = i;
  const container = anchorContainer(i.area);
  let cached = i.moving ? measurements.get(el) : undefined;
  if (!cached) {
    el.style.width = `${POINT_CARD_W}px`;
    el.style.maxHeight = '';
    const height = el.offsetHeight;
    const forbidden: Rect[] = [];
    const zb = host?.querySelector('.map-zoombar');
    if (host && zb) forbidden.push(rectIn(host, zb));
    if (host && i.avoidDocked) {
      const docked = host.querySelector('.ch[data-mode="docked"]');
      if (docked) forbidden.push(rectIn(host, docked));
    }
    cached = { height, forbidden };
    measurements.set(el, cached);
  }
  const { height, forbidden } = cached;
  const size = { width: POINT_CARD_W, height };
  const m = i.api.getMarkerRect(i.pointId, i.marker);
  let anchor: Rect = m ? { left: m.left - ANCHOR_PAD, top: m.top - ANCHOR_PAD, width: m.width + ANCHOR_PAD * 2, height: m.height + ANCHOR_PAD * 2 }
    : { left: container.left + container.width - 1, top: container.top, width: 1, height: 1 };
  const cx = anchor.left + anchor.width / 2, cy = anchor.top + anchor.height / 2;
  const off = !m || cx < container.left || cy < container.top || cx > container.left + container.width || cy > container.top + container.height;
  if (off) {
    // Marker left the map area: the card stays at the edge, no tail (P2-T2 step 5).
    const clx = Math.min(Math.max(cx, container.left), container.left + container.width);
    const cly = Math.min(Math.max(cy, container.top), container.top + container.height);
    anchor = { left: clx - 1, top: cly - 1, width: 2, height: 2 };
  }
  const pl = place(anchor, size, container, forbidden);
  let x = pl.x, y = pl.y;
  if (off) {
    x = Math.min(Math.max(x, container.left), container.left + container.width - size.width);
    y = Math.min(Math.max(y, container.top), container.top + Math.max(0, container.height - (pl.maxHeight ?? size.height)));
  }
  positionCard(el, x, y);
  el.style.maxHeight = pl.maxHeight == null ? '' : `${pl.maxHeight}px`;
  if (el.dataset.side !== pl.side) el.dataset.side = pl.side;
  const horiz = pl.side === 'top' || pl.side === 'bottom';
  el.style.transformOrigin = horiz ? `${pl.tailOffset}px ${pl.side === 'top' ? '100%' : '0'}` : `${pl.side === 'left' ? '100%' : '0'} ${pl.tailOffset}px`;
  if (tail) {
    tail.style.display = off ? 'none' : '';
    if (tail.dataset.side !== pl.side) tail.dataset.side = pl.side;
    tail.style.left = horiz ? `${pl.tailOffset}px` : '';
    tail.style.top = horiz ? '' : `${pl.tailOffset}px`;
  }
}
