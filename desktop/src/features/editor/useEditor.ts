// 03 P3-T2..T13: the editor controller. One zustand store holding the single draft (G-19) plus its pick flow,
// uploads, preview and save state. All decisions come from the pure modules next to it; this file only sequences them.
import { createStore } from 'zustand/vanilla';
import { useStore } from 'zustand';
import type { Kernel } from '../../kernel/client';
import { toKernelError } from '../../kernel/errors';
import { isWriteLocked, runWrite } from '../../kernel/writeLock';
import type { WorkspaceStore } from '../../query/workspace';
import type { Kind } from '../../../src-tauri/bindings/Kind';
import type { Location } from '../../../src-tauri/bindings/Location';
import type { MediaRef } from '../../../src-tauri/bindings/MediaRef';
import { appStore } from '../app';
import { rememberDraft } from '../recent/recent';
import * as Cards from '../cards/stack';
import type { CardsState } from '../app/state.logic';
import { filterToPrefill, type PrefillItem } from '../filter/logic';
import { createAttachmentSession, type ImageInput, type ImageResult } from '../attachmentSession';
import type { WorkspaceModel } from '../../model';
import {
  type EditorModel, type LineupDraft, type PointDraft, type FieldName, type DraftPrefill,
  createDraftNew, createDraftEdit, syncAutoTitle, draftFields, changedFields, isDirty, emptyKindSet, kindSet, techniqueTagIds, isPendingTechnique, pendingTechniqueName,
} from './draft';
import { buildSavePlan, runSavePlan, resumeSavePlan, abandonRemaining, isFrozen, remainingSteps, validateDraft, type SavePlan, type SaveProgress, type SaveMessage, type DraftIssue } from './save';
import { classifySaveError, rebaseDraft, draftAsNew, dropProtectedFields, type SaveProblem } from './conflict';
import { decideLeave, type LeaveAction } from './leave';
import { startPick, pickEvent, type PickEntry, type PickEnd, type PickState } from './pick';
import { previewRequest, runPreview, othersAffected, createPreviewCache, type PreviewResult } from './preview';
import { distribute, putImage, clearImage, type SlotId } from './slots';
import { classifyImage, convertedTooLarge } from './imageRules';
import { uploadsReduce, pendingSlots, isUploading, hasFailedUpload, queueRoom, setPointStandImage, pointStandImage, type Upload } from './ui';

export interface SelectedSlot { slot: SlotId; index: number }
export type Banner =
  | { type: 'problem'; problem: SaveProblem; message: SaveMessage | null; partial: boolean; groupsOnly: boolean }
  | { type: 'overlaps'; fields: FieldName[] };
export interface LeaveAsk { items: FieldName[]; more: number; remaining: number | null; resolve(choice: 'save' | 'discard' | 'continue'): void }
export interface ReplaceAsk { count: number; resolve(ok: boolean): void }
export type PreviewState = { state: 'idle' } | { state: 'loading' } | { state: 'ok'; others: string[] } | { state: 'unknown' };

export interface EditorState {
  draft: LineupDraft | null;
  pick: PickState | null;
  /** P3-T2 rule 6: new end placed within 10px of an existing point it did not hit. */
  nearby: { stand: string | null; land: string | null };
  prefillItems: PrefillItem[];
  uploads: Upload[];
  selected: SelectedSlot | null;
  saving: { done: number; total: number } | null;
  plan: SavePlan | null;
  progress: SaveProgress | null;
  banner: Banner | null;
  issues: DraftIssue[];
  showIssues: boolean;
  preview: PreviewState;
  leaveAsk: LeaveAsk | null;
  replaceAsk: ReplaceAsk | null;
  /** Write committed but the re-read failed (P3-T12): a workspace banner, all writes disabled. */
  refreshFailed: boolean;
  /** Reading context to restore when the editor closes without saving. */
  context: CardsState | null;
  /** Bumped after every pick so the card can focus the first empty required field. */
  focusNonce: number;
}

