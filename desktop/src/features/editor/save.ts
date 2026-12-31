// 03 P3-T11: the stepwise save pipeline (K-4: this IS the final form). Pure planning + a runner with the kernel injected.
// IDs and timestamps are fixed once per draft (G-21); a retry replays the remaining commands with the same inputs.
import type { Kernel } from '../../kernel/client';
import type { KernelError } from '../../kernel/errors';
import { toKernelError } from '../../kernel/errors';
import { runWrite } from '../../kernel/writeLock';
import type { Recipe } from '../../../src-tauri/bindings/Recipe';
import type { Location } from '../../../src-tauri/bindings/Location';
import type { Aim } from '../../../src-tauri/bindings/Aim';
import type { VideoRef } from '../../../src-tauri/bindings/VideoRef';
import type { FieldOp } from '../../../src-tauri/bindings/FieldOp';
import type { RecipePatch } from '../../../src-tauri/bindings/RecipePatch';
import type { LocationPatch } from '../../../src-tauri/bindings/LocationPatch';
import type { LocationIntent } from '../../../src-tauri/bindings/LocationIntent';
import type { NewLocation } from '../../../src-tauri/bindings/NewLocation';
import type { GroupMember } from '../../../src-tauri/bindings/GroupMember';
import type { MutationResult } from '../../../src-tauri/bindings/MutationResult';
import type { CreateTechniqueTagInput } from '../../../src-tauri/bindings/CreateTechniqueTagInput';
import type { EditLocationInput } from '../../../src-tauri/bindings/EditLocationInput';
import type { CreateRecipesInput } from '../../../src-tauri/bindings/CreateRecipesInput';
import type { EditRecipeInput } from '../../../src-tauri/bindings/EditRecipeInput';
import type { CreateGroupInput } from '../../../src-tauri/bindings/CreateGroupInput';
import type { EditGroupInput } from '../../../src-tauri/bindings/EditGroupInput';
import type { WorkspaceView } from '../../../src-tauri/bindings/WorkspaceView';
import {
  type EditorModel, type LineupDraft, type PointDraft, type PointEdits, type DraftIds, type KindSet,
  finalTitles, isPendingTechnique, pendingTechniqueName, kindSet, sideOf, draftFields,
} from './draft';
import { applyImages, attachmentsForNew, applyStandImage, standImageOf, sameMedia } from './slots';
import { videoIssues } from '../lineup/video';

export interface IdGen { uuid(): string; now(): number }
export const defaultGen: IdGen = { uuid: () => crypto.randomUUID(), now: () => Date.now() };

type NoRev<T> = Omit<T, 'expectedRevision'>;
export type SaveCommand =
  | { type: 'createTechniqueTag'; label: string; input: NoRev<CreateTechniqueTagInput> }
  | { type: 'editLocation'; label: string; stage: 'beforeMain' | 'afterMain'; input: NoRev<EditLocationInput> }
  | { type: 'createRecipes'; label: string; input: NoRev<CreateRecipesInput> }
  | { type: 'editRecipe'; label: string; input: NoRev<EditRecipeInput> }
  | { type: 'createGroup'; label: string; input: NoRev<CreateGroupInput> }
  | { type: 'editGroup'; label: string; input: NoRev<EditGroupInput> };
export interface SavePlan {
  mode: 'new' | 'edit';
  baseRevision: number;
  ids: DraftIds;
  commands: SaveCommand[];
  /** Index of create_recipes / edit_recipe; -1 when an edit sends no edit_recipe (group membership only). */
  mainIndex: number;
  lineupIds: string[];
}

export const LIMITS = { title: 80, text: 4000, detail: 200, notes: 2000, source: 200, pointNote: 200 } as const;
export type DraftIssue =
  | { key: 'side' } | { key: 'kinds' } | { key: 'position'; role: 'stand' | 'land' }
  | { key: 'video'; issue: string } | { key: 'tooLong'; field: keyof typeof LIMITS } | { key: 'pointConflict'; fields: string[] };
export type BuildResult = { ok: true; plan: SavePlan; draft: LineupDraft } | { ok: false; issues: DraftIssue[] };

// ---- ids (G-21) ----

