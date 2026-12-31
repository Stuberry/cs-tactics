// P6-T1 / P6-T2 / P6-T3 pure logic for the library page and the startup page (G-20: no React, Node-runnable).
import type { LibraryPreferences } from '../../../src-tauri/bindings/LibraryPreferences';
import type { ImageImportMode } from '../../../src-tauri/bindings/ImageImportMode';
import type { Tag } from '../../../src-tauri/bindings/Tag';
import type { TagDimension } from '../../../src-tauri/bindings/TagDimension';
import type { GameMap } from '../../../src-tauri/bindings/GameMap';
import type { MediaRef } from '../../../src-tauri/bindings/MediaRef';
import type { BackgroundRelation } from '../../../src-tauri/bindings/BackgroundRelation';
import type { StartupStatus } from '../../../src-tauri/bindings/StartupStatus';
import type { WorkspaceView } from '../../../src-tauri/bindings/WorkspaceView';

// ---- sections (P6-T1) ----
export const SECTIONS = ['library', 'maps', 'tags', 'points', 'assets', 'backup', 'import', 'update', 'appearance', 'about'] as const;
export type LibrarySection = typeof SECTIONS[number];
export const isSection = (v: unknown): v is LibrarySection => typeof v === 'string' && (SECTIONS as readonly string[]).includes(v);


// ---- preferences (F-3, docs/kernel-image-import.md) ----
export const effectiveImageMode = (p: LibraryPreferences | null | undefined): ImageImportMode => (p?.imageImportMode === 'original' ? 'original' : 'webp');
/** Only the image mode changes; every other field is carried over. Switching back to default sends "webp" explicitly. */
export const withImageImportMode = (p: LibraryPreferences, mode: ImageImportMode): LibraryPreferences => ({ ...p, imageImportMode: mode });

// ---- tags (P6-T2) ----
export const TAG_GROUPS: readonly TagDimension[] = ['nature', 'area', 'technique', 'custom'];
const collate = new Intl.Collator('zh').compare;
/** Display order inside one group: numbered order first, then unnumbered, then name, then id. */
export function tagsOfGroup(tags: readonly Tag[], dim: TagDimension): Tag[] {
  return tags.filter(t => t.dimension === dim).sort((a, b) => {
    const oa = a.order ?? null, ob = b.order ?? null;
    if (oa !== null && ob !== null && oa !== ob) return oa - ob;
    if ((oa === null) !== (ob === null)) return oa === null ? 1 : -1;
    return collate(a.name, b.name) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  });
}
export const normalizeTagName = (s: string) => s.trim().replace(/\s+/g, ' ');
/** Same dimension, same trimmed name (case-insensitive) counts as a duplicate. */
export function isDuplicateTagName(tags: readonly Tag[], dim: TagDimension, name: string, exceptId: string | null = null): boolean {
  const n = normalizeTagName(name).toLocaleLowerCase();
  return tags.some(t => t.dimension === dim && t.id !== exceptId && normalizeTagName(t.name).toLocaleLowerCase() === n);
}
export type TagNameCheck = { ok: true; name: string } | { ok: false; reason: 'empty' | 'duplicate' | 'unchanged' };
export function checkTagName(tags: readonly Tag[], dim: TagDimension, raw: string, exceptId: string | null = null): TagNameCheck {
  const name = normalizeTagName(raw);
  if (!name) return { ok: false, reason: 'empty' };
  if (exceptId !== null && tags.find(t => t.id === exceptId)?.name === name) return { ok: false, reason: 'unchanged' };
  if (isDuplicateTagName(tags, dim, name, exceptId)) return { ok: false, reason: 'duplicate' };
  return { ok: true, name };
}
/** Usage across every loaded map: recipes, groups and point suggestions (the same references delete_tag looks at). */
export function tagUsage(views: readonly WorkspaceView[]): Map<string, number> {
  const out = new Map<string, number>();
  const add = (id: string) => out.set(id, (out.get(id) ?? 0) + 1);
  for (const v of views) {
    for (const r of v.recipes) for (const id of new Set(r.recipe.tags)) add(id);
    for (const g of v.groups) for (const id of new Set(g.tags)) add(id);
    for (const l of v.locations) for (const id of new Set(l.suggestedTechniqueTagIds ?? [])) add(id);
  }
  return out;
}
/** Move `fromId` to `toIndex` within its group; returns the edit_tag order writes needed (orders become 0..n-1). */
export function reorderPlan(group: readonly Tag[], fromId: string, toIndex: number): { id: string; order: number }[] {
  const from = group.findIndex(t => t.id === fromId);
  if (from < 0) return [];
  const list = [...group];
  const [moved] = list.splice(from, 1);
  list.splice(Math.max(0, Math.min(list.length, toIndex)), 0, moved!);
  return list.flatMap((t, i) => ((t.order ?? null) === i ? [] : [{ id: t.id, order: i }]));
}
export const nextOrder = (group: readonly Tag[]) => group.reduce((m, t) => Math.max(m, (t.order ?? -1) + 1), group.length);
/** Fixed swatches (stored as tag colour strings, so they are data, not CSS). */
export const TAG_COLORS = ['#e5484d', '#f76b15', '#ffc53d', '#46a758', '#12a594', '#0090ff', '#6e56cf', '#d6409f', '#8d8d8d'] as const;

