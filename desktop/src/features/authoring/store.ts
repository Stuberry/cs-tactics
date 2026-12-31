// 03 P3-T14 / P3-T15 controller: copy / delete / point edit / move / inline edit. Sequences kernel writes through the one
// write lock and the shared `write` slice (rule 6 of P3-T15); every decision comes from ./logic.
import { createStore } from 'zustand/vanilla';
import { useStore } from 'zustand';
import type { Kernel } from '../../kernel/client';
import { toKernelError, type KernelError } from '../../kernel/errors';
import { isWriteLocked, runWrite } from '../../kernel/writeLock';
import type { WorkspaceStore } from '../../query/workspace';
import type { MutationResult } from '../../../src-tauri/bindings/MutationResult';
import type { Coordinate } from '../../../src-tauri/bindings/Coordinate';
import type { MediaRef } from '../../../src-tauri/bindings/MediaRef';
import type { WorkspaceView } from '../../../src-tauri/bindings/WorkspaceView';
import type { ToastAction } from '../../ui/toastLogic';
import { appStore } from '../app';
import * as Cards from '../cards/stack';
import { editorStore, hasDraft, prepareImage } from '../editor/useEditor';
import { pointPatch } from '../editor/save';
import type { PointEdits } from '../editor/draft';
import { existingTitles } from '../editor/title';
import { zh } from '../../text/zh';
import { rememberAll } from '../recent/recent';
import {
  aimMoveInput, cloneLocations, inlineImageCommand, type InlineImageRef, copyTitle, currentValue, inlineCommand, inlineKey, moveDecision, moveInput, orphansAfterDelete, placeable, soloMoveInput,
  type CopyStrategy, type InlineCommand, type InlineRef,
} from './logic';

const t = zh.authoring;

export type MoveChoice = 'all' | 'solo' | 'cancel';
export type Dialog =
  | { type: 'copy'; lineupId: string; title: string; strategy: CopyStrategy; busy: boolean }
  | { type: 'deleteLineup'; lineupId: string; busy: boolean }
  | { type: 'deletePoint'; pointId: string; busy: boolean }
  | { type: 'move'; count: number; canSolo: boolean; resolve(choice: MoveChoice): void };
export interface PointEditState { pointId: string; edits: PointEdits; suggested: string[] | null; saving: boolean; error: string | null }
export interface InlineState {
  ref: InlineRef; key: string; value: string; initial: string; independent: boolean;
  status: 'editing' | 'saving' | 'failed' | 'conflict'; error: string | null; theirs: string | null;
}
export type LeaveChoice = 'save' | 'discard' | 'continue';
/** Unsaved-change confirm for the small cards (point editor, group editor): same three buttons as the lineup editor. */
export interface LeaveAsk { items: string[]; resolve(choice: LeaveChoice): void }
/** Map placement for one point without coordinates (P6-T2 去地图上定位). */
export interface PlacingState { pointId: string; name: string; saving: boolean }
export interface AuthoringState { dialog: Dialog | null; pointEdit: PointEditState | null; inline: InlineState | null; leaveAsk: LeaveAsk | null; placing: PlacingState | null }

export const authoringStore = createStore<AuthoringState>()(() => ({ dialog: null, pointEdit: null, inline: null, leaveAsk: null, placing: null }));
export const useAuthoring = <T,>(sel: (s: AuthoringState) => T): T => useStore(authoringStore, sel);
const get = () => authoringStore.getState();
const set = (p: Partial<AuthoringState>) => authoringStore.setState(p);

export interface AuthoringEnv {
  kernel: Kernel;
  ws: WorkspaceStore;
  toast(text: string, kind?: 'success' | 'error' | 'info', opts?: { action?: ToastAction; ms?: number }): void;
  /** After copy: open the copy's card. */
  openLineup(id: string): void;
}
let env: AuthoringEnv | null = null;
export function configureAuthoring(e: AuthoringEnv) { env = e; }
const need = () => { if (!env) throw new Error('authoring not configured'); return env; };
const view = (): WorkspaceView | null => env?.ws.getState().view ?? null;
export const currentView = view;
const revision = () => need().ws.getState().revision;

/** Every write entry here is closed while another write runs or a refresh is pending (P3-T12). */
export const canWriteNow = () => appStore.getState().write === 'ready' && !isWriteLocked() && !editorStore.getState().refreshFailed;