const pendingNames = (d: LineupDraft) => [...new Set(d.kinds.flatMap(k => kindSet(d, k).techniqueIds).filter(isPendingTechnique).map(pendingTechniqueName))];
/** Fills `ids` once; an already-assigned draft is returned unchanged, so a retry reuses everything. */
export function assignIds(d: LineupDraft, gen: IdGen = defaultGen): LineupDraft {
  if (d.ids) {
    // New pending items can only appear before the first successful step (the draft is frozen after it).
    const ids = structuredClone(d.ids);
    for (const k of d.kinds) ids.lineup[k] ??= gen.uuid();
    for (const n of pendingNames(d)) ids.techniques[n] ??= gen.uuid();
    for (const g of d.pendingGroups) ids.groups[g.key] ??= gen.uuid();
    return { ...d, ids };
  }
  const ids: DraftIds = { lineup: {}, stand: gen.uuid(), land: gen.uuid(), techniques: {}, groups: {}, now: gen.now() };
  if (d.origin.kind === 'edit') ids.lineup[d.kinds[0]!] = d.origin.lineupId;
  else for (const k of d.kinds) ids.lineup[k] = gen.uuid();
  for (const n of pendingNames(d)) ids.techniques[n] = gen.uuid();
  for (const g of d.pendingGroups) ids.groups[g.key] = gen.uuid();
  return { ...d, ids };
}

// ---- validation (step 2) ----

export function validateDraft(d: LineupDraft): DraftIssue[] {
  const out: DraftIssue[] = [];
  if (!sideOf(d)) out.push({ key: 'side' });
  if (!d.kinds.length) out.push({ key: 'kinds' });
  for (const role of ['stand', 'land'] as const) { const p = d[role]; if (p.mode === 'new' && (p.x === null || p.y === null)) out.push({ key: 'position', role }); }
  if (d.video) for (const issue of videoIssues({ kind: d.video.kind, url: d.video.kind === 'url' ? d.video.url : '', start: d.video.start, end: d.video.end })) out.push({ key: 'video', issue });
  const len: [keyof typeof LIMITS, string][] = [['title', d.title], ['text', d.text], ['detail', d.detail], ['notes', d.notes], ['source', d.source]];
  for (const role of ['stand', 'land'] as const) { const p = d[role]; const n = p.mode === 'new' ? p.note : p.mode === 'existing' ? p.edits?.note ?? '' : ''; len.push(['pointNote', n]); }
  for (const [field, v] of len) if (v.trim().length > LIMITS[field]) out.push({ key: 'tooLong', field });
  const c = samePointConflict(d);
  if (c.length) out.push({ key: 'pointConflict', fields: c });
  return out;
}

// ---- point helpers ----

const set = <T,>(value: T): FieldOp<T> => ({ op: 'set', value });
const clear = { op: 'clear' } as const;
const nul = (s: string) => (s.trim() ? s.trim() : null);
const textOp = (draftValue: string, orig: string | null | undefined): FieldOp<string> | undefined =>
  draftValue.trim() === (orig ?? '').trim() ? undefined : draftValue.trim() ? set(draftValue.trim()) : clear;

/** Only fields that differ from the location as read. An empty patch means "no change". */
export function pointPatch(loc: Location, e: PointEdits | null): LocationPatch {
  const p: LocationPatch = {};
  if (!e) return p;
  if (e.name !== undefined && e.name.trim() !== loc.name) p.name = set(e.name.trim());
  if (e.effect !== undefined) { const op = textOp(e.effect, loc.effect); if (op) p.effect = op; }
  if (e.note !== undefined) { const op = textOp(e.note, loc.note); if (op) p.note = op; }
  if (e.position && (!loc.coordinate || loc.coordinate.x !== e.position.x || loc.coordinate.y !== e.position.y)) p.position = { mode: 'complete', coordinate: { ...e.position } };
  if (e.standImage !== undefined && !sameMedia(standImageOf(loc.attachments), e.standImage)) p.attachments = set(applyStandImage(loc.attachments, e.standImage));
  return p;
}
const isEmpty = (p: object) => Object.keys(p).length === 0;
/** Independent copy: the target's content plus the edits; the target itself is not touched. */
function copiedLocation(loc: Location, e: PointEdits | null, id: string, now: number): Location {
  const l: Location = { ...structuredClone(loc), id, createdAt: now, updatedAt: now };
  const p = pointPatch(loc, e);
  if (p.name?.op === 'set') l.name = p.name.value;
  if (p.effect) l.effect = p.effect.op === 'set' ? p.effect.value : null;
  if (p.note) l.note = p.note.op === 'set' ? p.note.value : null;
  if (p.position?.mode === 'complete') { l.coordinate = p.position.coordinate; delete l.incompleteCoordinate; }
  if (p.attachments?.op === 'set') l.attachments = p.attachments.value;
  return l;
}
function freshLocation(p: Extract<PointDraft, { mode: 'new' }>, id: string, mapId: string, now: number): Location {
  return {
    id, mapId, name: p.name.trim(), coordinate: p.x !== null && p.y !== null ? { x: p.x, y: p.y } : null,
    note: nul(p.note), effect: nul(p.effect), attachments: p.standImage ? [{ media: p.standImage, purpose: 'stand', label: null }] : [],
    createdAt: now, updatedAt: now,
  };
}
const toNewLocation = (l: Location): NewLocation => ({
  id: l.id, name: l.name, coordinate: l.coordinate, ...(l.incompleteCoordinate !== undefined ? { incompleteCoordinate: l.incompleteCoordinate } : {}),
  note: l.note, effect: l.effect, attachments: l.attachments,
});
const findLoc = (view: WorkspaceView, id: string) => view.locations.find(l => l.id === id) ?? null;

