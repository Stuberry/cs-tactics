// P0-T5 Toast queue rules. Pure.
export type ToastKind = 'success' | 'error' | 'info';
export interface ToastAction { label: string; run(): void }
export interface ToastItem { id: number; kind: ToastKind; text: string; at: number; action?: ToastAction | undefined; ms?: number | undefined }

export const TOAST_MAX = 3;
export const TOAST_SUCCESS_MS = 2400;
export const TOAST_DEDUPE_MS = 1000;

/** Adds a toast unless the same text was shown within 1s; keeps at most 3, newest last. */
export function toastPush(list: readonly ToastItem[], item: ToastItem, lastShown: Map<string, number>): ToastItem[] {
  const key = `${item.kind}:${item.text}`;
  const prev = lastShown.get(key);
  if (prev !== undefined && item.at - prev < TOAST_DEDUPE_MS) return [...list];
  lastShown.set(key, item.at);
  return [...list, item].slice(-TOAST_MAX);
}
