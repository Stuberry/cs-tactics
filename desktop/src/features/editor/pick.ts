// 03 P3-T2: the pick flow as a pure state machine. No snapping (C-1): only an actual hit on a marker reuses a point.
import type { PointDraft } from './draft';
import { hitTest, type HitItem } from '../map/hit';

export type PickEnd = 'stand' | 'land';
export type PickEntry =
  | { kind: 'new' }
  | { kind: 'mapBlank'; x: number; y: number }
  | { kind: 'pointLand'; pointId: string }
  | { kind: 'pointStand'; pointId: string }
  | { kind: 'repick'; end: PickEnd; stand: PointDraft; land: PointDraft };

export interface PickState {
  step: PickEnd;
  /** 'new': cancelling discards the whole draft; 'editor': only this end is restored. */
  returnTo: 'new' | 'editor';
  stand: PointDraft;
  land: PointDraft;
  /** Repick only: the end's value before picking, restored on cancel. */
  original: { end: PickEnd; value: PointDraft } | null;
  /** Ends skipped in this flow (a skipped end is not asked for again). */
  skipped: PickEnd[];
}
export type PickEvent =
  | { type: 'hit'; pointId: string }
  | { type: 'blank'; x: number; y: number }
  | { type: 'skip' }
  | { type: 'cancel' };
export type PickResult =
  | { kind: 'continue'; state: PickState }
  | { kind: 'done'; stand: PointDraft; land: PointDraft; returnTo: 'new' | 'editor' }
  | { kind: 'cancelled'; returnTo: 'new' | 'editor'; stand: PointDraft; land: PointDraft };

const NONE: PointDraft = { mode: 'none' };
const existing = (pointId: string): PointDraft => ({ mode: 'existing', pointId, edits: null, scope: 'shared' });
const fresh = (x: number, y: number): PointDraft => ({ mode: 'new', name: '', x, y, effect: '', note: '', standImage: null });
const other = (e: PickEnd): PickEnd => (e === 'stand' ? 'land' : 'stand');
const has = (p: PointDraft) => p.mode !== 'none';
/** Rule 7: only inside the map content (normalised 0..1). */
export const insideMap = (x: number, y: number) => Number.isFinite(x) && Number.isFinite(y) && x >= 0 && x <= 1 && y >= 0 && y <= 1;

export function startPick(entry: PickEntry): PickResult {
  switch (entry.kind) {
    case 'new': return { kind: 'continue', state: { step: 'stand', returnTo: 'new', stand: NONE, land: NONE, original: null, skipped: [] } };
    case 'mapBlank': return { kind: 'continue', state: { step: 'land', returnTo: 'new', stand: fresh(entry.x, entry.y), land: NONE, original: null, skipped: [] } };
    case 'pointLand': return { kind: 'continue', state: { step: 'stand', returnTo: 'new', stand: NONE, land: existing(entry.pointId), original: null, skipped: [] } };
    case 'pointStand': return { kind: 'continue', state: { step: 'land', returnTo: 'new', stand: existing(entry.pointId), land: NONE, original: null, skipped: [] } };
    case 'repick': return { kind: 'continue', state: { step: entry.end, returnTo: 'editor', stand: entry.stand, land: entry.land, original: { end: entry.end, value: entry[entry.end] }, skipped: [] } };
  }
}

/** One step of the state table. A blank click outside the map is ignored (state unchanged). */
export function pickEvent(s: PickState, ev: PickEvent): PickResult {
  if (ev.type === 'cancel') {
    const restored = s.original ? { ...s, [s.original.end]: s.original.value } : s;
    return { kind: 'cancelled', returnTo: s.returnTo, stand: restored.stand, land: restored.land };
  }
  if (ev.type === 'blank' && !insideMap(ev.x, ev.y)) return { kind: 'continue', state: s };
  const value: PointDraft = ev.type === 'hit' ? existing(ev.pointId) : ev.type === 'blank' ? fresh(ev.x, ev.y) : NONE;
  const next: PickState = { ...s, [s.step]: value };
  // Repick: only this end; then back to the editor.
  if (s.original) return { kind: 'done', stand: next.stand, land: next.land, returnTo: 'editor' };
  const o = other(s.step);
  const skipped = ev.type === 'skip' ? [...s.skipped, s.step] : s.skipped;
  // Done once the other end is set, or the user already skipped it; otherwise go and pick it.
  if (has(next[o]) || skipped.includes(o)) return { kind: 'done', stand: next.stand, land: next.land, returnTo: s.returnTo };
  return { kind: 'continue', state: { ...next, skipped, step: o } };
}

/** P3-T2 rule 6: a new point within `px` screen pixels of an existing marker it did NOT hit. */
export function nearbyMiss(items: readonly HitItem[], x: number, y: number, px = 10): HitItem | null {
  if (hitTest(items, x, y)) return null;
  let best: HitItem | null = null, bestD = Infinity;
  for (const it of items) {
    const d = Math.hypot(it.x - x, it.y - y);
    if (d < bestD) { best = it; bestD = d; }
  }
  if (!best) return null;
  // Distance from the marker's drawn edge, not its centre.
  const half = best.role === 'effect' ? 15 : best.role === 'throw' ? 10 : 7;
  const edge = best.role === 'effect' ? Math.max(0, Math.max(Math.abs(best.x - x), Math.abs(best.y - y)) - half) : Math.max(0, bestD - half);
  return edge < px ? best : null;
}
/** Which role a dual-role hit plays: the one the current step needs (rule 2) — the point id is the same. */
export const roleForStep = (step: PickEnd) => (step === 'stand' ? 'throw' : 'effect');