/** Both ends on one point: their edits are merged; a field given two different values is a conflict (P3-T11). */
export function samePointConflict(d: LineupDraft): string[] {
  const s = d.stand, l = d.land;
  if (s.mode !== 'existing' || l.mode !== 'existing' || s.pointId !== l.pointId || !s.edits || !l.edits) return [];
  const out: string[] = [];
  for (const k of Object.keys(s.edits) as (keyof PointEdits)[]) if (k in l.edits && JSON.stringify(s.edits[k]) !== JSON.stringify(l.edits[k])) out.push(k);
  if (s.scope !== l.scope) out.push('scope');
  return out;
}
function mergedEdits(a: Extract<PointDraft, { mode: 'existing' }>, b: Extract<PointDraft, { mode: 'existing' }>) {
  const edits = a.edits || b.edits ? { ...(b.edits ?? {}), ...(a.edits ?? {}) } : null;
  const scope = a.edits ? a.scope : b.edits ? b.scope : a.scope;
  return { edits, scope };
}

// ---- plan ----

export function buildSavePlan(draft0: LineupDraft, model: EditorModel, gen: IdGen = defaultGen): BuildResult {
  const issues = validateDraft(draft0);
  if (issues.length) return { ok: false, issues };
  const draft = assignIds(draft0, gen);
  const ids = draft.ids!;
  const commands: SaveCommand[] = [];
  for (const name of pendingNames(draft)) commands.push({ type: 'createTechniqueTag', label: name, input: { id: ids.techniques[name]!, name } });
  const plan = draft.origin.kind === 'new' ? planNew(draft, model, ids, commands) : planEdit(draft, model, ids, commands);
  return { ok: true, plan, draft };
}

const techIds = (d: LineupDraft, s: KindSet, ids: DraftIds) => s.techniqueIds.map(t => (isPendingTechnique(t) ? ids.techniques[pendingTechniqueName(t)]! : t));
const uniq = <T,>(xs: T[]) => [...new Set(xs)];
function videoValue(d: LineupDraft, orig: VideoRef | null): VideoRef | null {
  if (!d.video) return null;
  const v: VideoRef = orig ? { ...orig } : { kind: d.video.kind, url: null, file: null, start: null, end: null, title: null };
  v.kind = d.video.kind;
  if (d.video.kind === 'url') v.url = nul(d.video.url); else v.file = nul(d.video.file);
  v.start = d.video.start; v.end = d.video.end;
  return v;
}
function groupCommands(d: LineupDraft, view: WorkspaceView, ids: DraftIds, lineupIds: string[], removeFrom: string[], commands: SaveCommand[]) {
  const side = sideOf(d)!;
  for (const g of d.pendingGroups) commands.push({ type: 'createGroup', label: g.name, input: {
    id: ids.groups[g.key]!, mapId: view.map.id, kind: g.kind, name: g.name.trim(), side, brief: null,
    members: lineupIds.map((id, i) => ({ target: { type: 'recipe', id }, order: i, label: null, note: null })), createdAt: ids.now,
  } });
  for (const gid of d.groupIds) {
    const g = view.groups.find(x => x.id === gid);
    if (!g) continue;
    const missing = lineupIds.filter(id => !g.members.some(m => m.target.type === 'recipe' && m.target.id === id));
    if (!missing.length) continue;
    const max = g.members.reduce((a, m) => Math.max(a, m.order), -1);
    const members: GroupMember[] = [...g.members, ...missing.map((id, i) => ({ target: { type: 'recipe' as const, id }, order: max + 1 + i, label: null, note: null }))];
    commands.push({ type: 'editGroup', label: g.name, input: { groupId: g.id, patch: { members: set(members) }, updatedAt: ids.now } });
  }
  for (const gid of removeFrom) {
    const g = view.groups.find(x => x.id === gid);
    if (!g) continue;
    const members = g.members.filter(m => !(m.target.type === 'recipe' && lineupIds.includes(m.target.id)));
    commands.push({ type: 'editGroup', label: g.name, input: { groupId: g.id, patch: { members: set(members) }, updatedAt: ids.now } });
  }
}

