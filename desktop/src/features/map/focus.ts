// P1-T6: focus object -> lit markers and main/secondary traces; wheel cycling accumulator. Pure.
import type { MarkerRole, MarkerSet } from './markers';

export type FocusTarget =
  | { readonly type: 'effect'; readonly pointId: string }
  | { readonly type: 'throw'; readonly pointId: string }
  | { readonly type: 'point'; readonly pointId: string }
  | { readonly type: 'lineup'; readonly lineupId: string }
  /** P4-T2: `lineupIds` draw main traces; `secondaryIds` (unused variant candidates) draw secondary ones. */
  | { readonly type: 'group'; readonly lineupIds: readonly string[]; readonly secondaryIds?: readonly string[] | undefined };

export interface FocusSources { readonly editing?: FocusTarget | null; readonly card?: FocusTarget | null; readonly hover?: FocusTarget | null }
export interface FocusResult {
  readonly active: boolean;
  readonly target: FocusTarget | null;
  readonly litPointIds: ReadonlySet<string>;
  /** `${role}:${pointId}` — distinguishes the two markers of a dual-role point. */
  readonly litMarkerKeys: ReadonlySet<string>;
  /** Dimmed markers that still end a trace. */
  readonly keepMarkerKeys: ReadonlySet<string>;
  readonly mainTraceIds: ReadonlySet<string>;
  readonly secondaryTraceIds: ReadonlySet<string>;
}
export const markerKey = (role: MarkerRole, pointId: string) => `${role}:${pointId}`;

/** Priority: editing > open card > hover. */
export const pickFocus = (s: FocusSources): FocusTarget | null => s.editing ?? s.card ?? s.hover ?? null;

const EMPTY: FocusResult = { active: false, target: null, litPointIds: new Set(), litMarkerKeys: new Set(), keepMarkerKeys: new Set(), mainTraceIds: new Set(), secondaryTraceIds: new Set() };

/** `preferredLineupId` (selection or wheel-cycled lineup) becomes the main trace when it belongs to the focus. */
export function resolveFocus(sources: FocusSources, markers: MarkerSet, preferredLineupId?: string | null): FocusResult {
  const target = pickFocus(sources);
  if (!target) return EMPTY;
  const traceById = new Map(markers.traces.map(t => [t.lineupId, t]));
  const lit = new Set<string>(), keys = new Set<string>(), keep = new Set<string>(), main = new Set<string>(), sec = new Set<string>();
  const light = (role: MarkerRole, id: string) => { lit.add(id); keys.add(markerKey(role, id)); };
  // Endpoints come from traces when present; single-ended or same-point lineups light their markers directly.
  const effectOf = new Map<string, string>(), throwOf = new Map<string, string>();
  for (const m of markers.effects) for (const id of m.lineupIds) effectOf.set(id, m.pointId);
  for (const m of markers.throws) for (const id of m.lineupIds) throwOf.set(id, m.pointId);
  const lightLineup = (id: string) => {
    const e = effectOf.get(id), t = throwOf.get(id);
    if (e) light('effect', e);
    if (t) light('throw', t);
  };
  const withLineups = (ids: readonly string[]) => {
    ids.forEach(lightLineup);
    const withTrace = ids.filter(id => traceById.has(id));
    const mainId = preferredLineupId && withTrace.includes(preferredLineupId) ? preferredLineupId : withTrace[0];
    for (const id of withTrace) (id === mainId ? main : sec).add(id);
  };
  switch (target.type) {
    case 'effect': {
      light('effect', target.pointId);
      withLineups(markers.effects.find(m => m.pointId === target.pointId)?.lineupIds ?? []);
      break;
    }
    case 'throw': {
      light('throw', target.pointId);
      withLineups(markers.throws.find(m => m.pointId === target.pointId)?.lineupIds ?? []);
      break;
    }
    case 'point': light('point', target.pointId); break;
    case 'lineup': lightLineup(target.lineupId); if (traceById.has(target.lineupId)) main.add(target.lineupId); break;
    case 'group': {
      target.lineupIds.forEach(lightLineup);
      for (const id of target.lineupIds) if (traceById.has(id)) main.add(id);
      // P4-T2: an unused candidate keeps its effect point shown; its throw position stays dim but drawn.
      for (const id of target.secondaryIds ?? []) {
        if (main.has(id) || target.lineupIds.includes(id)) continue;
        const e = effectOf.get(id), t = throwOf.get(id);
        if (e) light('effect', e);
        if (t) keep.add(markerKey('throw', t));
        if (traceById.has(id)) sec.add(id);
      }
      break;
    }
  }
  return { active: true, target, litPointIds: lit, litMarkerKeys: keys, keepMarkerKeys: keep, mainTraceIds: main, secondaryTraceIds: sec };
}

/** Wheel cycling over a marker with count ≥ 2: every 40 of accumulated |deltaY| moves one step, wrapping. */
export const WHEEL_STEP = 40;
export interface WheelCycle { readonly acc: number; readonly index: number }
export function stepWheelCycle(state: WheelCycle, deltaY: number, count: number): WheelCycle {
  if (count < 1) return { acc: 0, index: 0 };
  let acc = state.acc + deltaY, index = state.index;
  while (Math.abs(acc) >= WHEEL_STEP) { const d = Math.sign(acc); index += d; acc -= d * WHEEL_STEP; }
  return { acc, index: ((index % count) + count) % count };
}

/** Row height (normalised map units) used to group markers into reading rows for Tab order. */
export const TAB_ROW = 0.03;
/**
 * A-1-5 / P1-T5: keyboard Tab order of markers = reading order on screen: rows top → bottom, left → right inside a row.
 * Uses normalised coordinates so the order (and therefore DOM order) does not change while zooming.
 */
export function tabOrder<T extends { readonly key: string; readonly x: number; readonly y: number }>(items: readonly T[], row = TAB_ROW): T[] {
  // Rows are anchored at their topmost marker (not a fixed grid), so two markers a pixel apart never land in different rows
  // just because a grid line falls between them.
  const byKey = (a: T, b: T) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);
  const sorted = [...items].sort((a, b) => a.y - b.y || a.x - b.x || byKey(a, b));
  const out: T[] = [];
  for (let i = 0; i < sorted.length;) {
    const top = sorted[i]!.y;
    let j = i;
    while (j < sorted.length && sorted[j]!.y - top <= row) j++;
    out.push(...sorted.slice(i, j).sort((a, b) => a.x - b.x || a.y - b.y || byKey(a, b)));
    i = j;
  }
  return out;
}