const initial: EditorState = {
  draft: null, pick: null, nearby: { stand: null, land: null }, prefillItems: [], uploads: [], selected: null, saving: null, plan: null, progress: null,
  banner: null, issues: [], showIssues: false, preview: { state: 'idle' }, leaveAsk: null, replaceAsk: null, refreshFailed: false, context: null, focusNonce: 0,
};
export const editorStore = createStore<EditorState>()(() => ({ ...initial }));
export const useEditor = <T,>(sel: (s: EditorState) => T): T => useStore(editorStore, sel);
const get = () => editorStore.getState();
const set = (p: Partial<EditorState>) => editorStore.setState(p);

// ---- wiring ----

export interface EditorEnv {
  kernel: Kernel;
  ws: WorkspaceStore;
  toast(text: string, kind?: 'success' | 'error' | 'info'): void;
  /** After a successful save: lineup ids written (new: in kind order). */
  onSaved(lineupIds: string[], mode: 'new' | 'edit'): void;
  text: { saved: string; savedN: (n: number) => string; imageTooLarge: string; queueFull: string; notImage: string; uploadFailed: string };
}
let env: EditorEnv | null = null;
export function configureEditor(e: EditorEnv) { env = e; }
const need = () => { if (!env) throw new Error('editor not configured'); return env; };

export function editorModel(): EditorModel | null {
  const s = env?.ws.getState();
  return s?.view ? { revision: s.revision, view: s.view } : null;
}
const session = createAttachmentSession();
const previewCache = createPreviewCache();
let previewTimer: ReturnType<typeof setTimeout> | null = null;
let previewSeq = 0;

export const hasDraft = () => get().draft !== null;
export const draftDirty = () => { const d = get().draft; return !!d && isDirty(d, editorModel()); };
export const saveInFlight = () => !!get().saving || isFrozen(get().progress);

// ---- open / close ----

function enter(draft: LineupDraft, prefillItems: PrefillItem[], pick: PickState | null) {
  const app = appStore.getState();
  session.enter(draft.draftId);
  previewCache.clear();
  set({ ...initial, refreshFailed: get().refreshFailed, draft, pick, prefillItems, context: app.cards, focusNonce: get().focusNonce + 1 });
  app.updateCards(Cards.close);
  app.setTask(pick ? { kind: 'picking', draftId: draft.draftId, step: pick.step, returnTo: pick.returnTo === 'new' ? 'new' : 'editor' } : { kind: 'editingLineup', draftId: draft.draftId });
  schedulePreview();
}

/** Opening from the tray / N / Ctrl+click blank / point card. The filter prefills (P1-T7 table). */
export function openNew(entry: Exclude<PickEntry, { kind: 'repick' }>, model: WorkspaceModel): void {
  const em = editorModel();
  if (!em) return;
  const pre = filterToPrefill(appStore.getState().filter, model);
  const prefill: DraftPrefill = { kinds: [...pre.kinds], sideT: pre.side !== 'CT', sideCT: pre.side !== 'T', tagIds: [...pre.tagIds], groupIds: [...pre.groupIds] };
  const r = startPick(entry);
  if (r.kind !== 'continue') return;
  prefill.stand = r.state.stand; prefill.land = r.state.land;
  let d = createDraftNew(prefill, em);
  // Techniques and status from the filter are part of the prefilled initial value (not "dirty").
  if (pre.techniqueIds.length || pre.status !== 'new') {
    for (const k of d.kinds) d.perKind[k] = { ...kindSet(d, k), techniqueIds: [...new Set([...pre.techniqueIds, ...kindSet(d, k).techniqueIds])] };
    d.status = pre.status;
    d = rebaseline(d);
  }
  enter(d, [...pre.items], r.state);
}
/** Re-take the initial value of a new draft after prefill adjustments (they are not "changes"). */
function rebaseline(d: LineupDraft): LineupDraft {
  return d.origin.kind === 'new' ? { ...d, origin: { ...d.origin, baseline: draftFields(d) } } : d;
}

