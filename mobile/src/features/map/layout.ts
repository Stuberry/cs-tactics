// P1-T4b: display-only layout in screen space — same-coordinate spreading and labels. No clustering (user decision 2026-11-17).
// Never changes stored coordinates. Input/output positions are screen (or scale-relative) pixels.
import type { MarkerRole } from './markers';

export interface LayoutItem { readonly key: string; readonly pointId: string; readonly role: MarkerRole; readonly x: number; readonly y: number }
export interface Placed { readonly x: number; readonly y: number }

export const SPREAD_EPS = 4;
export const SPREAD_RADIUS = 6;

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const dist = (a: Placed, b: Placed) => Math.hypot(a.x - b.x, a.y - b.y);

/** Connected components over pairs closer than `reach` (grid-bucketed, so ~O(n)), filtered by `linked`. */
function components(pts: readonly Placed[], reach: number, linked: (i: number, j: number) => boolean): number[][] {
  const n = pts.length;
  const parent = Array.from({ length: n }, (_, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i]!)));
  const grid = new Map<string, number[]>();
  const cell = (v: number) => Math.floor(v / reach);
  pts.forEach((p, i) => { const k = `${cell(p.x)},${cell(p.y)}`; const b = grid.get(k); if (b) b.push(i); else grid.set(k, [i]); });
  pts.forEach((p, i) => {
    const cx = cell(p.x), cy = cell(p.y);
    for (let gx = cx - 1; gx <= cx + 1; gx++) for (let gy = cy - 1; gy <= cy + 1; gy++) {
      for (const j of grid.get(`${gx},${gy}`) ?? []) if (j > i && linked(i, j)) parent[find(i)] = find(j);
    }
  });
  const groups = new Map<number, number[]>();
  for (let i = 0; i < n; i++) { const r = find(i); const g = groups.get(r); if (g) g.push(i); else groups.set(r, [i]); }
  return [...groups.values()];
}

/** Rule 1: markers of the same role closer than 4px are spread on a 6px ring, ordered by point id. */
export function spreadOverlaps(items: readonly LayoutItem[]): Map<string, Placed> {
  const out = new Map<string, Placed>();
  const byRole = new Map<MarkerRole, LayoutItem[]>();
  for (const it of items) { const l = byRole.get(it.role); if (l) l.push(it); else byRole.set(it.role, [it]); }
  for (const list of byRole.values()) {
    // Sort first so the union-find and the ring order do not depend on input order.
    const sorted = [...list].sort((a, b) => cmp(a.pointId, b.pointId) || cmp(a.key, b.key));
    for (const g of components(sorted, SPREAD_EPS, (i, j) => dist(sorted[i]!, sorted[j]!) < SPREAD_EPS)) {
      const members = g.map(i => sorted[i]!);
      if (members.length === 1) { out.set(members[0]!.key, { x: members[0]!.x, y: members[0]!.y }); continue; }
      const cx = members.reduce((s, m) => s + m.x, 0) / members.length, cy = members.reduce((s, m) => s + m.y, 0) / members.length;
      members.forEach((m, i) => {
        const a = -Math.PI / 2 + (2 * Math.PI * i) / members.length;
        out.set(m.key, { x: cx + SPREAD_RADIUS * Math.cos(a), y: cy + SPREAD_RADIUS * Math.sin(a) });
      });
    }
  }
  return out;
}

/** Name pills (P1-T5): below first; on overlap with an earlier pill go above; still overlapping -> hidden. */
export interface LabelBox { readonly key: string; readonly x: number; readonly y: number; readonly width: number; readonly height: number; readonly markerHalf: number }
export type LabelPlace = 'below' | 'above' | 'hidden';
export const LABEL_GAP = 6;
export function placeLabels(boxes: readonly LabelBox[]): Map<string, LabelPlace> {
  const taken: { l: number; t: number; r: number; b: number }[] = [];
  const out = new Map<string, LabelPlace>();
  const hits = (r: { l: number; t: number; r: number; b: number }) => taken.some(o => r.l < o.r && r.r > o.l && r.t < o.b && r.b > o.t);
  for (const b of boxes) {
    const l = b.x - b.width / 2, r = b.x + b.width / 2;
    const below = { l, r, t: b.y + b.markerHalf + LABEL_GAP, b: b.y + b.markerHalf + LABEL_GAP + b.height };
    const above = { l, r, t: b.y - b.markerHalf - LABEL_GAP - b.height, b: b.y - b.markerHalf - LABEL_GAP };
    if (!hits(below)) { taken.push(below); out.set(b.key, 'below'); }
    else if (!hits(above)) { taken.push(above); out.set(b.key, 'above'); }
    else out.set(b.key, 'hidden');
  }
  return out;
}
/** Max 14 characters, then an ellipsis. */
export const truncateLabel = (s: string) => ([...s].length > 14 ? [...s].slice(0, 14).join('') + '…' : s);
export const estimateLabelWidth = (s: string) => [...s].reduce((w, ch) => w + (/[⺀-￿]/.test(ch) ? 11.5 : 6.6), 0) + 16;
