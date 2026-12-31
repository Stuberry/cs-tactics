// 03 P4-T2: what an open group card puts on the map. Derived from the group view's occurrences (F-12) and the
// model — not from the kernel scenes, so it also holds for lineups the current filter hides. Pure.
import type { GroupView } from '../../../src-tauri/bindings/GroupView';
import type { WorkspaceModel } from '../../model/types';
import { isPrefix, type Path } from './selection';

export interface GroupPresentation {
  /** Lineups of the plan (current choices): main traces. */
  readonly mainLineupIds: readonly string[];
  /** Candidates the plan does not use: dim throw position, secondary trace. */
  readonly secondaryLineupIds: readonly string[];
  /** Effect point -> order badge ("2", or "1+" when several members land there). Combos only. */
  readonly orderBadges: ReadonlyMap<string, string>;
  /** Points of candidates of a nested variant nobody chose yet: "?" badge. */
  readonly questionPointIds: ReadonlySet<string>;
  /** Points whose marker stays at full opacity. */
  readonly litPointIds: ReadonlySet<string>;
  /** Every placed point of every candidate (the one yield on open keeps all of them visible). */
  readonly fitPointIds: readonly string[];
}

export const NO_PRESENTATION: GroupPresentation = {
  mainLineupIds: [], secondaryLineupIds: [], orderBadges: new Map(), questionPointIds: new Set(), litPointIds: new Set(), fitPointIds: [],
};

export function presentGroup(view: Pick<GroupView, 'knowledge' | 'plan' | 'incomplete'>, model: WorkspaceModel, rootId: string): GroupPresentation {
  const root = model.groupById.get(rootId);
  if (!root) return NO_PRESENTATION;
  const placed = (id: string | undefined) => { const c = id ? model.pointById.get(id)?.coordinate : null; return !!c && Number.isFinite(c.x) && Number.isFinite(c.y); };
  const lineup = (id: string) => model.lineupById.get(id);
  const recipes = (list: GroupView['plan']) => list.flatMap(o => (o.target.type === 'recipe' && lineup(o.target.id) ? [{ id: o.target.id, path: o.path as Path }] : []));
  const plan = recipes(view.plan), knowledge = recipes(view.knowledge);

  const main = [...new Set(plan.map(o => o.id))];
  const mainSet = new Set(main);
  const secondary = [...new Set(knowledge.map(o => o.id))].filter(id => !mainSet.has(id));

  // Order = position of the top-level member the lineup comes from (what the card's row number shows).
  const numbers = new Map<string, Set<number>>();
  if (root.kind === 'combo') {
    const position = new Map(root.members.map((m, i) => [m.index, i + 1]));
    for (const o of plan) {
      const n = position.get(o.path[0] ?? -1), land = lineup(o.id)?.land?.id;
      if (n === undefined || !land || !placed(land)) continue;
      let s = numbers.get(land);
      if (!s) numbers.set(land, s = new Set());
      s.add(n);
    }
  }
  const orderBadges = new Map<string, string>();
  for (const [point, s] of numbers) orderBadges.set(point, `${Math.min(...s)}${s.size > 1 ? '+' : ''}`);

  const open = view.incomplete.filter(i => i.reason === 'choiceRequired').map(i => i.path as Path);
  const question = new Set<string>(), lit = new Set<string>(), fit = new Set<string>();
  const ends = (id: string) => { const l = lineup(id); return [l?.stand?.id, l?.land?.id].filter((p): p is string => placed(p)); };
  for (const o of knowledge) {
    for (const p of ends(o.id)) fit.add(p);
    if (!mainSet.has(o.id) && open.some(p => isPrefix(p, o.path))) for (const p of ends(o.id)) question.add(p);
  }
  for (const id of main) for (const p of ends(id)) lit.add(p);
  // A-4-3: every candidate's own effect point stays shown, wherever it lands.
  for (const id of secondary) { const land = lineup(id)?.land?.id; if (placed(land)) lit.add(land!); }
  return { mainLineupIds: main, secondaryLineupIds: secondary, orderBadges, questionPointIds: question, litPointIds: lit, fitPointIds: [...fit] };
}
