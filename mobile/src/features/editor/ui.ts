// 03 P3-T3 / P3-T6 / P3-T7: pure helpers behind the editor card UI (footer reason, upload slots, impact line, point edits).
import type { Location } from '../../../src-tauri/bindings/Location';
import type { MediaRef } from '../../../src-tauri/bindings/MediaRef';
import type { Kind } from '../../../src-tauri/bindings/Kind';
import type { LineupDraft, PointDraft, PointEdits } from './draft';
import type { DraftIssue } from './save';
import type { SlotId } from './slots';
import { standImageOf } from './slots';

// ---- footer: why "保存" is disabled (P3-T3) ----

export type SaveBlock =
  | { reason: 'clean' } | { reason: 'uploading' } | { reason: 'invalid'; issue: DraftIssue }
  | { reason: 'locked' } | { reason: 'awaitingRefresh' } | { reason: 'previewUnknown' } | { reason: 'saving' } | { reason: 'frozen' };
export interface SaveBlockInput {
  dirty: boolean; uploading: boolean; failedUploads: boolean; issues: readonly DraftIssue[]; writeLocked: boolean;
  awaitingRefresh: boolean; previewUnknown: boolean; saving: boolean; frozen: boolean;
}
/** First reason in the P3-T3 order; null = saving allowed. */
export function saveBlock(i: SaveBlockInput): SaveBlock | null {
  if (i.saving) return { reason: 'saving' };
  if (i.frozen) return { reason: 'frozen' };
  if (!i.dirty) return { reason: 'clean' };
  if (i.uploading) return { reason: 'uploading' };
  if (i.issues.length) return { reason: 'invalid', issue: i.issues[0]! };
  if (i.writeLocked) return { reason: 'locked' };
  if (i.awaitingRefresh) return { reason: 'awaitingRefresh' };
  if (i.previewUnknown) return { reason: 'previewUnknown' };
  return null;
}

// ---- uploads (P3-T6) ----

export type UploadStatus = 'uploading' | 'failed';
export interface Upload {
  id: string;
  /** stand belongs to the point; the rest to this kind's KindSet. */
  kind: Kind;
  slot: SlotId;
  status: UploadStatus;
  error: string | null;
  /** Local preview (object URL) shown while uploading. */
  preview: string | null;
}
export type UploadAction =
  | { type: 'add'; uploads: Upload[] }
  | { type: 'succeed'; id: string }
  | { type: 'fail'; id: string; error: string }
  | { type: 'retry'; id: string }
  | { type: 'remove'; id: string }
  | { type: 'reset' };
export function uploadsReduce(s: readonly Upload[], a: UploadAction): Upload[] {
  switch (a.type) {
    case 'add': return [...s, ...a.uploads];
    case 'succeed': case 'remove': return s.filter(u => u.id !== a.id);
    case 'fail': return s.map(u => (u.id === a.id ? { ...u, status: 'failed', error: a.error } : u));
    case 'retry': return s.map(u => (u.id === a.id ? { ...u, status: 'uploading', error: null } : u));
    case 'reset': return [];
  }
}
/** Single slots receiving an upload count as full for the next paste ("连续两次粘贴不落同格"). */
export const pendingSlots = (s: readonly Upload[], kind: Kind): SlotId[] => s.filter(u => u.slot === 'stand' || u.kind === kind).map(u => u.slot);
export const isUploading = (s: readonly Upload[]) => s.some(u => u.status === 'uploading');
export const hasFailedUpload = (s: readonly Upload[]) => s.some(u => u.status === 'failed');
/** Uploads shown in a slot tile (single slots) or appended after the list (effect / extra). */
export const uploadsFor = (s: readonly Upload[], kind: Kind, slot: SlotId) => s.filter(u => u.slot === slot && (slot === 'stand' || u.kind === kind));
/** Queue limit: at most 20 images waiting (F-13). */
export const QUEUE_MAX = 20;
export const queueRoom = (s: readonly Upload[]) => Math.max(0, QUEUE_MAX - s.filter(u => u.status === 'uploading').length);

// ---- point ends (P3-T4) ----