function planNew(d: LineupDraft, model: EditorModel, ids: DraftIds, commands: SaveCommand[]): SavePlan {
  const view = model.view, mapId = view.map.id, now = ids.now;
  const locations: Location[] = [];
  const resolved: { stand: string | null; land: string | null } = { stand: null, land: null };
  const resolve = (role: 'stand' | 'land', p: PointDraft, edits: PointEdits | null, scope: 'shared' | 'independent') => {
    if (p.mode === 'none') return null;
    if (p.mode === 'new') { const l = freshLocation(p, ids[role]!, mapId, now); locations.push(l); return l.id; }
    const loc = findLoc(view, p.pointId);
    if (!loc) return p.pointId;
    const patch = pointPatch(loc, edits);
    if (isEmpty(patch)) return loc.id;
    // create_recipes cannot edit an existing point: shared edits go first, independent ones become a new point.
    if (scope === 'shared') { commands.push({ type: 'editLocation', label: loc.name, stage: 'beforeMain', input: { locationId: loc.id, patch, updatedAt: now } }); return loc.id; }
    const l = copiedLocation(loc, edits, ids[role]!, now); locations.push(l); return l.id;
  };
  const s = d.stand, l = d.land;
  if (s.mode === 'existing' && l.mode === 'existing' && s.pointId === l.pointId) {
    const m = mergedEdits(s, l);
    resolved.stand = resolved.land = resolve('stand', s, m.edits, m.scope);
  } else {
    resolved.stand = resolve('stand', s, s.mode === 'existing' ? s.edits : null, s.mode === 'existing' ? s.scope : 'shared');
    resolved.land = resolve('land', l, l.mode === 'existing' ? l.edits : null, l.mode === 'existing' ? l.scope : 'shared');
  }
  const titles = finalTitles(d, model);
  const side = sideOf(d)!;
  const aim: Aim | null = d.aim && (d.aim.text.trim() || d.aim.coordinate) ? { text: nul(d.aim.text), coordinate: d.aim.coordinate } : null;
  const recipes: Recipe[] = d.kinds.map(k => {
    const ks = kindSet(d, k);
    const effects = ks.effects.map(e => e.trim()).filter(Boolean);
    const r: Recipe = {
      id: ids.lineup[k]!, mapId, title: titles[k] ?? '', kind: k, side, standLocationId: resolved.stand, landLocationId: resolved.land,
      technique: [], aim: aim ? structuredClone(aim) : null, effect: null, text: nul(d.text), notes: nul(d.notes), source: nul(d.source),
      video: videoValue(d, null), attachments: attachmentsForNew(ks.images), tags: uniq([...d.tagIds, ...techIds(d, ks, ids)]), status: d.status,
      createdAt: now, updatedAt: now,
    };
    if (d.detail.trim()) r.techniqueDetail = d.detail.trim();
    if (effects.length) r.effects = effects;
    return r;
  });
  const mainIndex = commands.length;
  commands.push({ type: 'createRecipes', label: recipes[0]?.title ?? '', input: { locations, recipes } });
  const lineupIds = recipes.map(r => r.id);
  groupCommands(d, view, ids, lineupIds, [], commands);
  return { mode: 'new', baseRevision: model.revision, ids, commands, mainIndex, lineupIds };
}

