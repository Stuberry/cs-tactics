// 02 P2-T5 lineup card: pure helpers (steps, image names, point block, siblings). No React (G-20).
import type { ImageVM, LineupVM, MediaRef, WorkspaceModel } from '../../model/types';
import type { CardRef } from '../cards/stack';
import type { ListSort } from '../list/logic';
import { pointRows } from '../cards/view';

/** P2-T5 part 5: one step per line; leading "1." / "1、" / "1 " prefixes and blank lines dropped. */
export function parseSteps(text: string | null | undefined): string[] {
  if (!text) return [];
  return text.split(/\r?\n/)
    .map(line => line.trim().replace(/^\d+\s*(?:[.．、]\s*|\s+)/, '').trim())
    .filter(line => line !== '');
}

/** A gallery entry with its display name key (purpose + 1-based index within purpose when numbered). */
export interface GalleryItem { readonly media: MediaRef; readonly purpose: string; readonly n: number | null; readonly owner: ImageVM['owner'] }

const NAMED = new Set(['stand', 'aim', 'aimReference', 'detail', 'timing']);

/**
 * Order is the model's (P0-T9 rule 2/3: stand -> aim -> 瞄点参考 -> detail -> timing -> effect -> extra -> unknown; move excluded).
 * effect gets "效果 n" when there is more than one; extra and unknown purposes share one "图 n" counter.
 */
export function galleryItems(images: readonly ImageVM[]): GalleryItem[] {
  const effects = images.filter(i => i.purpose === 'effect').length;
  let e = 0, x = 0;
  return images.map(i => {
    if (NAMED.has(i.purpose)) return { media: i.media, purpose: i.purpose, n: null, owner: i.owner };
    if (i.purpose === 'effect') { e++; return { media: i.media, purpose: 'effect', n: effects > 1 ? e : null, owner: i.owner }; }
    x++;
    return { media: i.media, purpose: 'extra', n: x, owner: i.owner };
  });
}

/** P2-T5 part 6: other lineups thrown from the same stand point; all lineups landing on the land point. */
export function pointCounts(l: LineupVM, model: WorkspaceModel): { standOthers: number; landTotal: number } {
  const s = l.stand ? model.pointById.get(l.stand.id) : undefined;
  const d = l.land ? model.pointById.get(l.land.id) : undefined;
  return { standOthers: s ? s.asStand.filter(id => id !== l.id).length : 0, landTotal: d ? d.asLand.length : 0 };
}

/** Siblings for "1 / 3" + ↑↓: the rows of the card below (point card in list order, or group members); none otherwise. */
export function siblingsOf(below: CardRef | null | undefined, model: WorkspaceModel, sort: ListSort): string[] {
  if (!below) return [];
  if (below.type === 'point') return pointRows(model, below.pointId, below.role, sort).map(l => l.id);
  if (below.type === 'group') return [...(model.groupById.get(below.groupId)?.lineupIdsDeep ?? [])].filter(id => model.lineupById.has(id));
  return [];
}

/** Wraps around. */
export const stepSibling = (ids: readonly string[], current: string, delta: number): string | null => {
  const i = ids.indexOf(current);
  if (i < 0 || ids.length < 2) return null;
  return ids[(i + delta + ids.length) % ids.length] ?? null;
};

/** Up to `max` items, plus how many were left out ("+n"). */
export const capped = <T>(xs: readonly T[], max: number): { shown: T[]; rest: number } =>
  ({ shown: xs.slice(0, max), rest: Math.max(0, xs.length - max) });

/** Thumbs in gallery order, then the move image (P0-T8 prefetch on open). */
export const prefetchList = (l: LineupVM): MediaRef[] => [...l.images.map(i => i.media), ...(l.moveImage ? [l.moveImage] : [])];

// ---- image viewer (P2-T6) ------------------------------------------------------

export const ZOOM_MIN = 1, ZOOM_MAX = 6;
export interface Zoom { readonly scale: number; readonly x: number; readonly y: number }
export const ZOOM_FIT: Zoom = { scale: 1, x: 0, y: 0 };

/** Zoom by `factor` keeping the point `at` (relative to the stage centre) fixed; back to fit at 1×. */
export function zoomAbout(z: Zoom, factor: number, at: { x: number; y: number }): Zoom {
  const scale = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, z.scale * factor));
  if (scale === ZOOM_MIN) return ZOOM_FIT;
  const k = scale / z.scale;
  return { scale, x: at.x - (at.x - z.x) * k, y: at.y - (at.y - z.y) * k };
}

/** Double-click: fit <-> 2× about the cursor. */
export const toggleZoom = (z: Zoom, at: { x: number; y: number }): Zoom => (z.scale > 1 ? ZOOM_FIT : zoomAbout(ZOOM_FIT, 2, at));

export const wrapIndex = (i: number, n: number) => (n ? ((i % n) + n) % n : 0);