/** Called with the new lineup ids once a draft opened by `openNewAt` is saved. */
let afterCreate: ((ids: readonly string[]) => void) | null = null;

/**
 * Opens a new lineup with its kind and both ends already chosen (map notes: "新建道具并引用").
 * No pick flow runs; the ends can still be repicked from the editor.
 */
export function openNewAt(prefill: { kind: Kind; stand: PointDraft; land: PointDraft }, model: WorkspaceModel, onCreated: (ids: readonly string[]) => void): void {
  const em = editorModel();
  if (!em) return;
  const pre = filterToPrefill(appStore.getState().filter, model);
  const d = createDraftNew({ kinds: [prefill.kind], sideT: pre.side !== 'CT', sideCT: pre.side !== 'T', tagIds: [...pre.tagIds] }, em);
  // Like the pick flow, the picked ends are the user's input (not part of the baseline), so the draft can be saved as is.
  enter({ ...d, stand: structuredClone(prefill.stand), land: structuredClone(prefill.land) }, [], null);
  afterCreate = onCreated;
}

export function openEdit(lineupId: string): void {
  const em = editorModel();
  if (!em) return;
  const rv = em.view.recipes.find(r => r.recipe.id === lineupId);
  if (!rv) return;
  enter(createDraftEdit({ recipe: rv.recipe, stand: rv.stand, land: rv.land }, em), [], null);
}

/** Closes the editor. `restore`: put the previous reading context back (cancel / discard). */
export function closeEditor(restore = true): void {
  const s = get();
  afterCreate = null;
  session.invalidate();
  for (const u of s.uploads) if (u.preview) URL.revokeObjectURL(u.preview);
  if (previewTimer) clearTimeout(previewTimer);
  const app = appStore.getState();
  if (restore && s.context) app.setCards(s.context);
  app.endTask();
  set({ ...initial, refreshFailed: s.refreshFailed, focusNonce: s.focusNonce });
}

// ---- leave protection (P3-T13) ----

/** Resolves true when the leave may proceed (the editor is then closed), false to keep editing. */
export async function leave(action: LeaveAction, opts: { escInDropdown?: boolean } = {}): Promise<boolean> {
  const s = get();
  if (!s.draft) return true;
  if (s.leaveAsk) return false;
  const model = editorModel();
  const frozen = isFrozen(s.progress);
  const remaining = s.plan && s.progress ? remainingSteps(s.plan, s.progress) : 0;
  const decision = decideLeave(action, {
    dirty: isDirty(s.draft, model), escInDropdown: !!opts.escInDropdown,
    save: s.saving ? { kind: 'running', remaining } : frozen ? { kind: 'partial', remaining } : { kind: 'idle' },
  }, changedFields(s.draft, model));
  if (!decision.confirm) {
    if (action === 'escape' && opts.escInDropdown) return false;
    if (['changeFilter', 'panZoom', 'openFilterPanel', 'openSearch', 'switchTheme', 'collapseList'].includes(action)) return true;
    closeEditor(true);
    return true;
  }
  const choice = await new Promise<'save' | 'discard' | 'continue'>(resolve => set({ leaveAsk: { ...decision.dialog, remaining: decision.dialog.remainingSteps, resolve } }));
  set({ leaveAsk: null });
  if (choice === 'continue') return false;
  if (choice === 'discard') { closeEditor(true); return true; }
  // "保存": a failed save keeps the card; the leave action is void.
  return save({ leaving: true });
}
export const answerLeave = (choice: 'save' | 'discard' | 'continue') => get().leaveAsk?.resolve(choice);

// ---- editing ----

