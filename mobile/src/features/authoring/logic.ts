// 03 P3-T14 / P3-T15: copy, delete, move and inline-edit decisions. Pure (G-20): builds kernel inputs, never calls them.
import type { CloneLocations } from '../../../src-tauri/bindings/CloneLocations';
import type { EditRecipeInput } from '../../../src-tauri/bindings/EditRecipeInput';
import type { EditLocationInput } from '../../../src-tauri/bindings/EditLocationInput';
import type { EditGroupInput } from '../../../src-tauri/bindings/EditGroupInput';
import type { LocationPatch } from '../../../src-tauri/bindings/LocationPatch';
import type { LocationIntents } from '../../../src-tauri/bindings/LocationIntents';
import type { RecipePatch } from '../../../src-tauri/bindings/RecipePatch';
import type { GroupPatch } from '../../../src-tauri/bindings/GroupPatch';
import type { Recipe } from '../../../src-tauri/bindings/Recipe';
import type { Location } from '../../../src-tauri/bindings/Location';
import type { Coordinate } from '../../../src-tauri/bindings/Coordinate';
import type { Attachment } from '../../../src-tauri/bindings/Attachment';
import type { MediaRef } from '../../../src-tauri/bindings/MediaRef';
import type { WorkspaceView } from '../../../src-tauri/bindings/WorkspaceView';
import { parseSteps } from '../lineup/logic';
import { parseClock } from '../lineup/video';

const set = <T,>(value: T) => ({ op: 'set' as const, value });
const clear = { op: 'clear' as const };
const keepBoth: LocationIntents = { stand: { mode: 'keep' }, land: { mode: 'keep' } };

// ---- copy ----

/** P3-T14: the copy's title = the original plus the auto-title duplicate number (` 1`..` 99`). */
export function copyTitle(title: string, taken: readonly string[]): string {
  const base = title.trim();
  const used = new Set(taken.map(t => t.trim()));
  for (let i = 1; i <= 99; i++) { const c = `${base} ${i}`; if (!used.has(c)) return c; }
  return base;
}
export type CopyStrategy = 'shared' | 'independent';
/** Independent: one new id per referenced point; a point used at both ends gets one id. */
export function cloneLocations(strategy: CopyStrategy, r: Pick<Recipe, 'standLocationId' | 'landLocationId'>, uuid: () => string): CloneLocations {
  if (strategy === 'shared') return { mode: 'shared' };
  const ids = [...new Set([r.standLocationId, r.landLocationId].filter((x): x is string => !!x))];
  return { mode: 'independent', mapping: ids.map(sourceLocationId => ({ sourceLocationId, newLocationId: uuid() })) };
}

// ---- delete ----

/** Points the recipe references that no other recipe references (left behind after deleting it). */
export function orphansAfterDelete(view: WorkspaceView, recipeId: string): Location[] {
  const r = view.recipes.find(x => x.recipe.id === recipeId)?.recipe;
  if (!r) return [];
  const ids = [...new Set([r.standLocationId, r.landLocationId].filter((x): x is string => !!x))];
  return ids.filter(id => !view.recipes.some(o => o.recipe.id !== recipeId && (o.recipe.standLocationId === id || o.recipe.landLocationId === id)))
    .map(id => view.locations.find(l => l.id === id)).filter((l): l is Location => !!l);
}
export const groupsOf = (view: WorkspaceView, recipeId: string) =>
  view.groups.filter(g => g.members.some(m => m.target.type === 'recipe' && m.target.id === recipeId));

// ---- move (drag) ----

export type MoveDecision = { type: 'direct' } | { type: 'ask'; count: number; canSolo: boolean };
/** P3-T14 step 2: 0/1 affected -> save directly; ≥ 2 -> ask. "只移动当前这颗" needs a selected lineup that uses the point. */
export function moveDecision(affected: readonly string[], selected: Pick<Recipe, 'id' | 'standLocationId' | 'landLocationId'> | null, pointId: string): MoveDecision {
  const n = new Set(affected).size;
  if (n <= 1) return { type: 'direct' };
  const canSolo = !!selected && (selected.standLocationId === pointId || selected.landLocationId === pointId);
  return { type: 'ask', count: n, canSolo };
}
export const positionPatch = (c: Coordinate): LocationPatch => ({ position: { mode: 'complete', coordinate: { x: c.x, y: c.y } } });
/** Single-point placement (P6-T2 去地图上定位): a click inside the map image places; outside does nothing. No snapping. */
export const placeable = (c: { x: number; y: number }): boolean => Number.isFinite(c.x) && Number.isFinite(c.y) && c.x >= 0 && c.x <= 1 && c.y >= 0 && c.y <= 1;
export const moveInput = (pointId: string, c: Coordinate, revision: number, now: number): EditLocationInput =>
  ({ expectedRevision: revision, locationId: pointId, patch: positionPatch(c), updatedAt: now });