// ---- points (P6-T2) ----
export type PointRow = { id: string; name: string; count: number; hasCoord: boolean };
export type PointFilter = { noLineups: boolean; noCoord: boolean };
export const DEFAULT_POINT_SORT: PointSort = { key: 'name', dir: 'asc' };
export type PointSort = { key: 'name' | 'count'; dir: 'asc' | 'desc' };
export function pointRows(view: WorkspaceView): PointRow[] {
  const refs = new Map(view.locationReferences.map(r => [r.locationId, new Set(r.references.map(x => x.recipeId)).size]));
  return view.locations.map(l => ({ id: l.id, name: l.name, count: refs.get(l.id) ?? 0, hasCoord: !!l.coordinate }));
}
export const filterPoints = (rows: readonly PointRow[], f: PointFilter) => rows.filter(r => (!f.noLineups || r.count === 0) && (!f.noCoord || !r.hasCoord));
export function sortPoints(rows: readonly PointRow[], s: PointSort): PointRow[] {
  const sign = s.dir === 'asc' ? 1 : -1;
  return [...rows].sort((a, b) => sign * (s.key === 'count' ? a.count - b.count : 0) || sign * collate(a.name, b.name) || (a.id < b.id ? -1 : 1));
}
export const toggleSort = (s: PointSort, key: PointSort['key']): PointSort => (s.key === key ? { key, dir: s.dir === 'asc' ? 'desc' : 'asc' } : { key, dir: key === 'count' ? 'desc' : 'asc' });

// ---- maps (P6-T2) ----
/** Positive finite reference dimension, or null when the text is blank. `undefined` = invalid. */
export function parseDimension(text: string): number | null | undefined {
  const t = text.trim();
  if (!t) return null;
  const n = Number(t);
  return Number.isFinite(n) && n > 0 ? n : undefined;
}
export type MapDraft = { name: string; background: MediaRef | null; width: string; height: string };
export type MapDraftCheck = { ok: true } | { ok: false; reason: 'name' | 'size' };
export function checkMapDraft(d: MapDraft): MapDraftCheck {
  if (!d.name.trim()) return { ok: false, reason: 'name' };
  if (parseDimension(d.width) === undefined || parseDimension(d.height) === undefined) return { ok: false, reason: 'size' };
  return { ok: true };
}
/** Reference size defaults to the base image's pixel size. */
export const sizeFromImage = (m: MediaRef | null) => ({ width: m ? String(m.w) : '', height: m ? String(m.h) : '' });
export function newMapFromDraft(d: MapDraft, id: string, referenceId: string): GameMap {
  return { id, name: d.name.trim(), referenceId, background: d.background, referenceWidth: parseDimension(d.width) ?? null, referenceHeight: parseDimension(d.height) ?? null };
}
/** Readable reference IDs (the top bar shows them as the map's English name): `<stem>-<6 hex>`. */
export function freshReferenceId(base: string, rand: string): string {
  const stem = base.replace(/-[0-9a-f]{6}$/i, '').replace(/^[0-9a-f]{8}-[0-9a-f-]{27}$/i, '') || 'map';
  return `${stem}-${rand.replace(/[^0-9a-f]/gi, '').slice(0, 6).toLowerCase()}`;
}
/** The base-image question: "same framing" → sameReference; "not the same" → newReference; no new image → unchanged. */
export type FramingAnswer = 'same' | 'different';
export function backgroundRelation(imageChanged: boolean, answer: FramingAnswer | null): BackgroundRelation | null {
  if (!imageChanged) return 'unchanged';
  if (answer === 'same') return 'sameReference';
  if (answer === 'different') return 'newReference';
  return null;
}
const sameMedia = (a: MediaRef | null, b: MediaRef | null) => (a === null || b === null ? a === b : a.hash === b.hash && a.ext === b.ext);
/** The edited map for edit_map; a new reference gets the caller's fresh reference ID (fixed with the draft, G-21). */
export function editedMap(old: GameMap, next: { name: string; background: MediaRef | null; width: number | null; height: number | null }, answer: FramingAnswer | null, freshReferenceId: string):
  { map: GameMap; relation: BackgroundRelation } | null {
  const relation = backgroundRelation(!sameMedia(old.background, next.background), answer);
  if (!relation) return null;
  return { relation, map: { ...old, name: next.name.trim() || old.name, background: next.background,
    referenceId: relation === 'newReference' ? freshReferenceId : old.referenceId, referenceWidth: next.width, referenceHeight: next.height } };
}

// ---- startup (P6-T3) ----
export type StartupView =
  | { kind: 'checking' }
  | { kind: 'ready' }
  | { kind: 'first' }
  | { kind: 'broken'; path: string | null; error: string }
  | { kind: 'warning'; path: string | null; warning: string };
/** `dismissedWarning`: the user chose to continue past a warning. */
export function startupView(s: StartupStatus | null, dismissedWarning = false): StartupView {
  if (!s) return { kind: 'checking' };
  if (s.ready) return s.warning && !dismissedWarning ? { kind: 'warning', path: s.path, warning: s.warning } : { kind: 'ready' };
  if (!s.path && !s.error) return { kind: 'first' };
  if (!s.path) return { kind: 'first' };
  return { kind: 'broken', path: s.path, error: s.error ?? '' };
}

/** Startup error text from the host is raw (English, sometimes "CODE: message"); only a leading code is used, the rest stays in details. */
export function startupErrorCode(raw: string): string | null {
  const m = /^([A-Z][A-Z_]+):/.exec(raw.trim());
  return m ? m[1]! : null;
}

export const RELEASES_URL = 'https://github.com/Stuberry/cs-tactics/releases';
