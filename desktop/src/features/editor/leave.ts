// 03 P3-T13: which leave actions need a confirmation, and the "changed fields" summary.
import type { FieldName } from './draft';

export type LeaveAction =
  | 'closeCard' | 'escape' | 'selectOtherLineup' | 'clickOtherMarker' | 'ctrlClickOther' | 'newLineup'
  | 'switchMap' | 'switchMode' | 'openLibrary' | 'closeWindow' | 'reloadPage'
  | 'changeFilter' | 'panZoom' | 'openFilterPanel' | 'openSearch' | 'switchTheme' | 'collapseList';

export const CONFIRMING: readonly LeaveAction[] = ['closeCard', 'escape', 'selectOtherLineup', 'clickOtherMarker', 'ctrlClickOther', 'newLineup', 'switchMap', 'switchMode', 'openLibrary', 'closeWindow', 'reloadPage'];
export const NON_CONFIRMING: readonly LeaveAction[] = ['changeFilter', 'panZoom', 'openFilterPanel', 'openSearch', 'switchTheme', 'collapseList'];

export type SaveRunState = { kind: 'idle' } | { kind: 'running'; remaining: number } | { kind: 'partial'; remaining: number };
export interface LeaveContext { dirty: boolean; save?: SaveRunState; /** Esc while a dropdown is open belongs to the dropdown. */ escInDropdown?: boolean }

export type LeaveDecision =
  | { confirm: false }
  | { confirm: true; dialog: LeaveDialog };
export interface LeaveDialog {
  title: 'leave.title';
  items: FieldName[]; more: number;
  /** Saving or partially saved: "还有 n 步没完成…" */
  remainingSteps: number | null;
  /** Right to left. */
  buttons: ['save', 'discard', 'continue'];
  defaultFocus: 'continue';
}

export function leaveSummary(fields: readonly FieldName[], max = 5): { items: FieldName[]; more: number } {
  return { items: fields.slice(0, max), more: Math.max(0, fields.length - max) };
}

export function decideLeave(action: LeaveAction, ctx: LeaveContext, changed: readonly FieldName[] = []): LeaveDecision {
  if (action === 'escape' && ctx.escInDropdown) return { confirm: false };
  if (!CONFIRMING.includes(action)) return { confirm: false };
  const save = ctx.save ?? { kind: 'idle' };
  const inFlight = save.kind !== 'idle';
  if (!ctx.dirty && !inFlight) return { confirm: false };
  const { items, more } = leaveSummary(changed);
  return { confirm: true, dialog: { title: 'leave.title', items, more, remainingSteps: inFlight ? save.remaining : null, buttons: ['save', 'discard', 'continue'], defaultFocus: 'continue' } };
}
/** Chose "保存" and saving failed: stay in the card, the leave action is void. */
export const afterSaveChoice = (saved: boolean) => (saved ? 'proceed' as const : 'stay' as const);