/** Point-scoped change made only for this recipe: one end makeIndependent, the other (same point) rebinds to the copy. */
export function independentIntents(r: Pick<Recipe, 'standLocationId' | 'landLocationId'>, pointId: string, newId: string, patch: LocationPatch, prefer: 'stand' | 'land' = 'stand'): LocationIntents {
  const s = r.standLocationId === pointId, l = r.landLocationId === pointId;
  const mk = { mode: 'makeIndependent' as const, locationId: pointId, newLocationId: newId, patch };
  if (s && l) return prefer === 'land' ? { stand: { mode: 'rebind', locationId: newId }, land: mk } : { stand: mk, land: { mode: 'rebind', locationId: newId } };
  if (s) return { stand: mk, land: { mode: 'keep' } };
  if (l) return { stand: { mode: 'keep' }, land: mk };
  return keepBoth;
}
export const soloMoveInput = (r: Recipe, pointId: string, c: Coordinate, newId: string, revision: number, now: number): EditRecipeInput =>
  ({ expectedRevision: revision, recipeId: r.id, patch: {}, locations: independentIntents(r, pointId, newId, positionPatch(c)), updatedAt: now });

/** B08: dragging the aim marker only changes aim.coordinate (every other aim field kept). */
export function aimMoveInput(r: Recipe, c: Coordinate, revision: number, now: number): EditRecipeInput {
  const aim = r.aim ? structuredClone(r.aim) : { coordinate: null };
  aim.coordinate = { x: c.x, y: c.y };
  delete aim.incompleteCoordinate;
  return { expectedRevision: revision, recipeId: r.id, patch: { aim: set(aim) }, locations: keepBoth, updatedAt: now };
}

// ---- inline edit (P3-T15) ----

export type RecipeField = 'title' | 'effects' | 'techniqueDetail' | 'notes' | 'source' | 'videoStart' | `step:${number}` | `stepInsert:${number}`;
export type PointField = 'name' | 'effect' | 'note';
/** `memberNote:i` = the note (成员用途) of the member at stored position i. */
export type GroupField = 'name' | 'brief' | `memberNote:${number}`;
export type InlineRef =
  | { type: 'lineup'; id: string; field: RecipeField }
  | { type: 'point'; id: string; field: PointField; /** Lineup card the edit started from (enables "只改这一颗"). */ from: string | null }
  | { type: 'group'; id: string; field: GroupField };

export const inlineKey = (r: InlineRef) => `${r.type}:${r.id}:${r.field}${r.type === 'point' && r.from ? `@${r.from}` : ''}`;
export const isMultiline = (r: InlineRef) => r.type === 'lineup' && (r.field === 'notes' || r.field === 'techniqueDetail');
export const EFFECT_SPLIT = /[、,，]/;

/** Value shown in the input (as stored now). */
export function currentValue(view: WorkspaceView, r: InlineRef): string | null {
  if (r.type === 'point') { const l = view.locations.find(x => x.id === r.id); return l ? (r.field === 'name' ? l.name : l[r.field] ?? '') : null; }
  if (r.type === 'group') { const g = view.groups.find(x => x.id === r.id); if (!g) return null; if (r.field === 'name') return g.name; if (r.field === 'brief') return g.brief ?? ''; const m = g.members[Number(r.field.slice(11))]; return m ? m.note ?? '' : null; }
  const rv = view.recipes.find(x => x.recipe.id === r.id);
  if (!rv) return null;
  const rec = rv.recipe, f = r.field;
  if (f === 'title') return rec.title;
  if (f === 'effects') return (rec.effects ?? []).join('、');
  if (f === 'techniqueDetail') return rec.techniqueDetail ?? '';
  if (f === 'notes' || f === 'source') return rec[f] ?? '';
  if (f === 'videoStart') return rec.video?.start != null ? String(rec.video.start) : '';
  if (f.startsWith('stepInsert:')) return '';
  return parseSteps(rec.text)[Number(f.slice(5))] ?? '';
}

/** Places sharing a point with others: how many OTHER recipes use it. */
export function sharedOthers(view: WorkspaceView, pointId: string, self: string | null): number {
  return view.recipes.filter(x => x.recipe.id !== self && (x.recipe.standLocationId === pointId || x.recipe.landLocationId === pointId)).length;
}

export type InlineCommand =
  | { type: 'editRecipe'; input: EditRecipeInput }
  | { type: 'editLocation'; input: EditLocationInput }
  | { type: 'editGroup'; input: EditGroupInput };
export interface InlineCtx { revision: number; now: number; uuid(): string; independent: boolean }
export type InlineBuild = { ok: true; command: InlineCommand | null } | { ok: false; reason: 'badTime' | 'missing' };

const textOp = (v: string) => (v.trim() ? set(v.trim()) : clear);

