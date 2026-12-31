// 03 P3-T1 / P3-T1b: the lineup draft. Pure types and functions; no React (G-20).
// Rule 7: edit drafts compare against and commit onto the kernel's RAW objects, never the view model.
import type { Recipe } from '../../../src-tauri/bindings/Recipe';
import type { Location } from '../../../src-tauri/bindings/Location';
import type { Kind } from '../../../src-tauri/bindings/Kind';
import type { Side } from '../../../src-tauri/bindings/Side';
import type { Status } from '../../../src-tauri/bindings/Status';
import type { MediaRef } from '../../../src-tauri/bindings/MediaRef';
import type { Coordinate } from '../../../src-tauri/bindings/Coordinate';
import type { GroupKind } from '../../../src-tauri/bindings/GroupKind';
import type { WorkspaceView } from '../../../src-tauri/bindings/WorkspaceView';
import { extractStart } from '../lineup/video';
import { imagesFromAttachments, emptyImages, type KindImages } from './slots';
import { autoTitle, existingTitles, kindWord } from './title';

/** What the editor reads: the raw workspace and its revision (F-1, F-2). */
export interface EditorModel { readonly revision: number; readonly view: WorkspaceView }

/** `origin` is the index in the ORIGINAL attachment array this image came from; null = newly added (P3-T6). */
export type { KindImages };
export interface KindSet { techniqueIds: string[]; effects: string[]; images: KindImages }
export interface PointEdits { name?: string; effect?: string; note?: string; standImage?: MediaRef | null; position?: Coordinate }
export type PointDraft =
  | { mode: 'none' }
  | { mode: 'existing'; pointId: string; edits: PointEdits | null; scope: 'shared' | 'independent' }
  | { mode: 'new'; name: string; x: number | null; y: number | null; effect: string; note: string; standImage: MediaRef | null };
export type VideoDraft =
  | { kind: 'url'; url: string; start: number | null; end: number | null }
  | { kind: 'local'; file: string; start: number | null; end: number | null };
export interface PendingGroup { key: string; name: string; kind: GroupKind }
export interface DraftIds {
  lineup: Partial<Record<Kind, string>>;
  stand: string | null;
  land: string | null;
  /** pending technique name -> id; pending group key -> id. */
  techniques: Record<string, string>;
  groups: Record<string, string>;
  now: number;
}
export interface DraftPrefill {
  stand?: PointDraft; land?: PointDraft; kinds?: Kind[]; sideT?: boolean; sideCT?: boolean; tagIds?: string[]; groupIds?: string[];
}
export interface OriginalObjects { recipe: Recipe; stand: Location | null; land: Location | null }
export type DraftOrigin =
  | { kind: 'new'; prefill: DraftPrefill; baseline: DraftFields }
  | { kind: 'edit'; lineupId: string; baseRevision: number; original: OriginalObjects; baseline: DraftFields };

export interface LineupDraft {
  draftId: string;
  origin: DraftOrigin;
  title: string; titleAuto: boolean;
  kinds: Kind[]; activeKind: Kind;
  sideT: boolean; sideCT: boolean;
  stand: PointDraft; land: PointDraft;
  perKind: Partial<Record<Kind, KindSet>>;
  text: string; detail: string; notes: string; source: string;
  video: VideoDraft | null;
  /** Area / nature / custom tags; techniques live in KindSet (rule 8). */
  tagIds: string[];
  groupIds: string[];
  pendingGroups: PendingGroup[];
  status: Status;
  ids: DraftIds | null;
  aim: { text: string; coordinate: Coordinate | null } | null;
}

/** P3-T4: a technique typed but not yet created is kept as `new:<name>` in techniqueIds. */
export const PENDING_TECHNIQUE = 'new:';
export const pendingTechnique = (name: string) => `${PENDING_TECHNIQUE}${name.trim()}`;
export const isPendingTechnique = (id: string) => id.startsWith(PENDING_TECHNIQUE);
export const pendingTechniqueName = (id: string) => id.slice(PENDING_TECHNIQUE.length);

export const emptyKindSet = (): KindSet => ({ techniqueIds: [], effects: [], images: emptyImages() });
let seq = 0;
const localId = () => (globalThis.crypto?.randomUUID?.() ?? `draft-${Date.now()}-${++seq}`);

/** Rule 5. */
export function sideOf(draft: Pick<LineupDraft, 'sideT' | 'sideCT'>): Side | null {
  return draft.sideT && draft.sideCT ? 'both' : draft.sideT ? 'T' : draft.sideCT ? 'CT' : null;
}
const sideFlags = (side: Side) => ({ sideT: side !== 'CT', sideCT: side !== 'T' });

export function kindSet(draft: LineupDraft, kind: Kind): KindSet { return draft.perKind[kind] ?? emptyKindSet(); }
export const techniqueTagIds = (view: WorkspaceView) => new Set(view.tags.filter(t => t.dimension === 'technique').map(t => t.id));

