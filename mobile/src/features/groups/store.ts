// 03 P4-T1: per-card group state (choices, the latest group view, expanded rows). One entry per group card in the
// stack; dropped when the card leaves it ("关闭卡片即丢弃"). Every decision comes from ./selection.
import { createStore } from 'zustand/vanilla';
import { useStore } from 'zustand';
import { useMemo } from 'react';
import { NO_PRESENTATION, presentGroup, type GroupPresentation } from './presentation';
import type { Kernel } from '../../kernel/client';
import { toKernelError } from '../../kernel/errors';
import type { WorkspaceStore } from '../../query/workspace';
import type { GroupView } from '../../../src-tauri/bindings/GroupView';
import type { WorkspaceModel } from '../../model/types';
import { choose, createLatest, defaults, pathKey, revalidate, toSelections, type Latest, type Path, type Selections } from './selection';

export type GroupEntryStatus = 'loading' | 'ready' | 'tooLarge' | 'error';
export interface GroupEntry {
  readonly selections: Selections;
  /** Last accepted view; kept while a newer request is in flight so the card and map do not flicker. */
  readonly view: GroupView | null;
  readonly status: GroupEntryStatus;
  /** Expanded sub-group rows by path key; null until the first view decides the initial set. */
  readonly expanded: ReadonlySet<string> | null;
  /** Model revision the selections were last checked against. */
  readonly revision: number | null;
}
export interface GroupsState {
  readonly entries: Readonly<Record<string, GroupEntry>>;
  /** P4-T2: lineups of the hovered card row (their traces draw thick). */
  readonly hoverLineupIds: readonly string[];
}

export const groupsStore = createStore<GroupsState>(() => ({ entries: {}, hoverLineupIds: [] }));
export const useGroups = <T,>(sel: (s: GroupsState) => T) => useStore(groupsStore, sel);

let deps: { kernel: Kernel; ws: WorkspaceStore } | null = null;
const tickets = new Map<string, Latest>();
export function configureGroups(d: { kernel: Kernel; ws: WorkspaceStore }) { deps = d; }

const put = (id: string, patch: Partial<GroupEntry>) => groupsStore.setState(s => {
  const e = s.entries[id];
  return e ? { entries: { ...s.entries, [id]: { ...e, ...patch } } } : s;
});

async function fetchView(groupId: string) {
  const d = deps, entry = groupsStore.getState().entries[groupId];
  if (!d || !entry) return;
  let latest = tickets.get(groupId);
  if (!latest) tickets.set(groupId, latest = createLatest());
  const ticket = latest.begin();
  try {
    const view = await d.kernel.groupView({ expectedRevision: d.ws.getState().revision, groupId, selections: toSelections(entry.selections) });
    if (!latest.isLatest(ticket)) return;
    const cur = groupsStore.getState().entries[groupId];
    if (!cur) return;
    // First view: open the nested variants that still need a choice, so the candidates are in sight.
    const expanded = cur.expanded ?? new Set(view.incomplete.filter(i => i.reason === 'choiceRequired' && i.path.length > 0).map(i => pathKey(i.path)));
    put(groupId, { view, status: 'ready', expanded });
  } catch (e) {
    if (!latest.isLatest(ticket)) return;
    const err = toKernelError(e);
    // A stale revision is followed by a model refresh, which asks again (syncGroups).
    if (err.code === 'CONFLICT') return;
    put(groupId, err.code === 'GROUP_VIEW_TOO_LARGE' ? { status: 'tooLarge', view: null } : { status: 'error' });
  }
}

/** Keep one entry per group card in the stack; re-check choices and re-read the view when the data changed. */
export function syncGroups(model: WorkspaceModel, stackGroupIds: readonly string[]) {
  const s = groupsStore.getState();
  const entries: Record<string, GroupEntry> = {};
  const fetch: string[] = [];
  let changed = Object.keys(s.entries).some(id => !stackGroupIds.includes(id));
  for (const id of stackGroupIds) {
    if (!model.groupById.has(id)) { changed ||= id in s.entries; continue; }
    const e = s.entries[id];
    if (!e) { entries[id] = { selections: defaults(model, id), view: null, status: 'loading', expanded: null, revision: model.revision }; fetch.push(id); changed = true; }
    else if (e.revision !== model.revision) { entries[id] = { ...e, selections: revalidate(e.selections, model, id), revision: model.revision }; fetch.push(id); changed = true; }
    else entries[id] = e;
  }
  for (const id of tickets.keys()) if (!(id in entries)) tickets.delete(id);
  if (changed) groupsStore.setState({ entries, ...(stackGroupIds.length ? {} : { hoverLineupIds: [] }) });
  for (const id of fetch) void fetchView(id);
}

export function chooseMember(model: WorkspaceModel, groupId: string, path: Path, memberIndex: number) {
  const e = groupsStore.getState().entries[groupId];
  if (!e) return;
  const next = choose(e.selections, model, groupId, path, memberIndex);
  if (next === e.selections) return;
  put(groupId, { selections: next });
  void fetchView(groupId);
}

export function toggleExpanded(groupId: string, key: string) {
  const e = groupsStore.getState().entries[groupId];
  if (!e) return;
  const next = new Set(e.expanded ?? []);
  if (!next.delete(key)) next.add(key);
  put(groupId, { expanded: next });
}

export function setRowHover(lineupIds: readonly string[]) {
  const cur = groupsStore.getState().hoverLineupIds;
  if (cur.length === lineupIds.length && cur.every((id, i) => id === lineupIds[i])) return;
  groupsStore.setState({ hoverLineupIds: lineupIds });
}

/** P4-T2: what the open group card (if any) puts on the map. */
export function useGroupPresentation(model: WorkspaceModel | null, groupId: string | null): GroupPresentation | null {
  const view = useGroups(s => (groupId ? s.entries[groupId]?.view ?? null : null));
  return useMemo(() => (model && groupId && view ? presentGroup(view, model, groupId) : groupId ? NO_PRESENTATION : null), [model, groupId, view]);
}
