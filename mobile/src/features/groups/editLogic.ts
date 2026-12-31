// 03 P4-T3 / P4-T4: group editor decisions. Pure (G-20): candidates, cycle prevention, occurrence rows, members,
// marquee selection order. Builds kernel inputs, never calls them.
import type { GroupKind } from '../../../src-tauri/bindings/GroupKind';
import type { GroupMember } from '../../../src-tauri/bindings/GroupMember';
import type { GroupPatch } from '../../../src-tauri/bindings/GroupPatch';
import type { Side } from '../../../src-tauri/bindings/Side';
import type { GroupVM, LineupVM, WorkspaceModel } from '../../model/types';

export const NAME_MAX = 80;
export const BRIEF_MAX = 1000;
export const MARQUEE_MIN = 8;

/** One occurrence in the member list (rule 3b): the same target twice is two rows. `key` is a client-only id. */
export interface MemberRow { readonly key: string; readonly target: GroupMember['target']; readonly note: string | null; readonly label: string | null }
export interface GroupForm { readonly name: string; readonly kind: GroupKind; readonly side: Side; readonly brief: string; readonly rows: readonly MemberRow[] }

export const rowsOf = (g: GroupVM, key: (i: number) => string): MemberRow[] =>
  g.members.map((m, i) => ({ key: key(i), target: m.target.type === 'lineup' ? { type: 'recipe', id: m.target.id } : { type: 'group', id: m.target.id }, note: m.note, label: m.label }));
export const formOf = (g: GroupVM, key: (i: number) => string): GroupForm => ({ name: g.name, kind: g.kind, side: g.side, brief: g.brief ?? '', rows: rowsOf(g, key) });
export const emptyForm = (kind: GroupKind, side: Side, rows: readonly MemberRow[] = []): GroupForm => ({ name: '', kind, side, brief: '', rows });

/** Rule 3/4: order = list position from 0; label kept as is (null for new rows); no de-duplication. */
export const membersOf = (rows: readonly MemberRow[]): GroupMember[] =>
  rows.map((r, order) => ({ target: { ...r.target }, order, label: r.label, note: r.note && r.note.trim() ? r.note.trim() : null }));

/** Every group that contains `groupId` directly or through sub-groups. */
export function ancestorsOf(model: WorkspaceModel, groupId: string): Set<string> {
  const parents = new Map<string, string[]>();
  for (const g of model.groups) for (const m of g.members) if (m.target.type === 'group') {
    const l = parents.get(m.target.id); if (l) l.push(g.id); else parents.set(m.target.id, [g.id]);
  }
  const out = new Set<string>(), stack = [groupId];
  while (stack.length) for (const p of parents.get(stack.pop()!) ?? []) if (!out.has(p)) { out.add(p); stack.push(p); }
  return out;
}
/**
 * Rule 1: groups that may be added to `editingId` (null = a new group: nothing can contain it yet). Excluded: itself,
 * its ancestors, and any group from which the current one is reachable (the same set, walked over the model's members).
 */
export function canAddGroup(model: WorkspaceModel, editingId: string | null, candidateId: string): boolean {
  if (editingId === null) return true;
  if (candidateId === editingId) return false;
  return !ancestorsOf(model, editingId).has(candidateId);
}

/** Direct parents of `groupId` (for "它会从 n 个上级合组中移除"). */
export const parentsOf = (model: WorkspaceModel, groupId: string) => model.groups.filter(g => g.members.some(m => m.target.type === 'group' && m.target.id === groupId));

export const occurrences = (rows: readonly MemberRow[], t: MemberRow['target']) => rows.filter(r => r.target.type === t.type && r.target.id === t.id).length;