/** Display name of one end, with edits applied (used by auto titles and messages). */
export function pointName(p: PointDraft, view: WorkspaceView): string {
  if (p.mode === 'none') return '';
  if (p.mode === 'new') return p.name;
  if (p.edits?.name !== undefined) return p.edits.name;
  return view.locations.find(l => l.id === p.pointId)?.name ?? '';
}

/** P3-T4: auto titles for every selected kind; later kinds avoid earlier ones (rule 5). */
export function autoTitles(draft: LineupDraft, model: EditorModel): Partial<Record<Kind, string>> {
  const exclude = draft.origin.kind === 'edit' ? draft.origin.lineupId : null;
  const taken = existingTitles(model.view, exclude);
  const out: Partial<Record<Kind, string>> = {};
  for (const k of draft.kinds) {
    const t = autoTitle({ stand: pointName(draft.stand, model.view), land: pointName(draft.land, model.view), kind: k, effects: kindSet(draft, k).effects }, taken);
    out[k] = t; taken.push(t);
  }
  return out;
}
/** Final titles per kind as submitted (P3-T11 step 5). */
export function finalTitles(draft: LineupDraft, model: EditorModel): Partial<Record<Kind, string>> {
  const auto = autoTitles(draft, model);
  const typed = draft.title.trim();
  if (draft.titleAuto || !typed) return auto;
  const out: Partial<Record<Kind, string>> = {};
  draft.kinds.forEach((k, i) => { out[k] = i === 0 ? typed : `${typed} ${kindWord(k)}`; });
  return out;
}
/** Keeps an auto title in sync after any content change. */
export function syncAutoTitle(draft: LineupDraft, model: EditorModel): LineupDraft {
  if (!draft.titleAuto) return draft;
  return { ...draft, title: autoTitles(draft, model)[draft.kinds[0]!] ?? '' };
}

function baseDraft(origin: DraftOrigin, kind: Kind): LineupDraft {
  return {
    draftId: localId(), origin, title: '', titleAuto: true, kinds: [kind], activeKind: kind, sideT: true, sideCT: false,
    stand: { mode: 'none' }, land: { mode: 'none' }, perKind: { [kind]: emptyKindSet() }, text: '', detail: '', notes: '', source: '',
    video: null, tagIds: [], groupIds: [], pendingGroups: [], status: 'new', ids: null, aim: null,
  };
}

export function createDraftNew(prefill: DraftPrefill, model: EditorModel): LineupDraft {
  const kinds = prefill.kinds?.length ? [...prefill.kinds] : ['smoke' as Kind];
  const placeholder: DraftFields = {} as DraftFields;
  let d = baseDraft({ kind: 'new', prefill, baseline: placeholder }, kinds[0]!);
  d.kinds = kinds;
  for (const k of kinds) d.perKind[k] = emptyKindSet();
  if (prefill.stand) d.stand = structuredClone(prefill.stand);
  if (prefill.land) d.land = structuredClone(prefill.land);
  if (prefill.sideT !== undefined) d.sideT = prefill.sideT;
  if (prefill.sideCT !== undefined) d.sideCT = prefill.sideCT;
  if (prefill.tagIds) d.tagIds = [...prefill.tagIds];
  if (prefill.groupIds) d.groupIds = [...prefill.groupIds];
  // P3-T4: a reused stand with suggested techniques pre-fills them once.
  if (d.stand.mode === 'existing') {
    const pid = d.stand.pointId;
    const suggested = model.view.locations.find(l => l.id === pid)?.suggestedTechniqueTagIds ?? [];
    for (const k of kinds) d.perKind[k]!.techniqueIds = [...suggested];
  }
  d = syncAutoTitle(d, model);
  return { ...d, origin: { kind: 'new', prefill, baseline: draftFields(d) } };
}

export function createDraftEdit(original: OriginalObjects, model: EditorModel): LineupDraft {
  const r = original.recipe, tech = techniqueTagIds(model.view);
  const effects = r.effects?.length ? [...r.effects] : r.effect?.trim() ? [r.effect.trim()] : [];
  const d = baseDraft({ kind: 'edit', lineupId: r.id, baseRevision: model.revision, original: structuredClone(original), baseline: {} as DraftFields }, r.kind);
  Object.assign(d, sideFlags(r.side));
  d.perKind[r.kind] = { techniqueIds: r.tags.filter(t => tech.has(t)), effects, images: imagesFromAttachments(r.attachments) };
  d.tagIds = r.tags.filter(t => !tech.has(t));
  d.groupIds = directGroups(model.view, r.id);
  d.stand = r.standLocationId ? { mode: 'existing', pointId: r.standLocationId, edits: null, scope: 'shared' } : { mode: 'none' };
  d.land = r.landLocationId ? { mode: 'existing', pointId: r.landLocationId, edits: null, scope: 'shared' } : { mode: 'none' };
  d.text = r.text ?? ''; d.detail = r.techniqueDetail ?? ''; d.notes = r.notes ?? ''; d.source = r.source ?? '';
  d.status = r.status;
  d.aim = r.aim ? { text: r.aim.text ?? '', coordinate: r.aim.coordinate ? { ...r.aim.coordinate } : null } : null;
  d.video = r.video ? (r.video.kind === 'local'
    ? { kind: 'local', file: r.video.file ?? '', start: r.video.start, end: r.video.end }
    : { kind: 'url', url: r.video.url ?? '', start: r.video.start, end: r.video.end }) : null;
  if (d.video?.kind === 'url' && d.video.start === null) {
    const embedded = extractStart(d.video.url);
    if (embedded.start !== null) d.video = { ...d.video, ...embedded };
  }
  d.title = r.title;
  d.titleAuto = r.title === (autoTitles(d, model)[r.kind] ?? '');
  return { ...d, origin: { ...d.origin, baseline: draftFields(d) } as DraftOrigin };
}

