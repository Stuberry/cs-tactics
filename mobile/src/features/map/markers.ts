// P1-T4: lineups + points -> map markers. Pure. Grouping is strictly by point id (rule 1).
import type { Coordinate } from '../../../src-tauri/bindings/Coordinate';
import type { Kind, LineupVM, PointVM } from '../../model';
import { kindRank } from '../../model';

export type MarkerRole = 'effect' | 'throw' | 'point';
export interface EffectMarker { readonly pointId: string; readonly name: string; readonly x: number; readonly y: number; readonly kinds: readonly Kind[]; readonly lineupIds: readonly string[]; readonly count: number }
export interface ThrowMarker { readonly pointId: string; readonly name: string; readonly x: number; readonly y: number; readonly kind: Kind | 'mixed'; readonly lineupIds: readonly string[]; readonly count: number }
export interface PointMarker { readonly pointId: string; readonly name: string; readonly x: number; readonly y: number }
export interface Trace { readonly lineupId: string; readonly from: string; readonly to: string; readonly kind: Kind }
export interface MarkerSet { readonly effects: readonly EffectMarker[]; readonly throws: readonly ThrowMarker[]; readonly traces: readonly Trace[]; readonly orphans: readonly PointMarker[] }

/** Rule 7: only complete, finite coordinates go on the map (x, y are normalised 0–1). */
export function placed(c: Coordinate | null | undefined): c is Coordinate {
  return !!c && Number.isFinite(c.x) && Number.isFinite(c.y);
}
const byId = <T extends { pointId: string }>(a: T, b: T) => (a.pointId < b.pointId ? -1 : a.pointId > b.pointId ? 1 : 0);
const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

export function buildMarkers(lineups: readonly LineupVM[], points: readonly PointVM[], opts: { hasFilter: boolean }): MarkerSet {
  const pointById = new Map(points.map(p => [p.id, p]));
  const at = (id: string | undefined) => { const p = id ? pointById.get(id) : undefined; return p && placed(p.coordinate) ? p : null; };
  const eff = new Map<string, { p: PointVM; kinds: Set<Kind>; ids: string[] }>();
  const thr = new Map<string, { p: PointVM; kinds: Set<Kind>; ids: string[] }>();
  const traces: Trace[] = [];
  const add = (m: typeof eff, p: PointVM, l: LineupVM) => {
    let e = m.get(p.id);
    if (!e) m.set(p.id, e = { p, kinds: new Set(), ids: [] });
    if (!e.ids.includes(l.id)) { e.ids.push(l.id); e.kinds.add(l.kind); }
  };
  for (const l of lineups) {
    const land = at(l.land?.id), stand = at(l.stand?.id);
    if (land) add(eff, land, l);
    if (stand) add(thr, stand, l);
    if (land && stand && land.id !== stand.id) traces.push({ lineupId: l.id, from: stand.id, to: land.id, kind: l.kind });
  }
  const effects: EffectMarker[] = [...eff.values()].map(({ p, kinds, ids }) => ({
    pointId: p.id, name: p.name, x: p.coordinate!.x, y: p.coordinate!.y,
    kinds: [...kinds].sort((a, b) => kindRank(a) - kindRank(b) || cmp(a, b)), lineupIds: ids, count: ids.length,
  })).sort(byId);
  const throws: ThrowMarker[] = [...thr.values()].map(({ p, kinds, ids }) => ({
    pointId: p.id, name: p.name, x: p.coordinate!.x, y: p.coordinate!.y,
    kind: kinds.size === 1 ? [...kinds][0]! : 'mixed' as const, lineupIds: ids, count: ids.length,
  })).sort(byId);
  const orphans: PointMarker[] = opts.hasFilter ? [] : points
    .filter(p => placed(p.coordinate) && p.asStand.length === 0 && p.asLand.length === 0 && !eff.has(p.id) && !thr.has(p.id))
    .map(p => ({ pointId: p.id, name: p.name, x: p.coordinate!.x, y: p.coordinate!.y })).sort(byId);
  traces.sort((a, b) => cmp(a.lineupId, b.lineupId));
  return { effects, throws, traces, orphans };
}