export type PointField = 'name' | 'effect' | 'note';
const origField = (loc: Location | null, f: PointField) => (f === 'name' ? loc?.name ?? '' : (f === 'effect' ? loc?.effect : loc?.note) ?? '');
/** Value shown for a field of one end (edits applied). */
export function pointField(p: PointDraft, loc: Location | null, f: PointField): string {
  if (p.mode === 'none') return '';
  if (p.mode === 'new') return p[f];
  const e = p.edits?.[f];
  return e !== undefined ? e : origField(loc, f);
}
/** Sets one field; an existing point records it in `edits` only while it differs from the stored value. */
export function setPointField(p: PointDraft, loc: Location | null, f: PointField, value: string): PointDraft {
  if (p.mode === 'none') return p;
  if (p.mode === 'new') return { ...p, [f]: value };
  const edits: PointEdits = { ...(p.edits ?? {}) };
  if (value.trim() === origField(loc, f).trim()) delete edits[f]; else edits[f] = value;
  return { ...p, edits: Object.keys(edits).length ? edits : null };
}
export function pointStandImage(p: PointDraft, loc: Location | null): MediaRef | null {
  if (p.mode === 'none') return null;
  if (p.mode === 'new') return p.standImage;
  if (p.edits && 'standImage' in p.edits) return p.edits.standImage ?? null;
  return loc ? standImageOf(loc.attachments) : null;
}
export function setPointStandImage(p: PointDraft, loc: Location | null, media: MediaRef | null): PointDraft {
  if (p.mode === 'none') return p;
  if (p.mode === 'new') return { ...p, standImage: media };
  const edits: PointEdits = { ...(p.edits ?? {}) };
  const orig = loc ? standImageOf(loc.attachments) : null;
  const same = (orig && media ? orig.hash === media.hash && orig.ext === media.ext : orig === media);
  if (same) delete edits.standImage; else edits.standImage = media;
  return { ...p, edits: Object.keys(edits).length ? edits : null };
}
/** Which point fields an existing end changes, for the footer impact line (P3-T7). */
export type ChangedPart = 'name' | 'effect' | 'note' | 'standImage' | 'position';
export function changedParts(p: PointDraft): ChangedPart[] {
  if (p.mode !== 'existing' || !p.edits) return [];
  return (['name', 'effect', 'note', 'standImage', 'position'] as const).filter(k => k in p.edits!);
}
export interface ImpactInfo { role: 'stand' | 'land'; pointId: string; parts: ChangedPart[]; scope: 'shared' | 'independent' }
/** Ends with edits on an existing point; both ends on one point count once. */
export function impacts(d: LineupDraft): ImpactInfo[] {
  const out: ImpactInfo[] = [];
  for (const role of ['stand', 'land'] as const) {
    const p = d[role];
    if (p.mode !== 'existing') continue;
    const parts = changedParts(p);
    if (!parts.length) continue;
    const prev = out.find(x => x.pointId === p.pointId);
    if (prev) { prev.parts = [...new Set([...prev.parts, ...parts])]; continue; }
    out.push({ role, pointId: p.pointId, parts, scope: p.scope });
  }
  return out;
}

// ---- tabs scroll-spy (P3-T3) ----

/** Index of the last section whose title crossed `offset` px below the body's top. */
export function activeSection(tops: readonly number[], bodyTop: number, offset = 24): number {
  let idx = 0;
  tops.forEach((t, i) => { if (t - bodyTop <= offset) idx = i; });
  return idx;
}

/** Candidates ordered by usage count (desc), then name. */
export function byUsage(counts: ReadonlyMap<string, number>, names: Iterable<string>): string[] {
  const coll = new Intl.Collator('zh');
  return [...new Set(names)].sort((a, b) => (counts.get(b) ?? 0) - (counts.get(a) ?? 0) || coll.compare(a, b));
}

/** A-3-12 manual coordinates: "12.5" (percent of the map, 0..100) -> 0.125; anything else -> null. */
export function parsePercent(v: string): number | null {
  const n = Number(v.trim().replace('%', ''));
  return v.trim() !== '' && Number.isFinite(n) && n >= 0 && n <= 100 ? n / 100 : null;
}
/** Puts an end at typed coordinates: none -> a new point there; new -> moved; existing -> a position edit. */
export function manualPoint(p: PointDraft, c: { x: number; y: number }): PointDraft {
  if (p.mode === 'none') return { mode: 'new', name: '', x: c.x, y: c.y, effect: '', note: '', standImage: null };
  if (p.mode === 'new') return { ...p, x: c.x, y: c.y };
  return { ...p, edits: { ...(p.edits ?? {}), position: { x: c.x, y: c.y } } };
}
