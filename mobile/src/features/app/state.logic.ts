// P0-T10 pure state transitions (no React, no zustand) so Node can run them (G-20).
import { emptyFilter, type Filter } from '../filter/logic';
import { EMPTY_CARDS, type CardState } from '../cards/stack';
export type Screen = 'workspace' | 'library';
export type Mode = 'author' | 'present';

/** P5-T2: where the playlist came from (its heading). */
export type PresentSource =
  | { readonly type: 'group'; readonly groupId: string }
  | { readonly type: 'point'; readonly pointId: string; readonly role: 'stand' | 'land' }
  | { readonly type: 'filter' };
export interface Presenting { readonly playlist: readonly string[]; readonly index: number; readonly imageIndex: number; readonly source?: PresentSource | undefined }
export interface Reading { readonly presenting: Presenting | null }

export type PickStep = 'stand' | 'land' | 'aim';
export interface ScreenPoint { readonly x: number; readonly y: number }
export type InlineTarget = { readonly type: 'lineup' | 'point' | 'group'; readonly id: string; readonly field: string };

/** The single "what am I doing" value (G-19): at most one draft can exist. */
export type Task =
  | { readonly kind: 'none' }
  | { readonly kind: 'picking'; readonly draftId: string; readonly step: PickStep; readonly returnTo: 'editor' | 'new' }
  | { readonly kind: 'editingLineup'; readonly draftId: string }
  | { readonly kind: 'editingGroup'; readonly draftId: string }
  | { readonly kind: 'editingPoint'; readonly draftId: string }
  | { readonly kind: 'inlineEdit'; readonly target: InlineTarget }
  | { readonly kind: 'marquee'; readonly start: ScreenPoint; readonly current: ScreenPoint };

export type FilterState = Filter;
/** P2-T1 card stack. */
export type CardsState = CardState;

export interface Selection { readonly lineupId: string | null; readonly pointId: string | null; readonly groupId: string | null }
export type HoverSource = 'map' | 'list' | 'card';
export interface Hover { readonly pointId: string | null; readonly lineupId: string | null; readonly source: HoverSource | null }
export type WriteState = 'ready' | 'writing' | 'committedAwaitingRefresh';

export interface AppState {
  readonly screen: Screen;
  readonly mode: Mode;
  readonly reading: Reading;
  readonly task: Task;
  readonly filter: FilterState;
  readonly selection: Selection;
  readonly cards: CardsState;
  readonly hover: Hover;
  readonly write: WriteState;
}

export const NO_TASK: Task = { kind: 'none' };
export const EMPTY_SELECTION: Selection = { lineupId: null, pointId: null, groupId: null };
export const NO_HOVER: Hover = { pointId: null, lineupId: null, source: null };

export const initialAppState = (mode: Mode = 'author'): AppState => ({
  screen: 'workspace', mode, reading: { presenting: null }, task: NO_TASK, filter: emptyFilter,
  selection: EMPTY_SELECTION, cards: EMPTY_CARDS, hover: NO_HOVER, write: 'ready',
});

/** Map a knowledgeWrite state onto the `write` slice (`adoptedReady` is just ready again). */
export const writeFromKnowledge = (s: 'ready' | 'writing' | 'committedAwaitingRefresh' | 'adoptedReady'): WriteState => (s === 'adoptedReady' ? 'ready' : s);
/** Rule 3: every write entry is disabled unless ready. */
export const canWrite = (s: Pick<AppState, 'write'>) => s.write === 'ready';
export const hasDraft = (t: Task) => t.kind === 'picking' || t.kind === 'editingLineup' || t.kind === 'editingGroup' || t.kind === 'editingPoint' || t.kind === 'inlineEdit';

// Rule 1: task changes never touch reading/cards/selection/filter.
export const setTask = (s: AppState, task: Task): AppState => ({ ...s, task });
export const endTask = (s: AppState): AppState => ({ ...s, task: NO_TASK });

export const startPresenting = (s: AppState, playlist: readonly string[], index = 0, imageIndex = 0, source?: PresentSource): AppState =>
  playlist.length ? { ...s, reading: { presenting: { playlist, index: clamp(index, playlist.length), imageIndex: Math.max(0, imageIndex), ...(source ? { source } : {}) } } } : s;
/** Replace the whole presenting value (null exits); used after a data refresh prunes the playlist. */
export const setPresenting = (s: AppState, presenting: Presenting | null): AppState => (s.reading.presenting === presenting ? s : { ...s, reading: { presenting } });
export const presentGo = (s: AppState, index: number, imageIndex = 0): AppState => {
  const p = s.reading.presenting;
  return p ? { ...s, reading: { presenting: { ...p, index: clamp(index, p.playlist.length), imageIndex: Math.max(0, imageIndex) } } } : s;
};
export const presentImage = (s: AppState, imageIndex: number): AppState => {
  const p = s.reading.presenting;
  return p ? { ...s, reading: { presenting: { ...p, imageIndex: Math.max(0, imageIndex) } } } : s;
};
export const stopPresenting = (s: AppState): AppState => ({ ...s, reading: { presenting: null } });
const clamp = (i: number, n: number) => Math.min(Math.max(0, Math.trunc(i)), Math.max(0, n - 1));

export const select = (s: AppState, patch: Partial<Selection>): AppState => ({ ...s, selection: { ...s.selection, ...patch } });
export const setHover = (s: AppState, hover: Hover): AppState => ({ ...s, hover });
/** Only clear hover owned by `source`, so a late leave from the list does not wipe map hover. */
export const clearHover = (s: AppState, source: HoverSource): AppState => (s.hover.source === source ? { ...s, hover: NO_HOVER } : s);

/** Explicit cross-slice action (rule 4): switching maps clears cards, selection, hover and task. */
export const resetForMapSwitch = (s: AppState): AppState => ({ ...s, task: NO_TASK, cards: EMPTY_CARDS, selection: EMPTY_SELECTION, hover: NO_HOVER });

export interface LeaveGuard {
  /** True when the current task holds unsaved changes. */
  isDirty: () => boolean;
  /** Ask the user; resolve true to discard and continue, false for "keep editing". */
  confirm: () => boolean | Promise<boolean>;
}

/** Rule 2: run `next` only if there is nothing unsaved or the user agrees to leave. */
export async function requestLeave(next: () => void, guard: LeaveGuard): Promise<boolean> {
  if (guard.isDirty() && !(await guard.confirm())) return false;
  next();
  return true;
}
