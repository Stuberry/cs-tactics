// Shared anchoring for Popover and the point card (02 P2-T2 "点位卡：锚定"). Pure: no React.

export interface Rect { left: number; top: number; width: number; height: number }
export interface Size { width: number; height: number }
export type Side = 'top' | 'bottom' | 'right' | 'left';

export interface PlacementOptions {
  /** Gap between anchor and floating box. */
  gap?: number;
  /** Minimum distance from the tail centre to a card corner. */
  tailInset?: number;
  order?: readonly Side[];
}

export interface Placement {
  side: Side;
  x: number;
  y: number;
  /** Tail centre measured along the edge facing the anchor, from the box's left (top/bottom) or top (left/right). */
  tailOffset: number;
  /** Height limit when nothing fitted (box scrolls internally); null when the natural height fits. */
  maxHeight: number | null;
}

const right = (r: Rect) => r.left + r.width;
const bottom = (r: Rect) => r.top + r.height;

function clampInto(pos: number, size: number, min: number, max: number): number {
  if (size >= max - min) return min;
  return Math.min(Math.max(pos, min), max - size);
}

function overlapArea(a: Rect, b: Rect): number {
  const w = Math.min(right(a), right(b)) - Math.max(a.left, b.left);
  const h = Math.min(bottom(a), bottom(b)) - Math.max(a.top, b.top);
  return w > 0 && h > 0 ? w * h : 0;
}

const inside = (a: Rect, c: Rect) => a.left >= c.left && a.top >= c.top && right(a) <= right(c) && bottom(a) <= bottom(c);

function candidate(side: Side, anchor: Rect, size: Size, c: Rect, gap: number): Rect {
  const cx = anchor.left + anchor.width / 2, cy = anchor.top + anchor.height / 2;
  switch (side) {
    case 'top': return { left: clampInto(cx - size.width / 2, size.width, c.left, right(c)), top: anchor.top - gap - size.height, ...size };
    case 'bottom': return { left: clampInto(cx - size.width / 2, size.width, c.left, right(c)), top: bottom(anchor) + gap, ...size };
    case 'right': return { left: right(anchor) + gap, top: clampInto(cy - size.height / 2, size.height, c.top, bottom(c)), ...size };
    case 'left': return { left: anchor.left - gap - size.width, top: clampInto(cy - size.height / 2, size.height, c.top, bottom(c)), ...size };
  }
}

function tail(side: Side, anchor: Rect, box: Rect, inset: number): number {
  const horizontal = side === 'top' || side === 'bottom';
  const along = horizontal ? anchor.left + anchor.width / 2 - box.left : anchor.top + anchor.height / 2 - box.top;
  const len = horizontal ? box.width : box.height;
  if (len <= inset * 2) return len / 2;
  return Math.min(Math.max(along, inset), len - inset);
}

export function place(anchor: Rect, size: Size, container: Rect, forbidden: readonly Rect[] = [], opts: PlacementOptions = {}): Placement {
  const gap = opts.gap ?? 12, inset = opts.tailInset ?? 18;
  const order = opts.order ?? ['top', 'bottom', 'right', 'left'];
  let best: { side: Side; box: Rect; clipped: number } | null = null;
  for (const side of order) {
    const box = candidate(side, anchor, size, container, gap);
    if (inside(box, container) && forbidden.every(f => overlapArea(box, f) === 0)) {
      return { side, x: box.left, y: box.top, tailOffset: tail(side, anchor, box, inset), maxHeight: null };
    }
    const clipped = box.width * box.height - overlapArea(box, container);
    if (best === null || clipped < best.clipped) best = { side, box, clipped };
  }
  // Step 3: nothing fits — least-clipped side, height limited to what the container offers on that side.
  const { side } = best ?? { side: 'bottom' as Side };
  const avail = side === 'top' ? anchor.top - gap - container.top
    : side === 'bottom' ? bottom(container) - bottom(anchor) - gap
    : container.height;
  const maxHeight = Math.max(0, Math.min(size.height, avail));
  const box = candidate(side, anchor, { width: size.width, height: maxHeight }, container, gap);
  return { side, x: box.left, y: box.top, tailOffset: tail(side, anchor, box, inset), maxHeight };
}