type Role = 'stand' | 'land';
function planEdit(d: LineupDraft, model: EditorModel, ids: DraftIds, commands: SaveCommand[]): SavePlan {
  if (d.origin.kind !== 'edit') throw new Error('planEdit needs an edit draft');
  const view = model.view, now = ids.now;
  const orig = d.origin.original.recipe;
  const original: Record<Role, string | null> = { stand: orig.standLocationId, land: orig.landLocationId };
  const intents: Record<Role, LocationIntent> = { stand: { mode: 'keep' }, land: { mode: 'keep' } };
  const post: SaveCommand[] = [];
  const postEdit = (loc: Location, patch: LocationPatch) => post.push({ type: 'editLocation', label: loc.name, stage: 'afterMain', input: { locationId: loc.id, patch, updatedAt: now } });

  const single = (role: Role, p: PointDraft) => {
    if (p.mode === 'none') { intents[role] = original[role] ? { mode: 'clear' } : { mode: 'keep' }; return; }
    if (p.mode === 'new') { intents[role] = { mode: 'create', location: toNewLocation(freshLocation(p, ids[role]!, view.map.id, now)) }; return; }
    const loc = findLoc(view, p.pointId);
    const patch = loc ? pointPatch(loc, p.edits) : {};
    if (p.pointId === original[role]) {
      if (isEmpty(patch)) intents[role] = { mode: 'keep' };
      else intents[role] = p.scope === 'shared' ? { mode: 'editShared', locationId: p.pointId, patch } : { mode: 'makeIndependent', locationId: p.pointId, newLocationId: ids[role]!, patch };
      return;
    }
    if (isEmpty(patch) || !loc) { intents[role] = { mode: 'rebind', locationId: p.pointId }; return; }
    if (p.scope === 'shared') { intents[role] = { mode: 'rebind', locationId: p.pointId }; postEdit(loc, patch); return; }
    intents[role] = { mode: 'create', location: toNewLocation(copiedLocation(loc, p.edits, ids[role]!, now)) };
  };

  const s = d.stand, l = d.land;
  if (s.mode === 'existing' && l.mode === 'existing' && s.pointId === l.pointId) {
    const y = s.pointId, m = mergedEdits(s, l), loc = findLoc(view, y);
    const patch = loc ? pointPatch(loc, m.edits) : {};
    const toY = (role: Role): LocationIntent => (original[role] === y ? { mode: 'keep' } : { mode: 'rebind', locationId: y });
    if (isEmpty(patch) || !loc) { intents.stand = toY('stand'); intents.land = toY('land'); }
    else {
      // The kernel rejects two shared edits of one point in a call, so the change is sent once (P3-T11).
      const anchor: Role | null = original.stand === y ? 'stand' : original.land === y ? 'land' : null;
      const other: Role = anchor === 'land' ? 'stand' : 'land';
      if (anchor && m.scope === 'shared') { intents[anchor] = { mode: 'editShared', locationId: y, patch }; intents[other] = toY(other); }
      else if (anchor) {
        // planning.rs validates references only after all intents, so the other end may rebind to the copy.
        intents[anchor] = { mode: 'makeIndependent', locationId: y, newLocationId: ids.stand!, patch };
        intents[other] = { mode: 'rebind', locationId: ids.stand! };
      } else if (m.scope === 'shared') { intents.stand = toY('stand'); intents.land = toY('land'); postEdit(loc, patch); }
      else { intents.stand = { mode: 'create', location: toNewLocation(copiedLocation(loc, m.edits, ids.stand!, now)) }; intents.land = { mode: 'rebind', locationId: ids.stand! }; }
    }
  } else { single('stand', s); single('land', l); }

  const recipeId = d.origin.lineupId;
  const input: NoRev<EditRecipeInput> = { recipeId, patch: recipePatch(d, model, ids), locations: { stand: intents.stand, land: intents.land }, updatedAt: now };
  // An empty patch with both ends `keep` sends no edit_recipe: only the group-membership steps run (mainIndex = -1).
  const noop = isEmpty(input.patch) && intents.stand.mode === 'keep' && intents.land.mode === 'keep';
  const mainIndex = noop ? -1 : commands.length;
  if (!noop) commands.push({ type: 'editRecipe', label: orig.title, input });
  commands.push(...post);
  const before = new Set(d.origin.baseline.groups ? (d.origin.baseline.groups as [string[], unknown])[0] : []); // groups as read when the draft opened
  const added = { ...d, groupIds: d.groupIds.filter(g => !before.has(g)) };
  groupCommands(added, view, ids, [recipeId], [...before].filter(g => !d.groupIds.includes(g)), commands);
  return { mode: 'edit', baseRevision: model.revision, ids, commands, mainIndex, lineupIds: [recipeId] };
}

