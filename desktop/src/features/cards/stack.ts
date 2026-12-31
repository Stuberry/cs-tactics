// 02 P2-T1 card stack: pure state transitions (no React).
export type PointRole = 'stand' | 'land';
export type CardRef =
  | { readonly type: 'point'; readonly pointId: string; readonly role: PointRole }
  | { readonly type: 'lineup'; readonly lineupId: string }
  | { readonly type: 'group'; readonly groupId: string };

export interface CardState {
  /** Last entry is the card on screen. */
  readonly stack: readonly CardRef[];
  readonly pinned: boolean;
  /** Screen position (map-area pixels) after the pinned card was dragged; null = follow the anchor / dock. */
  readonly manualOffset: { readonly dx: number; readonly dy: number } | null;
  /** Selected row per point card, keyed by `cursorKey` (role:pointId, so a dual-role point keeps one per role). */
  readonly cursor: Readonly<Record<string, number>>;
}

export const MAX_DEPTH = 8;
export const EMPTY_CARDS: CardState = { stack: [], pinned: false, manualOffset: null, cursor: {} };

export const sameRef = (a: CardRef, b: CardRef): boolean =>
  a.type === 'point' ? b.type === 'point' && a.pointId === b.pointId && a.role === b.role
    : a.type === 'lineup' ? b.type === 'lineup' && a.lineupId === b.lineupId
      : b.type === 'group' && a.groupId === b.groupId;

export const current = (s: CardState): CardRef | null => s.stack[s.stack.length - 1] ?? null;
export const cursorKey = (pointId: string, role: PointRole) => `${role}:${pointId}`;

/** From the map or the list: a fresh stack of one; pin cleared. */
export const open = (s: CardState, ref: CardRef): CardState => ({ ...s, stack: [ref], pinned: false, manualOffset: null });

/** From a link inside a card: truncate to `ref` if already present, else append (oldest dropped beyond 8). */
export function push(s: CardState, ref: CardRef): CardState {
  const i = s.stack.findIndex(r => sameRef(r, ref));
  if (i >= 0) return { ...s, stack: s.stack.slice(0, i + 1) };
  const next = [...s.stack, ref];
  return { ...s, stack: next.length > MAX_DEPTH ? next.slice(next.length - MAX_DEPTH) : next };
}

export const close = (s: CardState): CardState => ({ ...s, stack: [], pinned: false, manualOffset: null });
export const back = (s: CardState): CardState => (s.stack.length <= 1 ? close(s) : { ...s, stack: s.stack.slice(0, -1) });
export const jumpTo = (s: CardState, index: number): CardState =>
  Number.isInteger(index) && index >= 0 && index < s.stack.length ? { ...s, stack: s.stack.slice(0, index + 1) } : s;
export const togglePin = (s: CardState): CardState => (s.pinned ? { ...s, pinned: false, manualOffset: null } : { ...s, pinned: true });
/** Only a pinned card can be dragged to a fixed spot. */
export const setManualOffset = (s: CardState, pos: { dx: number; dy: number } | null): CardState => (s.pinned || pos === null ? { ...s, manualOffset: pos } : s);
export const setCursor = (s: CardState, key: string, index: number): CardState =>
  s.cursor[key] === index ? s : { ...s, cursor: { ...s.cursor, [key]: Math.max(0, Math.trunc(index)) } };
/** Dual-role switch: replace the top point card's role in place. */
export function replaceTop(s: CardState, ref: CardRef): CardState {
  if (!s.stack.length) return s;
  return { ...s, stack: [...s.stack.slice(0, -1), ref] };
}

/** After a data refresh: the first layer whose object is gone, and everything above it, is removed. */
export function refresh(s: CardState, exists: (ref: CardRef) => boolean): CardState {
  const i = s.stack.findIndex(r => !exists(r));
  if (i < 0) return s;
  return i === 0 ? close(s) : { ...s, stack: s.stack.slice(0, i) };
}
