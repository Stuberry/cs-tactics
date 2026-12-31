// P0-T5 Sheet snapping. Pure.
export type SheetSnap = 'collapsed' | 'half' | 'full';
export const SHEET_ORDER: readonly SheetSnap[] = ['collapsed', 'half', 'full'];
export const SHEET_HEADER = 56;

export function sheetHeight(snap: SheetSnap, viewport: number, halfRatio = 0.4): number {
  return snap === 'collapsed' ? SHEET_HEADER : snap === 'half' ? viewport * halfRatio : viewport * 0.9;
}

/** Release: a deliberate flick moves at least one snap in its direction, else nearest snap. */
export function sheetRelease(from: SheetSnap, height: number, viewport: number, velocityDown: number, halfRatio?: number): SheetSnap {

  let best: SheetSnap = 'collapsed', d = Infinity;
  for (const s of SHEET_ORDER) { const dd = Math.abs(sheetHeight(s, viewport, halfRatio) - height); if (dd < d) { d = dd; best = s; } }
  if (velocityDown > 0.6 && SHEET_ORDER.indexOf(best) >= SHEET_ORDER.indexOf(from)) return sheetStep(from, -1);
  if (velocityDown < -0.6 && SHEET_ORDER.indexOf(best) <= SHEET_ORDER.indexOf(from)) return sheetStep(from, 1);
  return best;
}

export function sheetStep(from: SheetSnap, dir: 1 | -1): SheetSnap {
  const i = Math.min(SHEET_ORDER.length - 1, Math.max(0, SHEET_ORDER.indexOf(from) + dir));
  return SHEET_ORDER[i] ?? from;
}