export const directGroups = (view: WorkspaceView, recipeId: string) =>
  view.groups.filter(g => g.members.some(m => m.target.type === 'recipe' && m.target.id === recipeId)).map(g => g.id);

/** Rule 2: an edit draft has exactly one kind; switching carries the current set across so nothing is lost. */
export function setEditKind(draft: LineupDraft, kind: Kind): LineupDraft {
  const cur = kindSet(draft, draft.kinds[0]!);
  const perKind = { ...draft.perKind, [kind]: draft.perKind[kind] ?? structuredClone(cur) };
  return { ...draft, kinds: [kind], activeKind: kind, perKind };
}
/** Rule 3: unticking a kind keeps its content; ticking it back restores it. At least one kind stays. */
export function toggleKind(draft: LineupDraft, kind: Kind): LineupDraft {
  if (draft.origin.kind === 'edit') return setEditKind(draft, kind);
  const on = draft.kinds.includes(kind);
  if (on && draft.kinds.length === 1) return draft;
  const kinds = on ? draft.kinds.filter(k => k !== kind) : [...draft.kinds, kind];
  const perKind = { ...draft.perKind, [kind]: draft.perKind[kind] ?? emptyKindSet() };
  return { ...draft, kinds, perKind, activeKind: kinds.includes(draft.activeKind) ? draft.activeKind : kinds[0]! };
}

// ---- comparison (rule 1, P3-T13) ----

export const FIELD_NAMES = ['title', 'kinds', 'side', 'stand', 'land', 'techniques', 'effects', 'images', 'aim', 'text', 'detail', 'notes', 'source', 'video', 'tags', 'groups', 'status'] as const;
export type FieldName = typeof FIELD_NAMES[number];
export type DraftFields = Record<FieldName, unknown>;

const trimDeep = (v: unknown): unknown => JSON.parse(JSON.stringify(v ?? null, (_k, x) => (typeof x === 'string' ? x.trim() : x)));
const normAim = (a: LineupDraft['aim']) => (!a || (!a.text.trim() && !a.coordinate) ? null : a);
const perKindField = (d: LineupDraft, pick: (s: KindSet) => unknown) => d.kinds.map(k => [k, pick(kindSet(d, k))]);

/** The comparable content of a draft; texts trimmed, kinds outside `kinds` ignored (rule 3). */
export function draftFields(d: LineupDraft): DraftFields {
  const raw: DraftFields = {
    title: d.titleAuto ? { auto: true } : d.title, kinds: d.kinds, side: sideOf(d), stand: d.stand, land: d.land,
    techniques: perKindField(d, s => s.techniqueIds), effects: perKindField(d, s => s.effects.map(e => e.trim()).filter(Boolean)),
    images: perKindField(d, s => s.images), aim: normAim(d.aim), text: d.text, detail: d.detail, notes: d.notes, source: d.source,
    video: d.video, tags: [...d.tagIds].sort(), groups: [[...d.groupIds].sort(), d.pendingGroups], status: d.status,
  };
  return trimDeep(raw) as DraftFields;
}
/** An edit draft's title counts as unchanged when the auto title still equals the original title. */
function comparable(d: LineupDraft, model: EditorModel | null): DraftFields {
  const f = draftFields(d);
  if (d.origin.kind === 'edit' && model) {
    const t = d.titleAuto ? (autoTitles(d, model)[d.kinds[0]!] ?? '') : d.title.trim();
    f.title = t === d.origin.original.recipe.title ? (d.origin.baseline.title) : t;
  }
  return f;
}
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

export function changedFields(d: LineupDraft, model: EditorModel | null = null): FieldName[] {
  const now = comparable(d, model), base = d.origin.baseline;
  return FIELD_NAMES.filter(f => !same(now[f], base[f]));
}
export const isDirty = (d: LineupDraft, model: EditorModel | null = null) => changedFields(d, model).length > 0;
