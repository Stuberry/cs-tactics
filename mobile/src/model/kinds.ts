// P0-T9: kind order and text keys. Display words live in src/text/zh.ts (G-22).
import type { Kind } from '../../src-tauri/bindings/Kind';

export type { Kind };
export const PRIMARY_KINDS: readonly Kind[] = ['smoke', 'molotov', 'he', 'flash'];
export const MINOR_KINDS: readonly Kind[] = ['decoy', 'other'];
export const KIND_ORDER: readonly Kind[] = [...PRIMARY_KINDS, ...MINOR_KINDS];

export type KindTextKey = `kind.${Kind}`;
export const kindTextKey = (kind: Kind): KindTextKey => `kind.${kind}`;
export const isPrimaryKind = (kind: Kind): boolean => PRIMARY_KINDS.includes(kind);
/** Sort rank; unknown values sort last. */
export const kindRank = (kind: Kind): number => {
  const i = KIND_ORDER.indexOf(kind);
  return i < 0 ? KIND_ORDER.length : i;
};