type WriteOut = { ok: true; result: MutationResult } | { ok: false; error: KernelError };
/** One kernel write + re-read; a failed re-read leaves the workspace in "saved, not refreshed" (shared banner). */
export async function authorWrite(fn: (rev: number) => Promise<MutationResult>): Promise<WriteOut> { return write(fn); }
async function write(fn: (rev: number) => Promise<MutationResult>): Promise<WriteOut> {
  const e = need(), app = appStore.getState();
  app.setWrite('writing');
  let result: MutationResult;
  try { result = await runWrite(() => fn(revision())); }
  catch (err) { app.setWrite('ready'); return { ok: false, error: toKernelError(err) }; }
  app.setWrite('committedAwaitingRefresh');
  const r = await e.ws.getState().refresh(result.revision);
  if (r !== 'accepted') { editorStore.setState({ refreshFailed: true }); return { ok: true, result }; }
  app.setWrite('ready');
  return { ok: true, result };
}

// ---- copy ----

export function openCopy(lineupId: string) {
  const v = view();
  const r = v?.recipes.find(x => x.recipe.id === lineupId)?.recipe;
  if (!v || !r || !canWriteNow()) return;
  set({ dialog: { type: 'copy', lineupId, title: copyTitle(r.title, existingTitles(v, null)), strategy: 'shared', busy: false } });
}
export const setCopy = (p: { title?: string; strategy?: CopyStrategy }) => { const d = get().dialog; if (d?.type === 'copy') set({ dialog: { ...d, ...p } }); };
export async function submitCopy(): Promise<boolean> {
  const d = get().dialog, v = view();
  if (d?.type !== 'copy' || d.busy || !v) return false;
  const r = v.recipes.find(x => x.recipe.id === d.lineupId)?.recipe;
  if (!r) return false;
  set({ dialog: { ...d, busy: true } });
  const id = crypto.randomUUID(), now = Date.now();
  const locations = cloneLocations(d.strategy, r, () => crypto.randomUUID());
  const out = await write(rev => need().kernel.cloneRecipe({ expectedRevision: rev, sourceRecipeId: r.id, newRecipeId: id, title: d.title.trim() || r.title, locations, createdAt: now }));
  if (!out.ok) { set({ dialog: { ...d, busy: false } }); need().toast(t.copyFailed, 'error'); return false; }
  set({ dialog: null });
  need().openLineup(id);
  need().toast(t.copied);
  return true;
}

// ---- delete lineup / point ----

export function openDeleteLineup(lineupId: string) { if (canWriteNow()) set({ dialog: { type: 'deleteLineup', lineupId, busy: false } }); }
export async function submitDeleteLineup(): Promise<boolean> {
  const d = get().dialog, v = view();
  if (d?.type !== 'deleteLineup' || d.busy || !v) return false;
  const orphans = orphansAfterDelete(v, d.lineupId);
  set({ dialog: { ...d, busy: true } });
  const out = await write(rev => need().kernel.deleteRecipe({ expectedRevision: rev, recipeId: d.lineupId, groupMembership: 'remove', updatedAt: Date.now() }));
  if (!out.ok) { set({ dialog: { ...d, busy: false } }); need().toast(t.deleteFailed, 'error'); return false; }
  set({ dialog: null });
  const app = appStore.getState();
  if (app.selection.lineupId === d.lineupId) app.select({ lineupId: null });
  // Kernel policy: points left without lineups stay; offer deleting one for 5s (P3-T14).
  const o = orphans[0];
  if (o) need().toast(t.orphan(o.name || zh.cards.unset), 'info', { ms: 5000, action: { label: t.deleteOrphan, run: () => void deletePointNow(o.id) } });
  else need().toast(t.deleted);
  return true;
}
export function openDeletePoint(pointId: string) { if (canWriteNow()) set({ dialog: { type: 'deletePoint', pointId, busy: false } }); }
export async function submitDeletePoint(): Promise<boolean> {
  const d = get().dialog;
  if (d?.type !== 'deletePoint' || d.busy) return false;
  set({ dialog: { ...d, busy: true } });
  const ok = await deletePointNow(d.pointId);
  set({ dialog: null });
  return ok;
}
async function deletePointNow(pointId: string): Promise<boolean> {
  if (!canWriteNow()) return false;
  const out = await write(rev => need().kernel.deleteLocationUnreferenced({ expectedRevision: rev, locationId: pointId }));
  if (!out.ok) {
    if (out.error.code === 'IN_USE') { need().toast(t.pointInUse, 'error'); await need().ws.getState().refresh(); }
    else need().toast(t.pointDeleteFailed, 'error');
    return false;
  }
  appStore.getState().updateCards(c => Cards.refresh(c, r => r.type !== 'point' || r.pointId !== pointId));
  need().toast(t.pointDeleted);
  return true;
}
export const closeDialog = () => { const d = get().dialog; if (d?.type === 'move') d.resolve('cancel'); else if (!d || !('busy' in d) || !d.busy) set({ dialog: null }); };
export const answerMove = (choice: MoveChoice) => { const d = get().dialog; if (d?.type === 'move') { set({ dialog: null }); d.resolve(choice); } };