/** Only fields that differ from the RAW original (rule 7, P3-T1b). */
function recipePatch(d: LineupDraft, model: EditorModel, ids: DraftIds): RecipePatch {
  if (d.origin.kind !== 'edit') return {};
  const o = d.origin.original.recipe, base = d.origin.baseline, now = draftFields(d);
  const k = d.kinds[0]!, ks = kindSet(d, k);
  const p: RecipePatch = {};
  const title = finalTitles(d, model)[k] ?? '';
  if (title !== o.title) p.title = set(title);
  if (k !== o.kind) p.kind = set(k);
  const side = sideOf(d)!;
  if (side !== o.side) p.side = set(side);
  if (d.status !== o.status) p.status = set(d.status);
  for (const [key, v, ov] of [['text', d.text, o.text], ['notes', d.notes, o.notes], ['source', d.source, o.source]] as const) { const op = textOp(v, ov); if (op) p[key] = op; }
  { const op = textOp(d.detail, o.techniqueDetail); if (op) p.techniqueDetail = op; }
  // Effects: write the list and clear the legacy single field, only when the user changed them (P3-T1b).
  if (JSON.stringify(now.effects) !== JSON.stringify(base.effects) || k !== o.kind) {
    const list = ks.effects.map(e => e.trim()).filter(Boolean);
    const origList = o.effects?.length ? o.effects : o.effect?.trim() ? [o.effect.trim()] : [];
    if (JSON.stringify(list) !== JSON.stringify(origList)) {
      p.effects = list.length ? set(list) : clear;
      if (o.effect !== null) p.effect = clear;
    }
  }
  // Tags: every dimension in Recipe.tags (F-17); original order kept, additions appended.
  const want = uniq([...d.tagIds, ...techIds(d, ks, ids)]);
  if (want.length !== new Set(o.tags).size || want.some(t => !o.tags.includes(t))) p.tags = set(uniq([...o.tags.filter(t => want.includes(t)), ...want.filter(t => !o.tags.includes(t))]));
  const atts = applyImages(o.attachments, ks.images);
  if (JSON.stringify(atts) !== JSON.stringify(o.attachments)) p.attachments = set(atts);
  if (JSON.stringify(now.aim) !== JSON.stringify(base.aim)) {
    const a = d.aim && (d.aim.text.trim() || d.aim.coordinate) ? d.aim : null;
    if (!a) { if (o.aim) p.aim = o.aim.image || o.aim.note || o.aim.effect || o.aim.pid ? set({ ...o.aim, text: null, coordinate: null }) : clear; }
    else {
      const v: Aim = o.aim ? structuredClone(o.aim) : { coordinate: null };
      v.text = nul(a.text);
      const sameCoord = JSON.stringify(a.coordinate) === JSON.stringify(o.aim?.coordinate ?? null);
      if (!sameCoord) { v.coordinate = a.coordinate; if (a.coordinate) delete v.incompleteCoordinate; }
      p.aim = set(v);
    }
  }
  if (JSON.stringify(now.video) !== JSON.stringify(base.video)) { const v = videoValue(d, o.video); p.video = v ? set(v) : clear; }
  return p;
}

// ---- runner ----

export interface SaveProgress { done: number; revision: number; results: MutationResult[] }
export type SaveMessage =
  | { key: 'save.nothingSaved' } | { key: 'save.busy' }
  | { key: 'save.techniqueFailed'; name: string }
  | { key: 'save.techniquesSavedLineupNot'; names: string[] }
  | { key: 'save.pointSavedLineupNot'; name: string; affected: number }
  | { key: 'save.lineupSavedGroupFailed'; name: string }
  | { key: 'save.lineupSavedPointFailed'; name: string };
export type SaveOutcome =
  | { state: 'saved'; progress: SaveProgress; revision: number }
  | { state: 'failed'; progress: SaveProgress; failedIndex: number; error: KernelError; partial: boolean; message: SaveMessage };
export interface RunOptions { onProgress?(progress: SaveProgress, command: SaveCommand): void; progress?: SaveProgress; revision?: number }

