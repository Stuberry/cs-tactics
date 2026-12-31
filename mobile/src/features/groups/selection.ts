// 03 P4-T1 "选择": which member each variant occurrence uses. UI state only, keyed by occurrence PATH (F-12:
// a path is the chain of ORIGINAL member positions from the root), never by group id. Pure.
import type { GroupSelection } from '../../../src-tauri/bindings/GroupSelection';
import type { GroupVM, MemberVM, WorkspaceModel } from '../../model/types';

export type Path = readonly number[];
export interface Choice {
  readonly path: Path;
  readonly memberIndex: number;
  /** The variant the choice was made in and the member it picked, to re-check after the data changes. */
  readonly groupId: string;
  readonly target: string;
}
export type Selections = ReadonlyMap<string, Choice>;

export const NO_SELECTIONS: Selections = new Map();
export const pathKey = (p: Path) => p.join('.');
export const targetKey = (m: MemberVM) => `${m.target.type}:${m.target.id}`;
export const isPrefix = (a: Path, b: Path) => a.length <= b.length && a.every((v, i) => b[i] === v);
export const memberAt = (g: GroupVM, index: number) => g.members.find(m => m.index === index) ?? null;

/** The group an occurrence path points at (the root for []), or null when the path leaves the tree. */
export function groupAt(model: WorkspaceModel, rootId: string, path: Path): GroupVM | null {
  let g = model.groupById.get(rootId) ?? null;
  for (const i of path) {
    const m = g ? memberAt(g, i) : null;
    if (!m || m.target.type !== 'group') return null;
    g = model.groupById.get(m.target.id) ?? null;
  }
  return g;
}

/** True when the kernel's plan walk reaches `path`: every variant on the way has chosen the next step. */
export function reachable(model: WorkspaceModel, rootId: string, path: Path, sel: Selections): boolean {
  for (let n = 0; n < path.length; n++) {
    const g = groupAt(model, rootId, path.slice(0, n));
    if (!g) return false;
    if (g.kind === 'variant' && sel.get(pathKey(path.slice(0, n)))?.memberIndex !== path[n]) return false;
  }
  return groupAt(model, rootId, path) !== null;
}

const choiceOf = (g: GroupVM, path: Path, m: MemberVM): Choice => ({ path: [...path], memberIndex: m.index, groupId: g.id, target: targetKey(m) });

/** A top-level variant starts on its first shown member; variants nested in a combo start unselected. */
export function defaults(model: WorkspaceModel, rootId: string): Selections {
  const g = model.groupById.get(rootId);
  const first = g?.kind === 'variant' ? g.members[0] : undefined;
  return g && first ? new Map([['', choiceOf(g, [], first)]]) : NO_SELECTIONS;
}

/**
 * Pick member `memberIndex` of the variant at `path`. Variants above it are set to the step that leads here
 * (so the choice is always reachable); every choice below a changed variant is cleared.
 */
export function choose(sel: Selections, model: WorkspaceModel, rootId: string, path: Path, memberIndex: number): Selections {
  const g = groupAt(model, rootId, path);
  if (!g || g.kind !== 'variant' || !memberAt(g, memberIndex)) return sel;
  let next: Map<string, Choice> | null = null;
  const put = (at: Path, vg: GroupVM, index: number) => {
    const m = memberAt(vg, index), key = pathKey(at);
    if (!m || (next ?? sel).get(key)?.memberIndex === index) return;
    next ??= new Map(sel);
    for (const [k, c] of next) if (c.path.length > at.length && isPrefix(at, c.path)) next.delete(k);
    next.set(key, choiceOf(vg, at, m));
  };
  for (let n = 0; n < path.length; n++) {
    const up = groupAt(model, rootId, path.slice(0, n));
    if (up?.kind === 'variant') put(path.slice(0, n), up, path[n]!);
  }
  put(path, g, memberIndex);
  return next ?? sel;
}

/**
 * After the group changed: keep a choice only when its path still reaches the same variant and the same member;
 * a top-level variant left without a choice falls back to its default.
 */
export function revalidate(sel: Selections, model: WorkspaceModel, rootId: string): Selections {
  const kept = new Map<string, Choice>();
  for (const c of [...sel.values()].sort((a, b) => a.path.length - b.path.length)) {
    const g = groupAt(model, rootId, c.path), m = g ? memberAt(g, c.memberIndex) : null;
    if (g && m && g.kind === 'variant' && g.id === c.groupId && targetKey(m) === c.target && reachable(model, rootId, c.path, kept)) kept.set(pathKey(c.path), c);
  }
  if (!kept.has('')) for (const [k, c] of defaults(model, rootId)) kept.set(k, c);
  const same = kept.size === sel.size && [...kept.keys()].every(k => sel.get(k) === kept.get(k));
  return same ? sel : kept;
}

export function toSelections(sel: Selections): GroupSelection[] {
  return [...sel.values()].sort((a, b) => a.path.length - b.path.length || (pathKey(a.path) < pathKey(b.path) ? -1 : 1))
    .map(c => ({ path: [...c.path], memberIndex: c.memberIndex }));
}

/** "请求以最后一次为准": a response is used only while its ticket is still the newest one handed out. */
export interface Latest { begin(): number; isLatest(ticket: number): boolean }
export function createLatest(): Latest {
  let n = 0;
  return { begin: () => ++n, isLatest: t => t === n };
}
