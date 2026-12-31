// P1-T1 / P1-T7 / P1-T10 / P1-T11 / P2-T7: pure helpers behind the workspace screen. No React (G-20).
import type { Status } from '../../../src-tauri/bindings/Status';
import type { GameMap } from '../../../src-tauri/bindings/GameMap';
import type { GroupVM, LineupVM, WorkspaceModel } from '../../model/types';
import { zh } from '../../text/zh';
import { hasConditions, type Filter, type Prefill } from '../filter/logic';
import { groupByArea, sortLineups, type ListSort } from '../list/logic';
import { sheetHeight, type SheetSnap } from '../../ui/sheetLogic';

// ---- layout (P1-T1, P5-T3) ----------------------------------------------------

export type Layout = 'wide' | 'compact' | 'narrow';
export const NARROW_BELOW = 1100;
export const COMPACT_BELOW = 1280;
export const SEARCH_ICON_BELOW = 1400;
export const SHEET_SINGLE_COLUMN_BELOW = 760;
export const SHEET_HALF_MIN_HEIGHT = 900;

export function layoutFor(width: number): Layout {
  return width < NARROW_BELOW ? 'narrow' : width < COMPACT_BELOW ? 'compact' : 'wide';
}
export const searchAsIcon = (width: number) => width < SEARCH_ICON_BELOW;
export const sheetColumns = (width: number): 1 | 2 => (width < SHEET_SINGLE_COLUMN_BELOW ? 1 : 2);
/** P5-T3 rule 7: pixels of the map area [top, bottom] covered by a viewport-bottom sheet at `snap`. */
export function sheetCover(mapTop: number, mapBottom: number, viewportHeight: number, snap: SheetSnap, halfRatio?: number): number {
  const sheetTop = viewportHeight - sheetHeight(snap, viewportHeight, halfRatio);
  return Math.max(0, Math.min(mapBottom - mapTop, mapBottom - sheetTop));
}
export const defaultSheetSnap = (height: number): 'collapsed' | 'half' => (height >= SHEET_HALF_MIN_HEIGHT ? 'half' : 'collapsed');

// ---- initial map ---------------------------------------------------------------

/** Library prefs' active map, else the first map with a background, else the first map. */
export function pickInitialMap(maps: readonly GameMap[], activeMapId: string | null | undefined): string | null {
  if (activeMapId && maps.some(m => m.id === activeMapId)) return activeMapId;
  return (maps.find(m => m.background) ?? maps[0])?.id ?? null;
}

/** Tags and groups are per map; kinds, side and statuses carry over a map switch. */
export const filterForNewMap = (f: Filter): Filter => ({ ...f, tagIds: [], techniqueIds: [], groupId: null, q: '' });

// ---- prefill subtitle (P1-T7 g) ------------------------------------------------

export const PREFILL_SHOWN = 3;

export function prefillLabels(prefill: Prefill, model: WorkspaceModel): string[] {
  const name = (id: string) => model.tagById.get(id)?.name ?? null;
  const out: string[] = [];
  for (const it of prefill.items) {
    let label: string | null;
    switch (it.type) {
      case 'kind': label = zh.kinds[it.value].short; break;
      case 'side': label = it.value; break;
      case 'tag': case 'technique': label = name(it.value); break;
      case 'status': label = zh.filter.status[it.value]; break;
      case 'group': label = model.groupById.get(it.value)?.name ?? null; break;
    }
    if (label) out.push(label);
  }
  return out;
}

/** "预填 烟 · T · A点" / "... 等 n 项"; null when nothing comes from the filter. */
export function prefillSubtitle(labels: readonly string[], max = PREFILL_SHOWN): string | null {
  if (labels.length === 0) return null;
  return zh.filter.prefill(labels.slice(0, max), Math.max(0, labels.length - max));
}

// ---- tray chips (P1-T7 d) --------------------------------------------------------

export interface ConditionChip { readonly key: string; readonly label: string; readonly without: Filter }

/** Conditions other than kind / side / search, in panel order; each knows the filter without it. */
export function conditionChips(f: Filter, model: WorkspaceModel): ConditionChip[] {
  const out: ConditionChip[] = [];
  const tagName = (id: string) => model.tagById.get(id)?.name ?? id;
  for (const id of f.tagIds) out.push({ key: `tag:${id}`, label: tagName(id), without: { ...f, tagIds: f.tagIds.filter(x => x !== id) } });
  for (const id of f.techniqueIds) out.push({ key: `tech:${id}`, label: tagName(id), without: { ...f, techniqueIds: f.techniqueIds.filter(x => x !== id) } });
  for (const s of f.statuses) out.push({ key: `status:${s}`, label: zh.filter.status[s], without: { ...f, statuses: f.statuses.filter(x => x !== s) } });
  if (f.groupId) out.push({ key: `group:${f.groupId}`, label: model.groupById.get(f.groupId)?.name ?? f.groupId, without: { ...f, groupId: null } });
  return out;
}

/** Clear every condition (search term kept — it has its own clear button). */
export const clearConditions = (f: Filter): Filter => ({ ...f, kinds: [], side: 'all', tagIds: [], techniqueIds: [], statuses: [], groupId: null });