export const initialProgress = (plan: SavePlan): SaveProgress => ({ done: 0, revision: plan.baseRevision, results: [] });
/** P3-T11: after any successful step the draft is frozen (retry or "先这样" only). */
export const isFrozen = (p: SaveProgress | null | undefined) => !!p && p.done > 0;
export const remainingSteps = (plan: SavePlan, p: SaveProgress) => plan.commands.length - p.done;

function send(kernel: Kernel, c: SaveCommand, expectedRevision: number): Promise<MutationResult> {
  switch (c.type) {
    case 'createTechniqueTag': return kernel.createTechniqueTag({ ...c.input, expectedRevision });
    case 'editLocation': return kernel.editLocation({ ...c.input, expectedRevision });
    case 'createRecipes': return kernel.createRecipes({ ...c.input, expectedRevision });
    case 'editRecipe': return kernel.editRecipe({ ...c.input, expectedRevision });
    case 'createGroup': return kernel.createGroup({ ...c.input, expectedRevision });
    case 'editGroup': return kernel.editGroup({ ...c.input, expectedRevision });
  }
}

export function failureMessage(plan: SavePlan, p: SaveProgress, failedIndex: number, error: KernelError): SaveMessage {
  if (error.code === 'BUSY') return { key: 'save.busy' };
  const c = plan.commands[failedIndex]!;
  if (c.type === 'createTechniqueTag') return { key: 'save.techniqueFailed', name: c.label };
  if (c.type === 'createGroup' || c.type === 'editGroup') return { key: 'save.lineupSavedGroupFailed', name: c.label };
  if (c.type === 'editLocation' && c.stage === 'afterMain') return { key: 'save.lineupSavedPointFailed', name: c.label };
  const pre = plan.commands.slice(0, p.done).map((x, i) => ({ x, r: p.results[i] })).filter(e => e.x.type === 'editLocation');
  if (pre.length) { const e = pre[pre.length - 1]!; return { key: 'save.pointSavedLineupNot', name: e.x.label, affected: e.r?.affectedRecipeIds.length ?? 0 }; }
  // Only technique tags were written before the failure: say which (not "nothing written").
  const tags = plan.commands.slice(0, p.done).flatMap(x => (x.type === 'createTechniqueTag' ? [x.label] : []));
  if (tags.length) return { key: 'save.techniquesSavedLineupNot', names: tags };
  return { key: 'save.nothingSaved' };
}

/** Runs the remaining commands inside one write lock; progress is recorded per command. */
export async function runSavePlan(plan: SavePlan, kernel: Kernel, opts: RunOptions = {}): Promise<SaveOutcome> {
  let progress: SaveProgress = opts.progress ? structuredClone(opts.progress) : initialProgress(plan);
  if (opts.revision !== undefined) progress = { ...progress, revision: opts.revision };
  let failedAt = -1, failure: KernelError | null = null;
  try {
    await runWrite(async () => {
      for (let i = progress.done; i < plan.commands.length; i++) {
        const c = plan.commands[i]!;
        let r: MutationResult;
        try { r = await send(kernel, c, progress.revision); } catch (e) { failedAt = i; throw e; }
        progress = { done: i + 1, revision: r.revision, results: [...progress.results, r] };
        opts.onProgress?.(progress, c);
      }
    });
  } catch (e) {
    failure = toKernelError(e);
    if (failedAt < 0) failedAt = progress.done;
  }
  if (!failure) return { state: 'saved', progress, revision: progress.revision };
  return { state: 'failed', progress, failedIndex: failedAt, error: failure, partial: progress.done > 0, message: failureMessage(plan, progress, failedAt, failure) };
}
/** Retry: continue from the failed command with the same plan (same ids). `revision` overrides after a re-read. */
export function resumeSavePlan(plan: SavePlan, progress: SaveProgress, kernel: Kernel, opts: Omit<RunOptions, 'progress'> = {}): Promise<SaveOutcome> {
  return runSavePlan(plan, kernel, { ...opts, progress });
}
/** "先这样" after the main write: the unfinished group steps are dropped; returns their names. */
export function abandonRemaining(plan: SavePlan, progress: SaveProgress): { droppedGroups: string[]; droppedPoints: string[] } {
  const rest = plan.commands.slice(progress.done);
  return {
    droppedGroups: rest.filter(c => c.type === 'createGroup' || c.type === 'editGroup').map(c => c.label),
    droppedPoints: rest.filter(c => c.type === 'editLocation').map(c => c.label),
  };
}
