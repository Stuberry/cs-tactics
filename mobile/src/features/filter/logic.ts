// P1-T7 / P1-T8: filter state, pass conditions, option counts, type-click transitions,
// new-lineup prefill and saved-view conversion. Pure; no React.
import type { Kind } from '../../../src-tauri/bindings/Kind';
import type { Side } from '../../../src-tauri/bindings/Side';
import type { Status } from '../../../src-tauri/bindings/Status';
import type { SavedFilter } from '../../../src-tauri/bindings/SavedFilter';
import type { LineupVM, WorkspaceModel } from '../../model/types';
import { normalizeSearch } from '../../model/build';

export type FilterSide = 'all' | 'T' | 'CT';

export interface Filter {
  /** Empty = any kind (decoy / other included). */
  readonly kinds: readonly Kind[];
  readonly side: FilterSide;
  /** Area + nature (+ custom) tag ids; AND. */
  readonly tagIds: readonly string[];
  /** Technique tag ids; UI grouping only, matched against the same `Recipe.tags` (F-17); AND. */
  readonly techniqueIds: readonly string[];
  /** Empty = any status. */
  readonly statuses: readonly Status[];
  readonly groupId: string | null;
  readonly q: string;
}

export const emptyFilter: Filter = Object.freeze({ kinds: [], side: 'all', tagIds: [], techniqueIds: [], statuses: [], groupId: null, q: '' }) as Filter;

export const ALL_KINDS: readonly Kind[] = ['smoke', 'flash', 'molotov', 'he', 'decoy', 'other'];
export const MAIN_KINDS: readonly Kind[] = ['smoke', 'flash', 'molotov', 'he'];
export const ALL_STATUSES: readonly Status[] = ['new', 'learning', 'mastered'];

/** Split a query into normalised words (rule 4); blank -> []. */
export function queryWords(q: string): string[] {
  const n = normalizeSearch(q);
  return n ? n.split(' ') : [];
}

/** Whether any condition other than the search term is set. */
export function hasConditions(f: Filter): boolean {
  return f.kinds.length > 0 || f.side !== 'all' || f.tagIds.length > 0 || f.techniqueIds.length > 0 || f.statuses.length > 0 || f.groupId !== null;
}

export interface FilterContext {
  readonly words: readonly string[];
  /** Deep member set of the filter's group; empty set when the group does not exist. */
  readonly groupMembers: ReadonlySet<string> | null;
}

const EMPTY_SET: ReadonlySet<string> = new Set();
const deepSets = new WeakMap<WorkspaceModel, Map<string, ReadonlySet<string>>>();
function groupSet(model: WorkspaceModel, groupId: string): ReadonlySet<string> {
  let m = deepSets.get(model);
  if (!m) { m = new Map(); deepSets.set(model, m); }
  let s = m.get(groupId);
  if (!s) { s = new Set(model.groupById.get(groupId)?.lineupIdsDeep ?? []); m.set(groupId, s); }
  return s;
}

export function makeContext(model: WorkspaceModel, filter: Filter): FilterContext {
  return { words: queryWords(filter.q), groupMembers: filter.groupId === null ? null : groupSet(model, filter.groupId) ?? EMPTY_SET };
}

const sideOk = (side: FilterSide, s: Side) => side === 'all' || s === side || s === 'both';
const tagsOk = (f: Filter, l: LineupVM) => f.tagIds.every(t => l.tagIds.includes(t)) && f.techniqueIds.every(t => l.tagIds.includes(t));
const textOk = (words: readonly string[], l: LineupVM) => words.every(w => l.searchText.includes(w));

/** Pass conditions 1-7 (P1-T8). */
export function passes(l: LineupVM, f: Filter, ctx: FilterContext): boolean {
  return (f.kinds.length === 0 || f.kinds.includes(l.kind))
    && sideOk(f.side, l.side)
    && tagsOk(f, l)
    && (f.statuses.length === 0 || f.statuses.includes(l.status))
    && (ctx.groupMembers === null || ctx.groupMembers.has(l.id))
    && textOk(ctx.words, l);
}

/** Passing lineups, in model (data) order. */
export function applyFilter(model: WorkspaceModel, filter: Filter): LineupVM[] {
  const ctx = makeContext(model, filter);
  return model.lineups.filter(l => passes(l, filter, ctx));
}

// ---- counts ---------------------------------------------------------------

export interface OptionCounts {
  /** Lineups on the map. */
  readonly total: number;
  /** Lineups passing the whole filter. */
  readonly result: number;
  /** Drop the kind condition; count those of this kind. */
  readonly kinds: Record<Kind, number>;
  /** Drop the side condition; `T`/`CT` count that side or 'both'; `all` counts everything left. */
  readonly sides: Record<FilterSide, number>;
  /** Non-technique tags: result count if this tag were additionally selected. */
  readonly tags: Record<string, number>;
  /** Technique tags: same rule as tags. */
  readonly techniques: Record<string, number>;
  /** Drop the status condition; count those with this status. */
  readonly statuses: Record<Status, number>;
  /** Drop the group condition; count those in this group (deep). */
  readonly groups: Record<string, number>;
}