const frozenNow = () => isFrozen(get().progress) || !!get().saving;
/** Applies a content change; a frozen draft (partially saved) cannot change (P3-T11). */
export function update(fn: (d: LineupDraft) => LineupDraft): void {
  const s = get();
  if (!s.draft || frozenNow()) return;
  const model = editorModel();
  const next = model ? syncAutoTitle(fn(s.draft), model) : fn(s.draft);
  set({ draft: next, issues: validateDraft(next), banner: s.banner?.type === 'overlaps' ? s.banner : s.banner && !isFrozen(s.progress) ? null : s.banner });
  schedulePreview();
}
export const removePrefill = (item: PrefillItem) => {
  const it = JSON.stringify(item);
  set({ prefillItems: get().prefillItems.filter(x => JSON.stringify(x) !== it) });
  update(d => {
    const out: LineupDraft = structuredClone(d);
    switch (item.type) {
      case 'kind': if (out.kinds.length > 1) { out.kinds = out.kinds.filter(k => k !== item.value); if (!out.kinds.includes(out.activeKind)) out.activeKind = out.kinds[0]!; } break;
      case 'side': out.sideT = true; out.sideCT = true; break;
      case 'tag': out.tagIds = out.tagIds.filter(t => t !== item.value); break;
      case 'technique': for (const k of out.kinds) out.perKind[k] = { ...kindSet(out, k), techniqueIds: kindSet(out, k).techniqueIds.filter(t => t !== item.value) }; break;
      case 'status': out.status = 'new'; break;
      case 'group': out.groupIds = out.groupIds.filter(g => g !== item.value); break;
    }
    return out;
  });
};
export const select = (selected: SelectedSlot | null) => set({ selected });
export const setNearby = (end: PickEnd, pointId: string | null) => set({ nearby: { ...get().nearby, [end]: pointId } });

// ---- picking (P3-T2) ----

export function repick(end: PickEnd): void {
  const d = get().draft;
  if (!d || frozenNow()) return;
  const r = startPick({ kind: 'repick', end, stand: d.stand, land: d.land });
  if (r.kind !== 'continue') return;
  set({ pick: r.state });
  appStore.getState().setTask({ kind: 'picking', draftId: d.draftId, step: end, returnTo: 'editor' });
}
/** One pick event; `nearby` is the point within 10px that was not hit (blank clicks only). */
export function pick(ev: Parameters<typeof pickEvent>[1], nearby: string | null = null): void {
  const s = get();
  if (!s.draft || !s.pick) return;
  const step = s.pick.step;
  const r = pickEvent(s.pick, ev);
  if (r.kind === 'continue') {
    if (r.state === s.pick) return;
    set({ pick: r.state, nearby: { ...s.nearby, [step]: ev.type === 'blank' ? nearby : null } });
    appStore.getState().setTask({ kind: 'picking', draftId: s.draft.draftId, step: r.state.step, returnTo: r.state.returnTo === 'new' ? 'new' : 'editor' });
    return;
  }
  if (r.kind === 'cancelled' && r.returnTo === 'new') { closeEditor(true); return; }
  const nb = { ...s.nearby, ...(r.kind === 'done' ? { [step]: ev.type === 'blank' ? nearby : null } : {}) };
  set({ pick: null, nearby: nb, focusNonce: s.focusNonce + 1 });
  update(d => withEnds(d, r.stand, r.land));
  appStore.getState().setTask({ kind: 'editingLineup', draftId: s.draft.draftId });
}
/** New stand on an existing point with suggested techniques prefills them once (new drafts only, P3-T4). */
function withEnds(d: LineupDraft, stand: PointDraft, land: PointDraft): LineupDraft {
  const out = { ...d, stand, land };
  const model = editorModel();
  if (d.origin.kind === 'new' && stand.mode === 'existing' && (d.stand.mode !== 'existing' || d.stand.pointId !== stand.pointId) && model) {
    const sug = model.view.locations.find(l => l.id === stand.pointId)?.suggestedTechniqueTagIds ?? [];
    if (sug.length) {
      out.perKind = { ...out.perKind };
      for (const k of out.kinds) { const ks = kindSet(out, k); if (!ks.techniqueIds.length) out.perKind[k] = { ...ks, techniqueIds: [...sug] }; }
    }
  }
  return out;
}