// ---- point edit card ----

export function openPointEdit(pointId: string) {
  const v = view();
  if (!v || !v.locations.some(l => l.id === pointId) || hasDraft() || get().pointEdit || !canWriteNow()) return;
  cancelInline();
  set({ pointEdit: { pointId, edits: {}, suggested: null, saving: false, error: null } });
  appStore.getState().setTask({ kind: 'editingPoint', draftId: `point:${pointId}` });
}
export const setPointEdit = (p: Partial<Pick<PointEditState, 'edits' | 'suggested'>>) => {
  const s = get().pointEdit;
  if (s && !s.saving) set({ pointEdit: { ...s, ...p, edits: { ...s.edits, ...(p.edits ?? {}) }, error: null } });
};
export function closePointEdit() {
  if (!get().pointEdit) return;
  set({ pointEdit: null });
  if (appStore.getState().task.kind === 'editingPoint') appStore.getState().endTask();
}
export const pointEditDirty = () => {
  const s = get().pointEdit, loc = view()?.locations.find(l => l.id === s?.pointId);
  return !!s && !!loc && (Object.keys(pointPatch(loc, s.edits)).length > 0 || s.suggested !== null);
};
/** Asks "还有没保存的修改" (保存 / 不保存 / 继续编辑). */
export async function askLeave(items: string[]): Promise<LeaveChoice> {
  const cur = get().leaveAsk;
  if (cur) return 'continue';
  const choice = await new Promise<LeaveChoice>(resolve => set({ leaveAsk: { items, resolve } }));
  set({ leaveAsk: null });
  return choice;
}
export const answerAuthoringLeave = (c: LeaveChoice) => get().leaveAsk?.resolve(c);
/** W4-B: closing the point editor with changes asks first; resolves true when it is closed. */
export async function leavePointEdit(): Promise<boolean> {
  const s = get().pointEdit;
  if (!s) return true;
  if (s.saving) return false;
  if (!pointEditDirty()) { closePointEdit(); return true; }
  const loc = view()?.locations.find(l => l.id === s.pointId);
  const items = loc ? Object.keys(pointPatch(loc, s.edits)).map(k => t.pointField[k as keyof typeof t.pointField] ?? k) : [];
  if (s.suggested !== null && !items.includes(t.pointField.suggestedTechniqueTagIds)) items.push(t.pointField.suggestedTechniqueTagIds);
  const c = await askLeave([...new Set(items)]);
  if (c === 'continue') return false;
  if (c === 'discard') { closePointEdit(); return true; }
  return savePointEdit();
}
export async function savePointEdit(): Promise<boolean> {
  const s = get().pointEdit, loc = view()?.locations.find(l => l.id === s?.pointId);
  if (!s || !loc || s.saving) return false;
  const patch = pointPatch(loc, s.edits);
  const sameSug = JSON.stringify(s.suggested ?? null) === JSON.stringify(loc.suggestedTechniqueTagIds ?? []);
  if (s.suggested !== null && !sameSug) patch.suggestedTechniqueTagIds = s.suggested.length ? { op: 'set', value: s.suggested } : { op: 'clear' };
  if (!Object.keys(patch).length) { closePointEdit(); return true; }
  if (!canWriteNow()) return false;
  set({ pointEdit: { ...s, saving: true, error: null } });
  const out = await write(rev => need().kernel.editLocation({ expectedRevision: rev, locationId: loc.id, patch, updatedAt: Date.now() }));
  if (!out.ok) { set({ pointEdit: { ...s, saving: false, error: out.error.code === 'CONFLICT' ? zh.editor['conflict.changedElsewhere'] : t.pointSaveFailed } }); if (out.error.code === 'CONFLICT') await need().ws.getState().refresh(); return false; }
  rememberAll([['pointName', s.edits.name ?? ''], ['pointEffect', s.edits.effect ?? ''], ['pointNote', s.edits.note ?? '']]);
  closePointEdit();
  need().toast(t.pointSaved);
  return true;
}
export async function uploadStandImage(src: { kind: 'path'; path: string } | { kind: 'blob'; blob: Blob }): Promise<MediaRef | null> {
  const r = await need().kernel.importImages([{ clientId: 'point-edit', source: src }]).catch(() => null);
  return r?.[0]?.media ?? null;
}

