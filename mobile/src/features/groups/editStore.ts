// 03 P4-T3 group editor controller: one form at a time, draft-protected like the lineup editor; writes go through the
// shared write lock (authoring store). Decisions live in ./editLogic.
import { createStore } from 'zustand/vanilla';
import { useStore } from 'zustand';
import type { GroupKind } from '../../../src-tauri/bindings/GroupKind';
import type { Side } from '../../../src-tauri/bindings/Side';
import type { GroupVM, WorkspaceModel } from '../../model/types';
import type { WorkspaceStore } from '../../query/workspace';
import type { Kernel } from '../../kernel/client';
import { appStore } from '../app';
import { askLeave, authorWrite, canWriteNow } from '../authoring/store';
import { zh } from '../../text/zh';
import { changedGroupFields, emptyForm, formOf, groupPatch, membersOf, parentsOf, type GroupForm, type MemberRow } from './editLogic';

const t = zh.groupEdit;

export interface GroupEditOpen {
  readonly groupId: string | null;
  /** Snapshot of the group when the editor opened (null = new). */
  readonly original: GroupVM | null;
  readonly form: GroupForm;
  readonly saving: boolean;
  readonly error: string | null;
  readonly deleteAsk: { parents: number } | null;
}
export interface GroupEditState { readonly open: GroupEditOpen | null }
export const groupEditStore = createStore<GroupEditState>(() => ({ open: null }));
export const useGroupEdit = <T,>(sel: (s: GroupEditState) => T) => useStore(groupEditStore, sel);
const get = () => groupEditStore.getState().open;
const put = (p: Partial<GroupEditOpen>) => { const o = get(); if (o) groupEditStore.setState({ open: { ...o, ...p } }); };

export interface GroupEditEnv {
  kernel: Kernel;
  ws: WorkspaceStore;
  toast(text: string, kind?: 'success' | 'error' | 'info'): void;
  onSaved(groupId: string): void;
  onDeleted(groupId: string): void;
}
let env: GroupEditEnv | null = null;
export function configureGroupEdit(e: GroupEditEnv) { env = e; }
const need = () => { if (!env) throw new Error('group edit not configured'); return env; };

let seq = 0;
export const rowKey = () => `row${++seq}`;

export type GroupEditEntry = { type: 'edit'; groupId: string } | { type: 'new'; kind: GroupKind; side: Side; rows?: readonly MemberRow[] };
export function openGroupEdit(model: WorkspaceModel, entry: GroupEditEntry): boolean {
  if (get() || !canWriteNow()) return false;
  if (entry.type === 'edit') {
    const g = model.groupById.get(entry.groupId);
    if (!g) return false;
    groupEditStore.setState({ open: { groupId: g.id, original: g, form: formOf(g, rowKey), saving: false, error: null, deleteAsk: null } });
  } else {
    groupEditStore.setState({ open: { groupId: null, original: null, form: emptyForm(entry.kind, entry.side, entry.rows ?? []), saving: false, error: null, deleteAsk: null } });
  }
  appStore.getState().setTask({ kind: 'editingGroup', draftId: `group:${entry.type === 'edit' ? entry.groupId : 'new'}` });
  return true;
}
export function closeGroupEdit() {
  if (!get()) return;
  groupEditStore.setState({ open: null });
  if (appStore.getState().task.kind === 'editingGroup') appStore.getState().endTask();
}
export function updateForm(fn: (f: GroupForm) => GroupForm) {
  const o = get();
  if (o && !o.saving) put({ form: fn(o.form), error: null });
}
export const groupEditDirty = () => { const o = get(); return !!o && changedGroupFields(o.form, o.original).length > 0; };

/** Draft protection (P4-T3 "同样受草稿保护"): resolves true when the editor is gone. */
export async function leaveGroupEdit(): Promise<boolean> {
  const o = get();
  if (!o) return true;
  if (o.saving) return false;
  const fields = changedGroupFields(o.form, o.original);
  if (!fields.length) { closeGroupEdit(); return true; }
  const c = await askLeave(fields.map(f => t.field[f]));
  if (c === 'continue') return false;
  if (c === 'discard') { closeGroupEdit(); return true; }
  return saveGroupEdit();
}

const errorText = (code: string) => (code === 'CYCLE' ? t.cycle : code === 'CONFLICT' ? zh.editor['conflict.changedElsewhere'] : code === 'CROSS_MAP' ? t.crossMap : t.saveFailed);

export async function saveGroupEdit(): Promise<boolean> {
  const o = get(), e = need();
  if (!o || o.saving) return false;
  const name = o.form.name.trim();
  if (!name) { put({ error: t.nameRequired }); return false; }
  if (!canWriteNow()) { put({ error: t.busy }); return false; }
  const mapId = e.ws.getState().mapId;
  if (!mapId) return false;
  let id = o.groupId;
  if (o.original) {
    const patch = groupPatch(o.form, o.original);
    if (!Object.keys(patch).length) { closeGroupEdit(); return true; }
    put({ saving: true, error: null });
    const out = await authorWrite(rev => e.kernel.editGroup({ expectedRevision: rev, groupId: o.original!.id, patch, updatedAt: Date.now() }));
    if (!out.ok) { put({ saving: false, error: errorText(out.error.code) }); return false; }
  } else {
    id = crypto.randomUUID();
    put({ saving: true, error: null });
    const brief = o.form.brief.trim();
    const out = await authorWrite(rev => e.kernel.createGroup({ expectedRevision: rev, id: id!, mapId, kind: o.form.kind, name, side: o.form.side, brief: brief || null, members: membersOf(o.form.rows), createdAt: Date.now() }));
    if (!out.ok) { put({ saving: false, error: errorText(out.error.code) }); return false; }
  }
  closeGroupEdit();
  e.toast(t.saved);
  e.onSaved(id!);
  return true;
}

export function askDeleteGroup(model: WorkspaceModel) {
  const o = get();
  if (o?.groupId) put({ deleteAsk: { parents: parentsOf(model, o.groupId).length } });
}
export const cancelDeleteGroup = () => put({ deleteAsk: null });
/** Rule 7: parentMembership 'remove'; the lineups inside stay. */
export async function deleteGroupNow(): Promise<boolean> {
  const o = get(), e = need();
  if (!o?.groupId || o.saving) return false;
  const groupId = o.groupId;
  put({ saving: true, deleteAsk: null, error: null });
  const out = await authorWrite(rev => e.kernel.deleteGroup({ expectedRevision: rev, groupId, parentMembership: 'remove', updatedAt: Date.now() }));
  if (!out.ok) { put({ saving: false, error: errorText(out.error.code) }); return false; }
  closeGroupEdit();
  e.toast(t.deleted);
  e.onDeleted(groupId);
  return true;
}