// ---- images (P3-T6 / P3-T9) ----

export type ImageSourceIn = { kind: 'file'; file: File } | { kind: 'path'; path: string };
const locOf = (pointId: string | null): Location | null => (pointId ? editorModel()?.view.locations.find(l => l.id === pointId) ?? null : null);
const standLoc = (d: LineupDraft) => (d.stand.mode === 'existing' ? locOf(d.stand.pointId) : null);
export function slotState(d: LineupDraft, uploads: readonly Upload[]) {
  return { images: kindSet(d, d.activeKind).images, standFilled: !!pointStandImage(d.stand, standLoc(d)), standEnabled: d.stand.mode !== 'none', pending: pendingSlots(uploads, d.activeKind) };
}
let uploadQueue: Promise<void> = Promise.resolve();
const sources = new Map<string, ImageInput['source']>();
let uploadSeq = 0;

async function prepare(src: ImageSourceIn): Promise<{ ok: true; input: ImageInput['source']; preview: string | null } | { ok: false; message: string }> {
  const t = need().text;
  if (src.kind === 'path') return { ok: true, input: { kind: 'path', path: src.path }, preview: null };
  const file = src.file;
  if (!file.type.startsWith('image/')) return { ok: false, message: t.notImage };
  let bmp: ImageBitmap | null = null;
  try { bmp = await createImageBitmap(file); } catch { return { ok: false, message: t.notImage }; }
  const decision = classifyImage({ mime: file.type, bytes: file.size, width: bmp.width, height: bmp.height });
  if (decision.action === 'reject') { bmp.close(); return { ok: false, message: decision.reason === 'tooLarge' ? t.imageTooLarge : t.notImage }; }
  if (decision.action === 'asIs') { bmp.close(); return { ok: true, input: { kind: 'blob', blob: file }, preview: URL.createObjectURL(file) }; }
  // Other formats (BMP, GIF…; WebP is uploaded as-is, F-2) -> lossless PNG through a canvas (C-4: never JPEG, never resized).
  const canvas = document.createElement('canvas');
  canvas.width = bmp.width; canvas.height = bmp.height;
  canvas.getContext('2d')!.drawImage(bmp, 0, 0); bmp.close();
  const blob = await new Promise<Blob | null>(r => canvas.toBlob(r, 'image/png'));
  if (!blob) return { ok: false, message: t.notImage };
  if (convertedTooLarge(blob.size)) return { ok: false, message: t.imageTooLarge };
  return { ok: true, input: { kind: 'blob', blob }, preview: URL.createObjectURL(blob) };
}

/** P3-T15 inline image: the same accept / convert rules as the editor's slots. */
export const prepareImage = prepare;

/** Adds images: to `target` when given, else auto-distributed (one image: selected / first empty; many: fixed order). */
export async function addImages(list: ImageSourceIn[], target: SelectedSlot | null = null): Promise<void> {
  const s = get(), d = s.draft;
  if (!d || frozenNow() || !list.length) return;
  const e = need();
  const room = queueRoom(s.uploads);
  if (list.length > room) { e.toast(e.text.queueFull, 'error'); list = list.slice(0, room); if (!list.length) return; }
  let slots: SlotId[];
  if (target) slots = list.map(() => target.slot);
  else {
    const st = slotState(d, s.uploads);
    const sel = s.selected?.slot ?? null;
    const r = distribute(list.length, st, sel);
    if (r.replaces > 0) {
      const ok = await new Promise<boolean>(resolve => set({ replaceAsk: { count: r.replaces, resolve } }));
      set({ replaceAsk: null });
      if (!ok) return;
    }
    slots = r.slots;
  }
  const kind = d.activeKind;
  const prepared = await Promise.all(list.map(prepare));
  const fresh: Upload[] = [];
  const batch: ImageInput[] = [];
  prepared.forEach((p, i) => {
    if (!p.ok) { e.toast(p.message, 'error'); return; }
    let slot = slots[i]!;
    if (slot === 'stand' && d.stand.mode === 'none') slot = 'effect';
    const id = `up-${++uploadSeq}`;
    sources.set(id, p.input);
    fresh.push({ id, kind, slot, status: 'uploading', error: null, preview: p.preview });
    batch.push({ clientId: id, source: p.input });
  });
  if (!fresh.length) return;
  // Replacing a list entry keeps its position: remember which index the target pointed at.
  if (target && (target.slot === 'effect' || target.slot === 'extra') && fresh.length === 1) replaceIndex.set(fresh[0]!.id, target.index);
  set({ uploads: uploadsReduce(get().uploads, { type: 'add', uploads: fresh }) });
  enqueue(batch);
}
const replaceIndex = new Map<string, number>();