function blankCounts(model: WorkspaceModel) {
  const kinds = Object.fromEntries(ALL_KINDS.map(k => [k, 0])) as Record<Kind, number>;
  const statuses = Object.fromEntries(ALL_STATUSES.map(s => [s, 0])) as Record<Status, number>;
  const tags: Record<string, number> = {}, techniques: Record<string, number> = {}, groups: Record<string, number> = {};
  for (const t of model.tags) (t.dimension === 'technique' ? techniques : tags)[t.id] = 0;
  for (const g of model.groups) groups[g.id] = 0;
  return { total: model.lineups.length, result: 0, kinds, sides: { all: 0, T: 0, CT: 0 } as Record<FilterSide, number>, tags, techniques, statuses, groups };
}

const countOf = (model: WorkspaceModel, f: Filter) => applyFilter(model, f).length;
const withAdded = (list: readonly string[], id: string) => list.includes(id) ? list : [...list, id];

/** Straightforward reference: recompute the filter for every option. */
export function countOptionsReference(model: WorkspaceModel, filter: Filter): OptionCounts {
  const c = blankCounts(model);
  c.result = countOf(model, filter);
  for (const k of ALL_KINDS) c.kinds[k] = countOf(model, { ...filter, kinds: [k] });
  for (const s of ['all', 'T', 'CT'] as const) c.sides[s] = countOf(model, { ...filter, side: s });
  for (const id of Object.keys(c.tags)) c.tags[id] = countOf(model, { ...filter, tagIds: withAdded(filter.tagIds, id) });
  for (const id of Object.keys(c.techniques)) c.techniques[id] = countOf(model, { ...filter, techniqueIds: withAdded(filter.techniqueIds, id) });
  for (const s of ALL_STATUSES) c.statuses[s] = countOf(model, { ...filter, statuses: [s] });
  for (const id of Object.keys(c.groups)) c.groups[id] = countOf(model, { ...filter, groupId: id });
  return c;
}

const lineupGroups = new WeakMap<WorkspaceModel, Map<string, string[]>>();
function groupsOfLineup(model: WorkspaceModel): Map<string, string[]> {
  let m = lineupGroups.get(model);
  if (m) return m;
  m = new Map();
  for (const g of model.groups) for (const id of g.lineupIdsDeep) {
    const list = m.get(id);
    if (list) { if (!list.includes(g.id)) list.push(g.id); } else m.set(id, [g.id]);
  }
  lineupGroups.set(model, m);
  return m;
}

const D_KIND = 1, D_SIDE = 2, D_STATUS = 4, D_GROUP = 8, D_OTHER = 16;

/** Single pass: per lineup, find the failing dimensions; it contributes only if at most one fails. */
export function countOptions(model: WorkspaceModel, filter: Filter): OptionCounts {
  const c = blankCounts(model);
  const ctx = makeContext(model, filter);
  const lg = groupsOfLineup(model);
  const kindSet = filter.kinds.length ? new Set(filter.kinds) : null;
  const statusSet = filter.statuses.length ? new Set(filter.statuses) : null;
  const need = filter.tagIds.length + filter.techniqueIds.length ? [...filter.tagIds, ...filter.techniqueIds] : null;
  const { kinds, sides, tags, techniques, statuses, groups } = c;
  let result = 0;
  for (const l of model.lineups) {
    let fail = 0;
    if (kindSet && !kindSet.has(l.kind)) fail |= D_KIND;
    if (filter.side !== 'all' && l.side !== filter.side && l.side !== 'both') fail |= D_SIDE;
    if (statusSet && !statusSet.has(l.status)) fail |= D_STATUS;
    if (ctx.groupMembers && !ctx.groupMembers.has(l.id)) fail |= D_GROUP;
    if (need && !need.every(t => l.tagIds.includes(t))) fail |= D_OTHER;
    else if (ctx.words.length && !textOk(ctx.words, l)) fail |= D_OTHER;
    if (fail & (fail - 1)) continue; // two or more dimensions fail
    if (fail === 0) {
      result++;
      for (const t of l.tagIds) {
        if (t in tags) tags[t]++;
        else if (t in techniques) techniques[t]++;
      }
    }
    if ((fail & ~D_KIND) === 0) kinds[l.kind]++;
    if ((fail & ~D_SIDE) === 0) {
      sides.all++;
      if (l.side !== 'CT') sides.T++;
      if (l.side !== 'T') sides.CT++;
    }
    if ((fail & ~D_STATUS) === 0) statuses[l.status]++;
    if ((fail & ~D_GROUP) === 0) for (const g of lg.get(l.id) ?? []) groups[g]++;
  }
  c.result = result;
  return c;
}

// ---- type buttons (P1-T7) --------------------------------------------------

const sameSet = (a: readonly Kind[], b: readonly Kind[]) => a.length === b.length && a.every(k => b.includes(k));

