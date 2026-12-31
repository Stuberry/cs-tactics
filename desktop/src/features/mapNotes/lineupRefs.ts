import type { Coordinate } from '../../../src-tauri/bindings/Coordinate';
import type { Kind } from '../../../src-tauri/bindings/Kind';
import type { Side } from '../../../src-tauri/bindings/Side';
import type { WorkspaceModel } from '../../model/types';

/** What the canvas needs to draw a lineup reference: the lineup's own positions on this map. */
export interface LineupRefInfo {
  readonly id: string;
  readonly title: string;
  readonly kind: Kind;
  readonly side: Side;
  readonly stand: Coordinate | null;
  readonly land: Coordinate | null;
  readonly standPointId: string | null;
  readonly landPointId: string | null;
  readonly searchText: string;
}

export type LineupIndex = ReadonlyMap<string, LineupRefInfo>;

export function lineupIndex(model: WorkspaceModel): LineupIndex {
  const at = (id: string | undefined) => (id ? model.pointById.get(id)?.coordinate ?? null : null);
  return new Map(model.lineups.map(l => [l.id, {
    id: l.id, title: l.title, kind: l.kind, side: l.side,
    stand: at(l.stand?.id), land: at(l.land?.id),
    standPointId: l.stand?.id ?? null, landPointId: l.land?.id ?? null,
    searchText: l.searchText,
  }]));
}

/** Where a reference is anchored: the landing, or the stand when the lineup has no landing. */
export const anchorOf = (info: LineupRefInfo) => info.land ?? info.stand;

const dist = (a: Coordinate, b: Coordinate) => Math.hypot(a.x - b.x, a.y - b.y);

export interface Ranked { readonly info: LineupRefInfo; readonly distance: number }

/**
 * Lineups of `kind` closest to the picked throw and effect positions. The score is the distance from
 * the throw position to the lineup's stand plus the distance from the effect position to its landing,
 * in map-normalised units; with only one position picked, only that one counts.
 */
export function nearestLineups(index: LineupIndex, kind: Kind, throwAt: Coordinate | null, effectAt: Coordinate | null, limit = 5): Ranked[] {
  if (!throwAt && !effectAt) return [];
  const ranked: Ranked[] = [];
  for (const info of index.values()) {
    if (info.kind !== kind) continue;
    if ((throwAt && !info.stand) || (effectAt && !info.land)) continue;
    const distance = (throwAt ? dist(throwAt, info.stand!) : 0) + (effectAt ? dist(effectAt, info.land!) : 0);
    ranked.push({ info, distance });
  }
  return ranked.sort((a, b) => a.distance - b.distance || a.info.title.localeCompare(b.info.title)).slice(0, limit);
}

/** An existing point within `radius` (normalised) of `at`, to reuse instead of creating a near-duplicate. */
export function nearbyPoint(model: WorkspaceModel, at: Coordinate, radius = 0.015): string | null {
  let best: string | null = null, bestD = radius;
  for (const p of model.points) {
    if (!p.coordinate) continue;
    const d = dist(p.coordinate, at);
    if (d <= bestD) { best = p.id; bestD = d; }
  }
  return best;
}

/** Library search: every word must appear in the lineup's search text. */
export function searchLineups(index: LineupIndex, query: string, kind: Kind | null): LineupRefInfo[] {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  return [...index.values()]
    .filter(info => (!kind || info.kind === kind) && anchorOf(info) && words.every(word => info.searchText.toLowerCase().includes(word) || info.title.toLowerCase().includes(word)))
    .sort((a, b) => a.title.localeCompare(b.title));
}
