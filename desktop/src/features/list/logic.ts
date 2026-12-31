// P1-T10: lineup list sort orders and area grouping. Pure; no React.
import type { Status } from '../../../src-tauri/bindings/Status';
import type { LineupVM, TagVM } from '../../model/types';

export type ListSort = 'updated' | 'name' | 'status' | 'area';
export const LIST_SORTS: readonly ListSort[] = ['updated', 'name', 'status', 'area'];
export const DEFAULT_LIST_SORT: ListSort = 'updated';

/** Sentinel area id for lineups without an area tag (label "未分区" comes from the text table). */
export const UNZONED = '__unzoned__';

const STATUS_RANK: Record<Status, number> = { new: 0, learning: 1, mastered: 2 };
const byId = (a: LineupVM, b: LineupVM) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
const byUpdated = (a: LineupVM, b: LineupVM) => b.updatedAt - a.updatedAt || byId(a, b);
const byOrderThenName = (a: TagVM, b: TagVM) =>
  (a.order ?? Infinity) - (b.order ?? Infinity) || a.name.localeCompare(b.name, 'zh') || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/** The lineup's primary area: its area tag with the lowest `order` (then name, id); null when none. */
export function primaryArea(l: LineupVM, tagsById: ReadonlyMap<string, TagVM>): TagVM | null {
  let best: TagVM | null = null;
  for (const id of l.tagIds) {
    const t = tagsById.get(id);
    if (t && t.dimension === 'area' && (!best || byOrderThenName(t, best) < 0)) best = t;
  }
  return best;
}

export interface AreaGroup { readonly areaId: string; readonly tag: TagVM | null; readonly lineups: readonly LineupVM[] }

/** Groups by primary area in tag order; `UNZONED` last; within a group most recently updated first. */
export function groupByArea(lineups: readonly LineupVM[], tagsById: ReadonlyMap<string, TagVM>): AreaGroup[] {
  const buckets = new Map<string, { tag: TagVM | null; lineups: LineupVM[] }>();
  for (const l of lineups) {
    const tag = primaryArea(l, tagsById);
    const key = tag?.id ?? UNZONED;
    let b = buckets.get(key);
    if (!b) { b = { tag, lineups: [] }; buckets.set(key, b); }
    b.lineups.push(l);
  }
  const zoned = [...buckets.entries()].filter(([k]) => k !== UNZONED).sort((a, b) => byOrderThenName(a[1].tag!, b[1].tag!));
  const out: AreaGroup[] = zoned.map(([areaId, b]) => ({ areaId, tag: b.tag, lineups: [...b.lineups].sort(byUpdated) }));
  const none = buckets.get(UNZONED);
  if (none) out.push({ areaId: UNZONED, tag: null, lineups: [...none.lineups].sort(byUpdated) });
  return out;
}

export function sortLineups(lineups: readonly LineupVM[], order: ListSort, tagsById: ReadonlyMap<string, TagVM>): LineupVM[] {
  switch (order) {
    case 'name': return [...lineups].sort((a, b) => a.title.localeCompare(b.title, 'zh') || byUpdated(a, b));
    case 'status': return [...lineups].sort((a, b) => STATUS_RANK[a.status] - STATUS_RANK[b.status] || byUpdated(a, b));
    case 'area': return groupByArea(lineups, tagsById).flatMap(g => g.lineups);
    default: return [...lineups].sort(byUpdated);
  }
}