/** F-13: one batch at a time; late results (the draft closed or changed) are dropped. */
function enqueue(batch: ImageInput[]) {
  const token = session.token();
  uploadQueue = uploadQueue.then(async () => {
    if (!session.isCurrent(token)) return;
    let results: ImageResult[];
    try { results = await need().kernel.importImages(batch); }
    catch (err) { results = batch.map((b): ImageResult => ({ clientId: b.clientId, error: { code: 'MEDIA', message: toKernelError(err).message } })); }
    if (!session.isCurrent(token)) return;
    for (const r of results) {
      if (r.media) { place(r.clientId, r.media); continue; }
      set({ uploads: uploadsReduce(get().uploads, { type: 'fail', id: r.clientId, error: r.error?.message ?? need().text.uploadFailed }) });
    }
  });
}
function place(id: string, media: MediaRef) {
  const s = get(), u = s.uploads.find(x => x.id === id);
  if (!u || !s.draft) return;
  if (u.preview) URL.revokeObjectURL(u.preview);
  sources.delete(id);
  const idx = replaceIndex.get(id); replaceIndex.delete(id);
  set({ uploads: uploadsReduce(s.uploads, { type: 'succeed', id }) });
  const d = s.draft;
  let next: LineupDraft;
  if (u.slot === 'stand') next = { ...d, stand: setPointStandImage(d.stand, standLoc(d), media) };
  else {
    const ks = kindSet(d, u.kind);
    let images = ks.images;
    if ((u.slot === 'effect' || u.slot === 'extra') && idx !== undefined && idx < images[u.slot].length) {
      images = { ...images, [u.slot]: images[u.slot].map((it, i) => (i === idx ? { media, origin: it.origin } : it)) };
    } else images = putImage(images, u.slot, media);
    next = { ...d, perKind: { ...d.perKind, [u.kind]: { ...ks, images } } };
  }
  // Uploads finishing during a save would race the frozen draft; the save waits for uploads, so this is safe.
  const model = editorModel();
  set({ draft: model ? syncAutoTitle(next, model) : next });
  schedulePreview();
}
export function retryUpload(id: string) {
  const src = sources.get(id);
  if (!src) return;
  set({ uploads: uploadsReduce(get().uploads, { type: 'retry', id }) });
  enqueue([{ clientId: id, source: src }]);
}
export function removeUpload(id: string) {
  const u = get().uploads.find(x => x.id === id);
  if (u?.preview) URL.revokeObjectURL(u.preview);
  sources.delete(id);
  set({ uploads: uploadsReduce(get().uploads, { type: 'remove', id }) });
}
export function clearSlot(slot: SlotId, index = 0) {
  update(d => {
    if (slot === 'stand') return { ...d, stand: setPointStandImage(d.stand, standLoc(d), null) };
    const ks = kindSet(d, d.activeKind);
    return { ...d, perKind: { ...d.perKind, [d.activeKind]: { ...ks, images: clearImage(ks.images, slot, index) } } };
  });
}

// ---- preview (P3-T7) ----

