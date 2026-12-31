// 04 P5-T1 / P5-T2 present mode: playlists, image order, keyboard navigation, pruning, mini-map view. Pure (G-20).
import type { LineupVM, MediaRef, WorkspaceModel } from '../../model/types';
import type { Presenting } from '../app/state.logic';
import { galleryItems, parseSteps, type GalleryItem } from '../lineup/logic';

/** An occurrence of the group view's plan (only what we read of it). */
export interface PlanOccurrence { readonly path: readonly number[]; readonly target: { readonly type: string; readonly id: string } }

/**
 * P5-T1: the group's plan in member order. Every recipe occurrence is kept — a sub-variant used twice with a
 * different choice on each path contributes each path's own choice (A-4-9); lineups gone from the model are dropped.
 */
export function groupPlaylist(plan: readonly PlanOccurrence[], model: Pick<WorkspaceModel, 'lineupById'>): string[] {
  return plan.flatMap(o => (o.target.type === 'recipe' && model.lineupById.has(o.target.id) ? [o.target.id] : []));
}

/** Big-view images: the card's gallery order (the move image is not in it — it opens 怎么扔). */
export const presentImages = (l: Pick<LineupVM, 'images'>): GalleryItem[] => galleryItems(l.images);

/** P5-T2: switching lineups starts at the aim image when there is one (what a demo needs most), else the first. */
export function startImage(items: readonly Pick<GalleryItem, 'purpose'>[]): number {
  const i = items.findIndex(g => g.purpose === 'aim');
  return i >= 0 ? i : 0;
}

export const STEP_LINES = 4;
export interface HowTo { readonly move: MediaRef | null; readonly steps: readonly string[]; readonly shown: readonly string[]; readonly rest: number }
/** 怎么扔 row: the 移动后位置 image leads when it exists (A-5-2); at most 4 step lines, the 4th ends with "…还有 n 步". */
export function howTo(l: Pick<LineupVM, 'moveImage' | 'steps'>, expanded = false): HowTo {
  const steps = parseSteps(l.steps);
  const cut = !expanded && steps.length > STEP_LINES;
  return { move: l.moveImage, steps, shown: cut ? steps.slice(0, STEP_LINES) : steps, rest: cut ? steps.length - STEP_LINES : 0 };
}

export type PresentKey = 'ArrowLeft' | 'ArrowRight' | 'ArrowUp' | 'ArrowDown';
export interface NavResult { readonly index: number; readonly imageIndex: number; readonly bounce: 'start' | 'end' | null }

/**
 * P5-T2 key table. ←/→: previous/next image; past the ends (no wrap) the previous/next lineup at its last/first image.
 * ↑/↓: previous/next lineup at its start image; at the ends stay and bounce.
 */
export function navigate(p: Pick<Presenting, 'index' | 'imageIndex' | 'playlist'>, key: PresentKey, imageCount: (index: number) => number, start: (index: number) => number): NavResult {
  const n = p.playlist.length, here = { index: p.index, imageIndex: p.imageIndex };
  if (key === 'ArrowUp' || key === 'ArrowDown') {
    const to = p.index + (key === 'ArrowDown' ? 1 : -1);
    if (to < 0 || to >= n) return { ...here, bounce: to < 0 ? 'start' : 'end' };
    return { index: to, imageIndex: start(to), bounce: null };
  }
  const count = imageCount(p.index);
  if (key === 'ArrowRight') {
    if (p.imageIndex + 1 < count) return { index: p.index, imageIndex: p.imageIndex + 1, bounce: null };
    return p.index + 1 < n ? { index: p.index + 1, imageIndex: 0, bounce: null } : { ...here, bounce: 'end' };
  }
  if (p.imageIndex > 0 && count > 0) return { index: p.index, imageIndex: Math.min(p.imageIndex, count) - 1, bounce: null };
  return p.index > 0 ? { index: p.index - 1, imageIndex: Math.max(0, imageCount(p.index - 1) - 1), bounce: null } : { ...here, bounce: 'start' };
}

/**
 * P5-T2 ghost safety: after a data change, drop lineups that no longer exist. The current one gone -> the next one
 * (else the new last); nothing left -> null (exit). Unchanged -> the same object.
 */
export function prunePresenting(p: Presenting, exists: (id: string) => boolean): Presenting | null {
  if (p.playlist.every(exists)) return p;
  const keptBefore = p.playlist.slice(0, p.index).filter(exists).length;
  const playlist = p.playlist.filter(exists);
  if (!playlist.length) return null;
  const currentKept = exists(p.playlist[p.index] ?? '');
  return { ...p, playlist, index: Math.min(keptBefore, playlist.length - 1), imageIndex: currentKept ? p.imageIndex : 0 };
}

export interface ViewBox { readonly x: number; readonly y: number; readonly w: number; readonly h: number }
/**
 * P5-T2 mini map: a square view (reference pixels) around the lineup's two ends with `pad` screen pixels on each side
 * of a `size` square. One end only -> centred on it; none -> the whole map. Minimum span keeps a lone point readable.
 */
export function miniView(ends: readonly { x: number; y: number }[], refW: number, refH: number, size = 380, pad = 60): ViewBox {
  const pts = ends.filter(e => Number.isFinite(e.x) && Number.isFinite(e.y)).map(e => ({ x: e.x * refW, y: e.y * refH }));
  if (!pts.length) { const s = Math.max(refW, refH); return { x: (refW - s) / 2, y: (refH - s) / 2, w: s, h: s }; }
  const xs = pts.map(p => p.x), ys = pts.map(p => p.y);
  const minX = Math.min(...xs), maxX = Math.max(...xs), minY = Math.min(...ys), maxY = Math.max(...ys);
  const span = Math.max(maxX - minX, maxY - minY, Math.max(refW, refH) * 0.08);
  const view = span * size / (size - 2 * pad);
  // Keep the crop inside the image where it fits; on an axis where it is larger than the image, centre it (letterbox).
  const fit = (c: number, len: number) => (view >= len ? (len - view) / 2 : Math.min(Math.max(c - view / 2, 0), len - view));
  return { x: fit((minX + maxX) / 2, refW), y: fit((minY + maxY) / 2, refH), w: view, h: view };
}
