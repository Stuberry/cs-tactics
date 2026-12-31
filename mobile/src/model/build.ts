// P0-T9: WorkspaceView -> read-only view model. Pure; no React. The only place that maps
// kernel vocabulary (recipe/location) to UI vocabulary (lineup/point).
import type { WorkspaceView } from '../../src-tauri/bindings/WorkspaceView';
import type { Location } from '../../src-tauri/bindings/Location';
import type { Group } from '../../src-tauri/bindings/Group';
import type { Tag } from '../../src-tauri/bindings/Tag';
import type { Attachment } from '../../src-tauri/bindings/Attachment';
import type { MediaRef } from '../../src-tauri/bindings/MediaRef';
import type { GroupVM, ImageVM, LineupVM, MemberVM, PointRef, PointVM, TagVM, WorkspaceModel } from './types';

/** Rule 4 normalisation: lower-case, full-width ASCII -> half-width, collapse whitespace. */
export function normalizeSearch(text: string): string {
  return text
    .replace(/[！-～]/g, ch => String.fromCharCode(ch.charCodeAt(0) - 0xfee0))
    .replace(/　/g, ' ')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

const firstOf = (list: readonly Attachment[], purpose: string): MediaRef | null =>
  list.find(a => a.purpose === purpose)?.media ?? null;

/** Rule 2 display order for lineup attachments; unknown purposes after `extra`, `move` excluded. */
const ORDER = ['aim', 'detail', 'timing', 'effect', 'extra'] as const;
const rankOf = (purpose: string): number => {
  const i = (ORDER as readonly string[]).indexOf(purpose);
  return i < 0 ? ORDER.length : i;
};

function orderImages(lineupAttachments: readonly Attachment[], stand: Location | null, aimImage: MediaRef | null): ImageVM[] {
  const out: ImageVM[] = [];
  for (const a of stand?.attachments ?? []) if (a.purpose === 'stand') out.push({ purpose: 'stand', media: a.media, label: a.label, owner: 'standPoint' });
  // Stable sort keeps the original array order within one purpose.
  const rest = lineupAttachments.filter(a => a.purpose !== 'move').map((a, i) => ({ a, i }))
    .sort((x, y) => rankOf(x.a.purpose) - rankOf(y.a.purpose) || x.i - y.i);
  let aimDone = aimImage === null;
  for (const { a } of rest) {
    if (!aimDone && rankOf(a.purpose) > 0) { out.push({ purpose: 'aimReference', media: aimImage as MediaRef, label: null, owner: 'aimImage' }); aimDone = true; }
    out.push({ purpose: a.purpose, media: a.media, label: a.label, owner: 'lineup' });
  }
  if (!aimDone && aimImage) out.push({ purpose: 'aimReference', media: aimImage, label: null, owner: 'aimImage' });
  return out;
}

/** List thumbnail: aim -> stand -> effect -> anything else. */
function pickThumb(images: readonly ImageVM[]): MediaRef | null {
  for (const want of ['aim', 'stand', 'effect']) {
    const hit = images.find(i => i.purpose === want || (want === 'aim' && i.purpose === 'aimReference'));
    if (hit) return hit.media;
  }
  return images[0]?.media ?? null;
}

/** Rule 1: depth-first expansion of nested groups, de-duplicated, stops on revisits (cycle guard). */
function expandGroup(id: string, groups: ReadonlyMap<string, Group>): string[] {
  const out: string[] = [], seenLineups = new Set<string>(), seenGroups = new Set<string>();
  const walk = (gid: string) => {
    if (seenGroups.has(gid)) return;
    seenGroups.add(gid);
    const g = groups.get(gid);
    if (!g) return;
    for (const m of [...g.members].sort((a, b) => a.order - b.order)) {
      if (m.target.type === 'group') walk(m.target.id);
      else if (!seenLineups.has(m.target.id)) { seenLineups.add(m.target.id); out.push(m.target.id); }
    }
  };
  walk(id);
  return out;
}

const join = (parts: readonly (string | null | undefined)[]) => parts.filter((p): p is string => !!p).join(' ');

function computeModel(view: WorkspaceView, revision: number | null): WorkspaceModel {
  const tagById = new Map<string, TagVM>();
  const addTag = (t: Tag) => tagById.set(t.id, { id: t.id, name: t.name, dimension: t.dimension, color: t.color ?? null, order: t.order ?? null });
  for (const t of view.tags) addTag(t);
  for (const t of view.techniqueTags) addTag(t);

  const pointSource = new Map<string, Location>(view.locations.map(l => [l.id, l]));
  const groupSource = new Map<string, Group>(view.groups.map(g => [g.id, g]));

  // Rule 1: reverse index of direct memberships.
  const directGroups = new Map<string, string[]>();
  for (const g of view.groups) for (const m of g.members) {
    if (m.target.type !== 'recipe') continue;
    const list = directGroups.get(m.target.id) ?? [];
    if (!list.includes(g.id)) list.push(g.id);
    directGroups.set(m.target.id, list);
  }

  const asStand = new Map<string, string[]>(), asLand = new Map<string, string[]>();
  const push = (m: Map<string, string[]>, k: string, v: string) => { const l = m.get(k) ?? []; l.push(v); m.set(k, l); };

  const lineups: LineupVM[] = view.recipes.map(rv => {
    const r = rv.recipe;
    const stand = (r.standLocationId ? pointSource.get(r.standLocationId) : undefined) ?? rv.stand ?? null;
    const land = (r.landLocationId ? pointSource.get(r.landLocationId) : undefined) ?? rv.land ?? null;
    if (stand) push(asStand, stand.id, r.id);
    if (land) push(asLand, land.id, r.id);
    // Rule 5 + F-17: tags of every dimension (technique too) live in recipe.tags; unknown ids dropped.
    const tags = r.tags.map(id => tagById.get(id)).filter((t): t is TagVM => !!t);
    const names = (d: TagVM['dimension']) => tags.filter(t => t.dimension === d).map(t => t.name);
    const images = orderImages(r.attachments, stand, r.aim?.image ?? null);
    const groupIds = directGroups.get(r.id) ?? [];
    const ref = (l: Location | null): PointRef | null => (l ? { id: l.id, name: l.name } : null);
    const searchText = normalizeSearch(join([
      r.title, r.text, r.notes, r.source, r.techniqueDetail, ...rv.effectiveEffects,
      stand?.name, stand?.effect, stand?.note, land?.name, land?.effect, land?.note,
      r.aim?.text, ...groupIds.map(id => groupSource.get(id)?.name),
    ]));
    return {
      id: r.id, mapId: r.mapId, title: r.title, kind: r.kind, side: r.side, status: r.status, updatedAt: r.updatedAt,
      stand: ref(stand), land: ref(land),
      techniqueIds: tags.filter(t => t.dimension === 'technique').map(t => t.id),
      techniqueNames: names('technique'), tagIds: tags.map(t => t.id),
      areaNames: names('area'), natureNames: names('nature'), customNames: names('custom'),
      effects: rv.effectiveEffects, images,
      moveImage: firstOf(r.attachments, 'move'),
      standImage: stand ? firstOf(stand.attachments, 'stand') : null,
      thumb: pickThumb(images), groupIds,
      aimText: r.aim?.text ?? null, steps: r.text, techniqueDetail: r.techniqueDetail ?? null, notes: r.notes, source: r.source, aimCoordinate: r.aim?.coordinate ?? null, video: r.video, searchText,
    };
  });

  const points: PointVM[] = view.locations.map(l => ({
    id: l.id, name: l.name, coordinate: l.coordinate, effect: l.effect, note: l.note,
    standImage: firstOf(l.attachments, 'stand'), asStand: asStand.get(l.id) ?? [], asLand: asLand.get(l.id) ?? [],
  }));

  const groups: GroupVM[] = view.groups.map(g => ({
    id: g.id, kind: g.kind, name: g.name, side: g.side, brief: g.brief,
    tagIds: g.tags.filter(id => tagById.has(id)),
    members: g.members.map((m, index) => ({ m, index })).sort((a, b) => a.m.order - b.m.order).map(({ m, index }): MemberVM => ({
      target: m.target.type === 'recipe' ? { type: 'lineup', id: m.target.id } : { type: 'group', id: m.target.id },
      index, order: m.order, label: m.label, note: m.note,
    })),
    lineupIdsDeep: expandGroup(g.id, groupSource),
  }));

  return {
    mapId: view.map.id, revision, lineups, points, groups, tags: [...tagById.values()],
    lineupById: new Map(lineups.map(x => [x.id, x])), pointById: new Map(points.map(x => [x.id, x])),
    groupById: new Map(groups.map(x => [x.id, x])), tagById,
  };
}

let memo: { key: string; view: WorkspaceView; model: WorkspaceModel } | null = null;
const byObject = new WeakMap<WorkspaceView, WorkspaceModel>();

/** Memoised by `mapId + revision`; without a revision it falls back to the view object's identity. */
export function buildWorkspaceModel(view: WorkspaceView, revision?: number): WorkspaceModel {
  if (revision === undefined) {
    const hit = byObject.get(view);
    if (hit) return hit;
    const model = computeModel(view, null);
    byObject.set(view, model);
    return model;
  }
  const key = `${view.map.id}\u0000${revision}`;
  if (memo && memo.key === key) return memo.model;
  const model = computeModel(view, revision);
  memo = { key, view, model };
  return model;
}