/** The command for an inline edit, or `command: null` when the value did not change (rule 3: no request). */
export function inlineCommand(view: WorkspaceView, r: InlineRef, value: string, ctx: InlineCtx): InlineBuild {
  const before = currentValue(view, r);
  if (before === null) return { ok: false, reason: 'missing' };
  const v = value.trim();
  if (v === before.trim() && !(r.type === 'lineup' && r.field.startsWith('stepInsert:'))) return { ok: true, command: null };
  if (r.type === 'point') {
    const patch: LocationPatch = r.field === 'name' ? { name: set(v) } : { [r.field]: textOp(v) };
    const rv = r.from ? view.recipes.find(x => x.recipe.id === r.from)?.recipe : null;
    if (ctx.independent && rv) {
      return { ok: true, command: { type: 'editRecipe', input: { expectedRevision: ctx.revision, recipeId: rv.id, patch: {}, locations: independentIntents(rv, r.id, ctx.uuid(), patch), updatedAt: ctx.now } } };
    }
    return { ok: true, command: { type: 'editLocation', input: { expectedRevision: ctx.revision, locationId: r.id, patch, updatedAt: ctx.now } } };
  }
  if (r.type === 'group') {
    // A member note is part of `members`, which the kernel only replaces as a whole (P4-T3 rule 3).
    const at = r.field.startsWith('memberNote:') ? Number(r.field.slice(11)) : -1;
    const patch: GroupPatch = r.field === 'name' ? { name: set(v) } : r.field === 'brief' ? { brief: textOp(v) }
      : { members: set(view.groups.find(x => x.id === r.id)!.members.map((m, i) => (i === at ? { ...m, note: v || null } : m))) };
    return { ok: true, command: { type: 'editGroup', input: { expectedRevision: ctx.revision, groupId: r.id, patch, updatedAt: ctx.now } } };
  }
  const rec = view.recipes.find(x => x.recipe.id === r.id)!.recipe;
  const f = r.field;
  let patch: RecipePatch;
  if (f === 'title') patch = { title: set(v) };
  else if (f === 'effects') patch = { effects: set(v.split(EFFECT_SPLIT).map(s => s.trim()).filter(Boolean)) };
  else if (f === 'techniqueDetail' || f === 'notes' || f === 'source') patch = { [f]: textOp(v) };
  else if (f === 'videoStart') {
    if (!rec.video) return { ok: false, reason: 'missing' };
    const start = v ? parseClock(v) : null;
    if (v && (start === null || !Number.isFinite(start) || start < 0)) return { ok: false, reason: 'badTime' };
    if (start === rec.video.start) return { ok: true, command: null };
    patch = { video: set({ ...rec.video, start }) };
  } else {
    // "怎么扔": only this line changes; the whole text is reassembled (one step per line).
    const steps = parseSteps(rec.text);
    const insert = f.startsWith('stepInsert:');
    const i = Number(f.slice(insert ? 11 : 5));
    if (insert) { if (!v) return { ok: true, command: null }; steps.splice(i, 0, v); }
    else if (v) steps[i] = v; else steps.splice(i, 1);
    patch = { text: steps.length ? set(steps.join('\n')) : clear };
  }
  return { ok: true, command: { type: 'editRecipe', input: { expectedRevision: ctx.revision, recipeId: rec.id, patch, locations: keepBoth, updatedAt: ctx.now } } };
}

// ---- inline image (P3-T15 "任意一张图片": 替换 / 粘贴 / 清除) ----

export interface InlineImageRef { lineupId: string; owner: 'lineup' | 'standPoint' | 'aimImage'; purpose: string; media: MediaRef }
const sameMedia = (a: MediaRef, b: MediaRef) => a.hash === b.hash && a.ext === b.ext;
/** Replace (`next` = media) or clear (`next` = null) one image in the attachment array it lives in; other entries keep order, purpose and label. */
export function inlineImageCommand(view: WorkspaceView, ref: InlineImageRef, next: MediaRef | null, ctx: { revision: number; now: number }): InlineCommand | null {
  const r = view.recipes.find(x => x.recipe.id === ref.lineupId)?.recipe;
  if (!r) return null;
  const swap = (list: readonly Attachment[]): Attachment[] | null => {
    const i = list.findIndex(a => a.purpose === ref.purpose && sameMedia(a.media, ref.media));
    if (i < 0) return null;
    return next ? list.map((a, j) => (j === i ? { ...a, media: next } : a)) : list.filter((_, j) => j !== i);
  };
  if (ref.owner === 'aimImage') {
    if (!r.aim) return null;
    const aim = { ...r.aim, image: next };
    return { type: 'editRecipe', input: { expectedRevision: ctx.revision, recipeId: r.id, patch: { aim: set(aim) }, locations: keepBoth, updatedAt: ctx.now } };
  }
  if (ref.owner === 'standPoint') {
    const loc = view.locations.find(l => l.id === r.standLocationId);
    const list = loc ? swap(loc.attachments) : null;
    if (!loc || !list) return null;
    return { type: 'editLocation', input: { expectedRevision: ctx.revision, locationId: loc.id, patch: { attachments: set(list) }, updatedAt: ctx.now } };
  }
  const list = swap(r.attachments);
  if (!list) return null;
  return { type: 'editRecipe', input: { expectedRevision: ctx.revision, recipeId: r.id, patch: { attachments: set(list) }, locations: keepBoth, updatedAt: ctx.now } };
}