/** Shown "lit" state: an empty set lights every button. */
export function isTypeShownActive(filter: Filter, kind: Kind): boolean {
  return filter.kinds.length === 0 || filter.kinds.includes(kind);
}

/**
 * Click transitions. Plain click: all-shown -> only this; otherwise toggle; none left -> all.
 * Shift: plain toggle of the shown state. A selection equal to every available button collapses to [].
 */
export function typeClick(filter: Filter, kind: Kind, opts: { shift?: boolean; availableKinds: readonly Kind[] }): Filter {
  const avail = opts.availableKinds;
  let next: Kind[];
  if (filter.kinds.length === 0) next = opts.shift ? avail.filter(k => k !== kind) : [kind];
  else next = filter.kinds.includes(kind) ? filter.kinds.filter(k => k !== kind) : [...filter.kinds, kind];
  if (next.length === 0 || sameSet(next, avail)) next = [];
  else next = ALL_KINDS.filter(k => next.includes(k));
  return { ...filter, kinds: next };
}

// ---- prefill (P1-T7 table) ---------------------------------------------------

export type PrefillItem =
  | { readonly type: 'kind'; readonly value: Kind }
  | { readonly type: 'side'; readonly value: 'T' | 'CT' }
  | { readonly type: 'tag'; readonly value: string }
  | { readonly type: 'technique'; readonly value: string }
  | { readonly type: 'status'; readonly value: Status }
  | { readonly type: 'group'; readonly value: string };

export interface Prefill {
  readonly kinds: readonly Kind[];
  readonly side: Side;
  readonly tagIds: readonly string[];
  readonly techniqueIds: readonly string[];
  readonly status: Status;
  readonly groupIds: readonly string[];
  /** Items that came from the filter (the removable "来自当前筛选" chips), in table order. */
  readonly items: readonly PrefillItem[];
}

export function filterToPrefill(filter: Filter, model: WorkspaceModel): Prefill {
  const items: PrefillItem[] = [];
  const kinds = filter.kinds.length ? ALL_KINDS.filter(k => filter.kinds.includes(k)) : ['smoke' as Kind];
  if (filter.kinds.length) for (const k of kinds) items.push({ type: 'kind', value: k });
  const side: Side = filter.side === 'all' ? 'both' : filter.side;
  if (filter.side !== 'all') items.push({ type: 'side', value: filter.side });
  const tagIds = filter.tagIds.filter(id => model.tagById.has(id));
  for (const t of tagIds) items.push({ type: 'tag', value: t });
  const techniqueIds = filter.techniqueIds.filter(id => model.tagById.has(id));
  for (const t of techniqueIds) items.push({ type: 'technique', value: t });
  const status: Status = filter.statuses.length === 1 ? filter.statuses[0] : 'new';
  if (filter.statuses.length === 1) items.push({ type: 'status', value: status });
  const groupIds = filter.groupId !== null && model.groupById.has(filter.groupId) ? [filter.groupId] : [];
  for (const g of groupIds) items.push({ type: 'group', value: g });
  return { kinds, side, tagIds, techniqueIds, status, groupIds, items };
}

/** Union (order-preserving, deduped) of prefilled techniques and the stand point's suggestions. */
export function mergeSuggestedTechniques(prefilled: readonly string[], suggested: readonly string[]): string[] {
  return [...new Set([...prefilled, ...suggested])];
}

// ---- saved views -------------------------------------------------------------

/** Search term is not saved (P1-T7). techniqueIds merge into tagIds. */
export function toSavedFilter(filter: Filter, mapId: string): SavedFilter {
  return {
    mapId, kinds: [...filter.kinds], sides: filter.side === 'all' ? [] : [filter.side],
    tagIds: [...new Set([...filter.tagIds, ...filter.techniqueIds])], groupId: filter.groupId,
    statuses: [...filter.statuses], q: null,
  };
}

/** Converts a kernel filter shape; ids that no longer exist are reported in `missing`, not applied. */
export function fromSavedFilter(saved: SavedFilter, model: WorkspaceModel): { filter: Filter; missing: string[] } {
  const missing: string[] = [];
  const tagIds: string[] = [], techniqueIds: string[] = [];
  for (const id of new Set(saved.tagIds ?? [])) {
    const t = model.tagById.get(id);
    if (!t) missing.push(id);
    else (t.dimension === 'technique' ? techniqueIds : tagIds).push(id);
  }
  let groupId = saved.groupId ?? null;
  if (groupId !== null && !model.groupById.has(groupId)) { missing.push(groupId); groupId = null; }
  const sides = saved.sides ?? [];
  const hasT = sides.includes('T'), hasCT = sides.includes('CT');
  const side: FilterSide = sides.includes('both') || hasT === hasCT ? 'all' : hasT ? 'T' : 'CT';
  const kinds = ALL_KINDS.filter(k => (saved.kinds ?? []).includes(k));
  const statuses = ALL_STATUSES.filter(s => (saved.statuses ?? []).includes(s));
  return { filter: { kinds, side, tagIds, techniqueIds, statuses, groupId, q: saved.q ?? '' }, missing };
}