// ---- single-point placement (P6-T2 去地图上定位) ----

export function startPlacing(pointId: string): boolean {
  const loc = view()?.locations.find(l => l.id === pointId);
  if (!loc || !canWriteNow()) return false;
  set({ placing: { pointId, name: loc.name, saving: false } });
  return true;
}
export const cancelPlacing = () => { if (!get().placing?.saving) set({ placing: null }); };
/** Writes the coordinate through edit_location (CAS revision). Resolves the point id when placed, null otherwise. */
export async function placeAt(c: Coordinate): Promise<string | null> {
  const s = get().placing;
  if (!s || s.saving || !placeable(c) || !canWriteNow()) return null;
  set({ placing: { ...s, saving: true } });
  const e = need();
  const out = await write(rev => e.kernel.editLocation(moveInput(s.pointId, c, rev, Date.now())));
  if (!out.ok) { set({ placing: { ...s, saving: false } }); e.toast(t.placeFailed, 'error'); if (out.error.code === 'CONFLICT') await e.ws.getState().refresh(); return null; }
  set({ placing: null });
  e.toast(t.placed);
  return s.pointId;
}

// ---- drag to move (P3-T14) ----

/** Resolves true when the point now sits at `c` (saved), false when it goes back. */
export async function movePoint(pointId: string, c: Coordinate, selectedLineupId: string | null): Promise<boolean> {
  const e = need(), v = view();
  if (!v || !canWriteNow()) return false;
  const now = Date.now();
  let affected: string[];
  try { affected = (await e.kernel.previewEditLocation(moveInput(pointId, c, revision(), now))).affectedRecipeIds; }
  catch { e.toast(t.moveFailed, 'error'); return false; }
  const selected = selectedLineupId ? v.recipes.find(x => x.recipe.id === selectedLineupId)?.recipe ?? null : null;
  const decision = moveDecision(affected, selected, pointId);
  let choice: MoveChoice = 'all';
  if (decision.type === 'ask') choice = await new Promise<MoveChoice>(resolve => set({ dialog: { type: 'move', count: decision.count, canSolo: decision.canSolo, resolve } }));
  if (choice === 'cancel') return false;
  const out = choice === 'solo' && selected
    ? await write(rev => e.kernel.editRecipe(soloMoveInput(selected, pointId, c, crypto.randomUUID(), rev, Date.now())))
    : await write(rev => e.kernel.editLocation(moveInput(pointId, c, rev, Date.now())));
  if (!out.ok) { e.toast(t.moveFailed, 'error'); return false; }
  e.toast(t.moved);
  return true;
}
export async function moveAim(lineupId: string, c: Coordinate): Promise<boolean> {
  const e = need(), r = view()?.recipes.find(x => x.recipe.id === lineupId)?.recipe;
  if (!r || !canWriteNow()) return false;
  const out = await write(rev => e.kernel.editRecipe(aimMoveInput(r, c, rev, Date.now())));
  if (!out.ok) { e.toast(t.moveFailed, 'error'); return false; }
  e.toast(t.aimMoved);
  return true;
}

// ---- inline edit (P3-T15) ----

/** Rule 7: no inline edit while an editor draft (or the point editor) exists. */
export const inlineAllowed = () => !hasDraft() && !get().pointEdit && appStore.getState().task.kind !== 'editingGroup' && appStore.getState().write !== 'committedAwaitingRefresh' && !editorStore.getState().refreshFailed;

export async function startInline(ref: InlineRef): Promise<void> {
  const v = view();
  if (!v || !inlineAllowed()) return;
  const cur = get().inline;
  if (cur?.key === inlineKey(ref)) return;
  // Rule 1: the current one is handled as "clicked elsewhere" (commit) first.
  if (cur) { await commitInline(); if (get().inline) return; }
  const value = currentValue(v, ref);
  if (value === null) return;
  set({ inline: { ref, key: inlineKey(ref), value, initial: value, independent: false, status: 'editing', error: null, theirs: null } });
  appStore.getState().setTask({ kind: 'inlineEdit', target: { type: ref.type, id: ref.id, field: ref.field } });
}
export const setInline = (p: Partial<Pick<InlineState, 'value' | 'independent'>>) => {
  const s = get().inline;
  if (s && s.status !== 'saving') set({ inline: { ...s, ...p, status: s.status === 'conflict' ? 'conflict' : 'editing', error: s.status === 'conflict' ? s.error : null } });
};
export function cancelInline() {
  if (!get().inline || get().inline?.status === 'saving') return;
  set({ inline: null });
  if (appStore.getState().task.kind === 'inlineEdit') appStore.getState().endTask();
}
function send(c: InlineCommand, rev: number): Promise<MutationResult> {
  const k = need().kernel;
  if (c.type === 'editRecipe') return k.editRecipe({ ...c.input, expectedRevision: rev });
  if (c.type === 'editLocation') return k.editLocation({ ...c.input, expectedRevision: rev });
  return k.editGroup({ ...c.input, expectedRevision: rev });
}

