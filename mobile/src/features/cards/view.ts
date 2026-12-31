// What the open card means for the rest of the workspace (P1-T6 focus source, selection, yield targets). Pure.
import type { LineupVM, WorkspaceModel } from '../../model/types';
import type { MarkerRole } from '../map/markers';
import type { FocusTarget } from '../map/focus';
import type { Point2 } from '../map/viewport';
import { listRows } from '../workspace/logic';
import type { ListSort } from '../list/logic';
import type { GroupPresentation } from '../groups/presentation';
import { current, cursorKey, type CardRef, type CardState, type PointRole } from './stack';

export const roleFromMarker = (role: MarkerRole, model: WorkspaceModel, pointId: string): PointRole => {
  if (role === 'throw') return 'stand';
  if (role === 'effect') return 'land';
  const p = model.pointById.get(pointId);
  return p && p.asStand.length && !p.asLand.length ? 'stand' : 'land';
};
export const markerRoleOf = (role: PointRole): MarkerRole => (role === 'stand' ? 'throw' : 'effect');

/** A point's lineups in one role, in the list panel's current order (P2-T4 "行的排序"). Not filtered (A-2-7). */
export function pointRows(model: WorkspaceModel, pointId: string, role: PointRole, sort: ListSort): LineupVM[] {
  const p = model.pointById.get(pointId);
  if (!p) return [];
  const ids = role === 'stand' ? p.asStand : p.asLand;
  const ls = ids.map(id => model.lineupById.get(id)).filter((l): l is LineupVM => !!l);
  return listRows(ls, sort, model).flatMap(r => (r.type === 'lineup' ? [r.lineup] : []));
}

export const cursorOf = (cards: CardState, pointId: string, role: PointRole, n: number) =>
  n ? Math.min(Math.max(0, cards.cursor[cursorKey(pointId, role)] ?? 0), n - 1) : 0;

export function refExists(model: WorkspaceModel) {
  return (r: CardRef) => r.type === 'point' ? model.pointById.has(r.pointId) : r.type === 'lineup' ? model.lineupById.has(r.lineupId) : model.groupById.has(r.groupId);
}

export interface CardEffects {
  readonly cardFocus: FocusTarget | null;
  readonly selectedMarker: { pointId: string; role: MarkerRole } | null;
  readonly selectedLineupId: string | null;
  /** Normalised points the yield must keep visible. */
  readonly yieldPoints: readonly Point2[];
}

export const NO_CARD: CardEffects = { cardFocus: null, selectedMarker: null, selectedLineupId: null, yieldPoints: [] };

/** `group`: P4-T2 presentation of the open group card (main / secondary traces, yield over every candidate). */
export function cardEffects(cards: CardState, model: WorkspaceModel, sort: ListSort, group?: GroupPresentation | null): CardEffects {
  const ref = current(cards);
  if (!ref) return NO_CARD;
  const coord = (id: string | undefined) => { const c = id ? model.pointById.get(id)?.coordinate : null; return c && Number.isFinite(c.x) && Number.isFinite(c.y) ? [{ x: c.x, y: c.y }] : []; };
  if (ref.type === 'point') {
    const rows = pointRows(model, ref.pointId, ref.role, sort);
    const l = rows[cursorOf(cards, ref.pointId, ref.role, rows.length)] ?? null;
    const p = model.pointById.get(ref.pointId);
    const marker = p && !p.asStand.length && !p.asLand.length ? 'point' : markerRoleOf(ref.role);
    return {
      cardFocus: marker === 'point' ? { type: 'point', pointId: ref.pointId } : { type: marker, pointId: ref.pointId },
      selectedMarker: { pointId: ref.pointId, role: marker },
      selectedLineupId: l?.id ?? null,
      yieldPoints: [...coord(ref.pointId), ...coord(l ? (ref.role === 'land' ? l.stand?.id : l.land?.id) : undefined)],
    };
  }
  if (ref.type === 'lineup') {
    const l = model.lineupById.get(ref.lineupId);
    return { cardFocus: { type: 'lineup', lineupId: ref.lineupId }, selectedMarker: null, selectedLineupId: ref.lineupId, yieldPoints: [...coord(l?.stand?.id), ...coord(l?.land?.id)] };
  }
  if (group && group.mainLineupIds.length + group.secondaryLineupIds.length > 0) {
    return {
      cardFocus: { type: 'group', lineupIds: group.mainLineupIds, secondaryIds: group.secondaryLineupIds }, selectedMarker: null, selectedLineupId: null,
      yieldPoints: group.fitPointIds.flatMap(id => coord(id)),
    };
  }
  const g = model.groupById.get(ref.groupId);
  const ids = g?.lineupIdsDeep ?? [];
  return {
    cardFocus: { type: 'group', lineupIds: ids }, selectedMarker: null, selectedLineupId: null,
    yieldPoints: ids.flatMap(id => { const l = model.lineupById.get(id); return [...coord(l?.stand?.id), ...coord(l?.land?.id)]; }),
  };
}

/**
 * A-2-7: markers the open card is about. The map draws any of them that the filter removed as a dashed ghost
 * (cards ignore the filter, so their object must stay findable).
 */
export function ghostMarkers(cards: CardState, model: WorkspaceModel): { pointId: string; role: MarkerRole }[] {
  const ref = current(cards);
  if (!ref) return [];
  if (ref.type === 'point') {
    const p = model.pointById.get(ref.pointId);
    return [{ pointId: ref.pointId, role: p && !p.asStand.length && !p.asLand.length ? 'point' : markerRoleOf(ref.role) }];
  }
  if (ref.type === 'lineup') {
    const l = model.lineupById.get(ref.lineupId);
    return [...(l?.stand ? [{ pointId: l.stand.id, role: 'throw' as const }] : []), ...(l?.land ? [{ pointId: l.land.id, role: 'effect' as const }] : [])];
  }
  if (ref.type === 'group') {
    // A-2-7 / W4-A review: members hidden by the filter still show as dashed ghosts while the group card is open.
    const g = model.groupById.get(ref.groupId);
    const out = new Map<string, { pointId: string; role: MarkerRole }>();
    for (const id of g?.lineupIdsDeep ?? []) {
      const l = model.lineupById.get(id);
      if (l?.stand) out.set(`throw:${l.stand.id}`, { pointId: l.stand.id, role: 'throw' });
      if (l?.land) out.set(`effect:${l.land.id}`, { pointId: l.land.id, role: 'effect' });
    }
    return [...out.values()];
  }
  return [];
}