export interface Candidates { readonly lineups: readonly LineupVM[]; readonly groups: readonly GroupVM[] }
/** Rule 2: same map only (the model is one map). Matches title / name, or everything for an empty query. */
export function searchCandidates(model: WorkspaceModel, q: string, editingId: string | null, limit = 8): Candidates {
  const s = q.trim().toLowerCase();
  const hit = (txt: string) => !s || txt.toLowerCase().includes(s);
  return {
    lineups: model.lineups.filter(l => hit(l.title)).slice(0, limit),
    groups: model.groups.filter(g => canAddGroup(model, editingId, g.id) && hit(g.name)).slice(0, limit),
  };
}

/** Rule 6: only changed fields. */
export function groupPatch(form: GroupForm, original: GroupVM): GroupPatch {
  const p: GroupPatch = {};
  const name = form.name.trim(), brief = form.brief.trim();
  if (name !== original.name) p.name = { op: 'set', value: name };
  if (form.kind !== original.kind) p.kind = { op: 'set', value: form.kind };
  if (form.side !== original.side) p.side = { op: 'set', value: form.side };
  if ((brief || null) !== (original.brief ?? null)) p.brief = brief ? { op: 'set', value: brief } : { op: 'clear' };
  const before = original.members.map(m => ({ target: m.target.type === 'lineup' ? { type: 'recipe', id: m.target.id } : { ...m.target }, order: m.order, label: m.label, note: m.note }));
  const now = membersOf(form.rows);
  if (JSON.stringify(now) !== JSON.stringify(before)) p.members = { op: 'set', value: now };
  return p;
}
export type GroupField = 'name' | 'kind' | 'side' | 'brief' | 'members';
export function changedGroupFields(form: GroupForm, original: GroupVM | null): GroupField[] {
  if (!original) {
    const out: GroupField[] = [];
    if (form.name.trim()) out.push('name');
    if (form.brief.trim()) out.push('brief');
    if (form.rows.length) out.push('members');
    return out;
  }
  return Object.keys(groupPatch(form, original)) as GroupField[];
}

export function moveRow<T>(list: readonly T[], from: number, to: number): T[] {
  const out = [...list];
  if (from < 0 || from >= out.length || to < 0 || to >= out.length || from === to) return out;
  const [x] = out.splice(from, 1);
  out.splice(to, 0, x!);
  return out;
}

// ---- P4-T4 entry 2: Alt marquee ----

export interface Rect { readonly x0: number; readonly y0: number; readonly x1: number; readonly y1: number }
export const normRect = (r: Rect): Rect => ({ x0: Math.min(r.x0, r.x1), y0: Math.min(r.y0, r.y1), x1: Math.max(r.x0, r.x1), y1: Math.max(r.y0, r.y1) });
/** Either side under 8px = a stray click, cancelled. */
export const tooSmall = (r: Rect) => { const n = normRect(r); return n.x1 - n.x0 < MARQUEE_MIN || n.y1 - n.y0 < MARQUEE_MIN; };
const inside = (r: Rect, p: { x: number; y: number } | null) => !!p && p.x >= r.x0 && p.x <= r.x1 && p.y >= r.y0 && p.y <= r.y1;

/**
 * Lineups (already filtered) with at least one end inside `rect`, de-duplicated, ordered by effect point left to right,
 * then top to bottom. `at` maps a point id to its on-screen position (same space as `rect`).
 */
export function marqueeLineups(lineups: readonly LineupVM[], rect: Rect, at: (pointId: string) => { x: number; y: number } | null): LineupVM[] {
  const r = normRect(rect);
  const seen = new Set<string>();
  const out: { l: LineupVM; x: number; y: number }[] = [];
  for (const l of lineups) {
    if (seen.has(l.id)) continue;
    const s = l.stand ? at(l.stand.id) : null, e = l.land ? at(l.land.id) : null;
    if (!inside(r, s) && !inside(r, e)) continue;
    seen.add(l.id);
    const k = e ?? s!;
    out.push({ l, x: k.x, y: k.y });
  }
  return out.sort((a, b) => a.x - b.x || a.y - b.y || (a.l.id < b.l.id ? -1 : 1)).map(o => o.l);
}