/** Rule 3/5: commit; unchanged -> no request; failure keeps the input; conflict -> re-read, auto-retry once if untouched elsewhere. */
export async function commitInline(opts: { then?: InlineRef } = {}): Promise<boolean> {
  const s = get().inline, v = view();
  if (!s || !v || s.status === 'saving') return false;
  const ctxFor = (rev: number) => ({ revision: rev, now: Date.now(), uuid: () => crypto.randomUUID(), independent: s.independent });
  const built = inlineCommand(v, s.ref, s.value, ctxFor(revision()));
  if (!built.ok) {
    if (built.reason === 'missing') { cancelInline(); return false; }
    set({ inline: { ...s, status: 'failed', error: t.inlineBadTime } });
    return false;
  }
  if (!built.command) { finishInline(opts.then); return true; }
  if (!canWriteNow()) { set({ inline: { ...s, status: 'failed', error: t.inlineFailed } }); return false; }
  set({ inline: { ...s, status: 'saving', error: null } });
  let out = await write(rev => send(built.command!, rev));
  if (!out.ok && out.error.code === 'CONFLICT') {
    await need().ws.getState().refresh();
    const nv = view();
    const now = nv ? currentValue(nv, s.ref) : null;
    if (nv && now !== null && now === s.initial) {
      const again = inlineCommand(nv, s.ref, s.value, ctxFor(revision()));
      if (again.ok && again.command) out = await write(rev => send(again.command!, rev));
      else if (again.ok) { finishInline(opts.then); return true; }
    } else if (now !== null) {
      set({ inline: { ...s, status: 'conflict', error: null, theirs: now } });
      return false;
    }
  }
  if (!out.ok) { set({ inline: { ...s, status: 'failed', error: t.inlineFailed } }); return false; }
  finishInline(opts.then);
  return true;
}
function finishInline(then?: InlineRef) {
  set({ inline: null });
  if (appStore.getState().task.kind === 'inlineEdit') appStore.getState().endTask();
  if (then) void startInline(then);
}
/** Conflict choice: "用我的" re-bases on the new value and saves mine; "用新的" keeps theirs. */
export function resolveInlineConflict(mine: boolean) {
  const s = get().inline;
  if (!s || s.status !== 'conflict' || s.theirs === null) return;
  if (!mine) { cancelInline(); return; }
  set({ inline: { ...s, initial: s.theirs, theirs: null, status: 'editing' } });
  void commitInline();
}

// ---- inline image (P3-T15): 替换 / 粘贴 / 清除 ----

/** `file` replaces the image (same accept / convert rules as the editor), null clears it. Resolves true when saved. */
export async function inlineImage(ref: InlineImageRef, file: File | null): Promise<boolean> {
  if (!inlineAllowed() || !canWriteNow()) return false;
  let media: MediaRef | null = null;
  if (file) {
    const prep = await prepareImage({ kind: 'file', file });
    if (!prep.ok) { need().toast(prep.message, 'error'); return false; }
    if (prep.preview) URL.revokeObjectURL(prep.preview);
    const r = await need().kernel.importImages([{ clientId: 'inline-image', source: prep.input }]).catch(() => null);
    media = r?.[0]?.media ?? null;
    if (!media) { need().toast(t.imageFailed, 'error'); return false; }
  }
  const v = view();
  const c = v ? inlineImageCommand(v, ref, media, { revision: revision(), now: Date.now() }) : null;
  if (!c) return false;
  const out = await write(rev => send(c, rev));
  if (!out.ok) { need().toast(out.error.code === 'CONFLICT' ? zh.editor['conflict.changedElsewhere'] : t.imageFailed, 'error'); if (out.error.code === 'CONFLICT') await need().ws.getState().refresh(); return false; }
  need().toast(file ? t.imageReplaced : t.imageCleared);
  return true;
}