function schedulePreview() {
  if (previewTimer) clearTimeout(previewTimer);
  const d = get().draft;
  if (!d) return;
  const hasEdits = [d.stand, d.land].some(p => p.mode === 'existing' && p.edits);
  if (!hasEdits) { set({ preview: { state: 'idle' } }); return; }
  if (get().preview.state !== 'ok') set({ preview: { state: 'loading' } });
  previewTimer = setTimeout(() => void refreshPreview(), 400);
}
export async function refreshPreview(retried = false): Promise<void> {
  const d = get().draft, model = editorModel();
  if (!d || !model || !env) return;
  const req = previewRequest(d, model);
  const self = d.origin.kind === 'edit' ? [d.origin.lineupId] : [];
  const seq = ++previewSeq;
  let r: PreviewResult | undefined = previewCache.get(req.key);
  if (!r) { r = await runPreview(env.kernel, req); previewCache.set(req.key, r); }
  if (seq !== previewSeq || get().draft?.draftId !== d.draftId) return;
  if (r.state === 'stale') {
    if (retried) { set({ preview: { state: 'unknown' } }); return; }
    await env.ws.getState().refresh();
    return refreshPreview(true);
  }
  set({ preview: r.state === 'ok' ? { state: 'ok', others: othersAffected(r, self) ?? [] } : { state: 'unknown' } });
}

// ---- save (P3-T11 / P3-T12) ----