export const sameFilter = (a: Filter, b: Filter) => {
  const set = (x: readonly string[]) => [...x].sort().join('\u0000');
  return set(a.kinds) === set(b.kinds) && a.side === b.side && set(a.tagIds) === set(b.tagIds) && set(a.techniqueIds) === set(b.techniqueIds)
    && set(a.statuses) === set(b.statuses) && a.groupId === b.groupId;
};

// ---- list rows (P1-T10) ------------------------------------------------------------

export type ListRow =
  | { readonly type: 'header'; readonly key: string; readonly label: string }
  | { readonly type: 'lineup'; readonly key: string; readonly lineup: LineupVM };

export function listRows(lineups: readonly LineupVM[], sort: ListSort, model: WorkspaceModel): ListRow[] {
  if (sort !== 'area') return sortLineups(lineups, sort, model.tagById).map(l => ({ type: 'lineup', key: l.id, lineup: l }));
  const rows: ListRow[] = [];
  for (const g of groupByArea(lineups, model.tagById)) {
    rows.push({ type: 'header', key: `area:${g.areaId}`, label: zh.list.areaHeader(g.tag?.name ?? zh.list.unzoned, g.lineups.length) });
    for (const l of g.lineups) rows.push({ type: 'lineup', key: l.id, lineup: l });
  }
  return rows;
}

/** "A点 · 跳投"; the first of each, suffixed "等" when there are more. */
export function lineupMeta(l: LineupVM): string {
  const first = (xs: readonly string[]) => (xs.length === 0 ? null : xs.length > 1 ? `${xs[0]}${zh.list.etc}` : xs[0]!);
  return [first(l.areaNames), first(l.techniqueNames)].filter((x): x is string => x !== null).join(' · ');
}

export interface GroupRow { readonly group: GroupVM; readonly pass: number; readonly total: number; readonly kinds: readonly LineupVM['kind'][] }

/** Combos first, then variants, each by name; with conditions only groups with a passing member. */
export function groupRows(model: WorkspaceModel, passing: readonly LineupVM[], filter: Filter): GroupRow[] {
  const ok = new Set(passing.map(l => l.id));
  const filtered = hasConditions(filter) || filter.q.trim() !== '';
  const rank = (g: GroupVM) => (g.kind === 'combo' ? 0 : 1);
  return model.groups
    .map(group => {
      const pass = group.lineupIdsDeep.filter(id => ok.has(id)).length;
      const kinds = [...new Set(group.lineupIdsDeep.map(id => model.lineupById.get(id)?.kind).filter((k): k is LineupVM['kind'] => !!k))].slice(0, 4);
      return { group, pass, total: group.lineupIdsDeep.length, kinds };
    })
    .filter(r => !filtered || r.pass > 0)
    .sort((a, b) => rank(a.group) - rank(b.group) || a.group.name.localeCompare(b.group.name, 'zh'));
}

export type EmptyKind = 'map' | 'search' | 'filter';
/** Which empty state applies when no lineup passes (P1-T10 table). */
export function emptyKind(model: WorkspaceModel, filter: Filter): EmptyKind {
  if (model.lineups.length === 0) return 'map';
  return filter.q.trim() !== '' ? 'search' : 'filter';
}

// ---- learning status (P2-T7) --------------------------------------------------------

const CYCLE: Record<Status, Status> = { new: 'learning', learning: 'mastered', mastered: 'new' };
export const nextStatus = (s: Status): Status => CYCLE[s];

export type StatusOverrides = ReadonlyMap<string, Status>;
/** Optimistic value shown until the refresh lands (or the write fails). */
export const overrideSet = (o: StatusOverrides, id: string, s: Status): StatusOverrides => new Map(o).set(id, s);
export const overrideClear = (o: StatusOverrides, id: string): StatusOverrides => { if (!o.has(id)) return o; const n = new Map(o); n.delete(id); return n; };

/** Model with optimistic statuses applied; the same object when nothing is overridden. */
export function applyStatusOverrides(model: WorkspaceModel, o: StatusOverrides): WorkspaceModel {
  let changed = false;
  const lineups = model.lineups.map(l => {
    const s = o.get(l.id);
    if (s === undefined || s === l.status) return l;
    changed = true;
    return { ...l, status: s };
  });
  if (!changed) return model;
  return { ...model, lineups, lineupById: new Map(lineups.map(l => [l.id, l])) };
}

export interface StatusWriteDeps {
  /** Runs the kernel edit under the write lock; resolves with the new revision. */
  edit(lineupId: string, status: Status, expectedRevision: number): Promise<number>;
  /** Re-reads the library; resolves with the revision now known. */
  reread(): Promise<number>;
}
export type StatusWriteOutcome = { ok: true; revision: number } | { ok: false; error: unknown };

const isConflict = (e: unknown) => typeof e === 'object' && e !== null && (e as { code?: unknown }).code === 'CONFLICT';

/** One write; on CONFLICT re-read once and retry once (status has no merge problem). */
export async function writeStatus(deps: StatusWriteDeps, lineupId: string, status: Status, revision: number): Promise<StatusWriteOutcome> {
  try {
    return { ok: true, revision: await deps.edit(lineupId, status, revision) };
  } catch (e) {
    if (!isConflict(e)) return { ok: false, error: e };
    try {
      const fresh = await deps.reread();
      return { ok: true, revision: await deps.edit(lineupId, status, fresh) };
    } catch (e2) {
      return { ok: false, error: e2 };
    }
  }
}