export async function save(opts: { leaving?: boolean } = {}): Promise<boolean> {
  const s = get(), e = need();
  if (!s.draft || s.saving) return false;
  if (isUploading(s.uploads) || hasFailedUpload(s.uploads)) return false;
  if (isWriteLocked() || s.refreshFailed) return false;
  const model = editorModel();
  if (!model) return false;
  let plan = s.plan, progress = s.progress;
  if (!plan || !progress || !isFrozen(progress)) {
    const built = buildSavePlan(s.draft, model);
    if (!built.ok) { set({ issues: built.issues, showIssues: true }); return false; }
    plan = built.plan; progress = null;
    set({ draft: built.draft });
  }
  const total = plan.commands.length;
  set({ saving: { done: progress?.done ?? 0, total }, banner: null, plan });
  appStore.getState().setWrite('writing');
  const onProgress = (p: SaveProgress) => set({ saving: { done: p.done, total }, progress: p });
  // Resume with the newest revision we know: the last step's result, or a later re-read (P3-T11 last rule).
  const out = progress ? await resumeSavePlan(plan, progress, e.kernel, { onProgress, revision: Math.max(progress.revision, e.ws.getState().revision) }) : await runSavePlan(plan, e.kernel, { onProgress });
  if (out.state === 'failed') {
    appStore.getState().setWrite('ready');
    const problem = classifySaveError(out.error);
    if (problem.state === 'stalePreview') { set({ saving: null, progress: out.progress }); return false; }
    const c = plan.commands[out.failedIndex];
    const groupsOnly = out.partial && !!c && (c.type === 'createGroup' || c.type === 'editGroup');
    set({ saving: null, progress: out.progress, banner: { type: 'problem', problem, message: out.partial || out.message.key !== 'save.nothingSaved' ? out.message : null, partial: out.partial, groupsOnly } });
    return false;
  }
  const saved = get().draft;
  if (saved) rememberDraft(saved, {
    location: id => model.view.locations.find(l => l.id === id) ?? null,
    techName: id => (isPendingTechnique(id) ? pendingTechniqueName(id) : [...model.view.techniqueTags, ...model.view.tags].find(x => x.id === id)?.name ?? ''),
  });
  // Committed: re-read; a failed re-read leaves the workspace in committedAwaitingRefresh (P3-T12).
  appStore.getState().setWrite('committedAwaitingRefresh');
  const r = await e.ws.getState().refresh(out.revision);
  const ids = plan.lineupIds, mode = plan.mode;
  const created = afterCreate;
  if (r !== 'accepted') {
    set({ refreshFailed: true });
    closeEditor(!!opts.leaving);
    return true;
  }
  appStore.getState().setWrite('ready');
  closeEditor(!!opts.leaving);
  // A lineup created from map notes goes back to the notes canvas instead of opening its card.
  if (created) created(ids);
  else if (!opts.leaving) e.onSaved(ids, mode);
  e.toast(ids.length > 1 ? e.text.savedN(ids.length) : e.text.saved);
  return true;
}
/** "先这样" after a partial save: drop the unfinished steps and close. */
export async function abandon(): Promise<void> {
  const s = get(), e = need();
  if (!s.plan || !s.progress) { closeEditor(true); return; }
  void abandonRemaining(s.plan, s.progress);
  const ids = s.plan.lineupIds, mode = s.plan.mode;
  const r = await e.ws.getState().refresh();
  if (r !== 'accepted') set({ refreshFailed: true });
  closeEditor(false);
  if (r === 'accepted' && s.progress.done > s.plan.mainIndex && s.plan.mainIndex >= 0) e.onSaved(ids, mode);
}
/** Conflict: "重新读取并保留我的修改". */
export async function reloadKeepMine(): Promise<void> {
  const s = get(), e = need();
  if (!s.draft) return;
  await e.ws.getState().refresh();
  const model = editorModel();
  if (!model) return;
  const d = s.draft;
  if (isFrozen(s.progress)) { set({ banner: null }); return; } // resume continues with the new revision
  if (d.origin.kind === 'edit') {
    const id = d.origin.lineupId;
    const rv = model.view.recipes.find(r => r.recipe.id === id);
    if (!rv) { set({ banner: { type: 'problem', problem: classifySaveError(toKernelError({ code: 'NOT_FOUND', message: 'deleted' })), message: null, partial: false, groupsOnly: false } }); return; }
    const { draft, overlaps } = rebaseDraft(d, { recipe: rv.recipe, stand: rv.stand, land: rv.land }, model);
    set({ draft: { ...draft, ids: d.ids }, plan: null, progress: null, banner: overlaps.length ? { type: 'overlaps', fields: overlaps } : null });
  } else set({ plan: null, progress: null, banner: null });
  previewCache.clear(); schedulePreview();
}
export const discardMine = () => closeEditor(true);
export function saveAsNew() {
  const d = get().draft;
  if (!d) return;
  set({ draft: draftAsNew(d), plan: null, progress: null, banner: null });
}
export function dropProtected() {
  const d = get().draft;
  if (!d) return;
  set({ draft: dropProtectedFields(d), plan: null, progress: null, banner: null });
  void save();
}
export async function reloadAfterCommit(): Promise<boolean> {
  const r = await need().ws.getState().refresh();
  if (r === 'accepted') { set({ refreshFailed: false }); appStore.getState().setWrite('ready'); return true; }
  return false;
}
export const answerReplace = (ok: boolean) => get().replaceAsk?.resolve(ok);

/** P3-T3 footer: delete (edit drafts only). */
export async function deleteLineup(): Promise<boolean> {
  const d = get().draft, e = need();
  if (!d || d.origin.kind !== 'edit') return false;
  const id = d.origin.lineupId;
  try {
    appStore.getState().setWrite('writing');
    const r = await runWrite(() => e.kernel.deleteRecipe({ expectedRevision: e.ws.getState().revision, recipeId: id, groupMembership: 'remove', updatedAt: Date.now() }));
    appStore.getState().setWrite('committedAwaitingRefresh');
    const ok = await e.ws.getState().refresh(r.revision);
    if (ok !== 'accepted') set({ refreshFailed: true }); else appStore.getState().setWrite('ready');
    closeEditor(false);
    return true;
  } catch (err) {
    appStore.getState().setWrite('ready');
    set({ banner: { type: 'problem', problem: classifySaveError(toKernelError(err)), message: null, partial: false, groupsOnly: false } });
    return false;
  }
}

// ---- helpers for the card ----

export const kindSetOf = (d: LineupDraft, k: Kind) => d.perKind[k] ?? emptyKindSet();
export { techniqueTagIds };
