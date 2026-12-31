// 03 P3-T6: image slots, auto-distribution, and edit-in-place of attachment arrays. Pure.
import type { Attachment } from '../../../src-tauri/bindings/Attachment';
import type { MediaRef } from '../../../src-tauri/bindings/MediaRef';

export type ImageItem = { media: MediaRef; origin: number | null };
export interface KindImages { move: ImageItem | null; aim: ImageItem | null; detail: ImageItem | null; timing: ImageItem | null; effect: ImageItem[]; extra: ImageItem[] }
export type SinglePurpose = 'move' | 'aim' | 'detail' | 'timing';
export type ListPurpose = 'effect' | 'extra';
export type SlotId = 'stand' | SinglePurpose | ListPurpose;

export const SINGLE_PURPOSES: readonly SinglePurpose[] = ['move', 'aim', 'detail', 'timing'];
/** Fixed grid order (P3-T6 table). */
export const SLOT_ORDER: readonly SlotId[] = ['stand', 'move', 'aim', 'detail', 'timing', 'effect', 'extra'];
const MULTI_ORDER: readonly SlotId[] = ['stand', 'move', 'aim', 'detail', 'timing', 'effect', 'effect', 'extra', 'extra'];

export const emptyImages = (): KindImages => ({ move: null, aim: null, detail: null, timing: null, effect: [], extra: [] });

/** First attachment of each single purpose fills its slot; effect/extra keep array order. */
export function imagesFromAttachments(atts: readonly Attachment[]): KindImages {
  const out = emptyImages();
  atts.forEach((a, i) => {
    const item = { media: a.media, origin: i };
    if ((SINGLE_PURPOSES as readonly string[]).includes(a.purpose)) { const p = a.purpose as SinglePurpose; if (!out[p]) out[p] = item; }
    else if (a.purpose === 'effect' || a.purpose === 'extra') out[a.purpose].push(item);
  });
  return out;
}
/** Entries no slot shows: duplicate single-purpose ones and unknown purposes. Shown under "其它图片", kept verbatim. */
export function restAttachments(atts: readonly Attachment[]): { index: number; attachment: Attachment }[] {
  const shown = imagesFromAttachments(atts), used = new Set<number>();
  for (const p of SINGLE_PURPOSES) { const it = shown[p]; if (it?.origin != null) used.add(it.origin); }
  for (const it of [...shown.effect, ...shown.extra]) if (it.origin != null) used.add(it.origin);
  return atts.map((attachment, index) => ({ index, attachment })).filter(x => !used.has(x.index));
}

const key = (m: MediaRef) => `${m.hash}.${m.ext}`;

/**
 * Applies the slot state onto the ORIGINAL array: replace = swap that entry's media (label kept), clear = drop
 * that entry, reorder = permute only the moved entries among their own positions, add = append with label null.
 * Entries no slot owns (unknown purposes, duplicates) are untouched.
 */
export function applyImages(original: readonly Attachment[], images: KindImages): Attachment[] {
  const owned = new Set<number>();
  const before = imagesFromAttachments(original);
  for (const p of SINGLE_PURPOSES) { const it = before[p]; if (it?.origin != null) owned.add(it.origin); }
  for (const it of [...before.effect, ...before.extra]) if (it.origin != null) owned.add(it.origin);
  const result: (Attachment | null)[] = original.map(a => ({ ...a }));
  const kept = new Set<number>();
  const added: Attachment[] = [];
  const place = (purpose: string, it: ImageItem) => {
    if (it.origin != null && owned.has(it.origin) && original[it.origin]?.purpose === purpose) {
      kept.add(it.origin);
      result[it.origin] = { ...original[it.origin]!, media: it.media };
    } else added.push({ media: it.media, purpose, label: null });
  };
  for (const p of SINGLE_PURPOSES) { const it = images[p]; if (it) place(p, it); }
  for (const p of ['effect', 'extra'] as const) {
    const list = images[p];
    const positions = list.filter(it => it.origin != null && owned.has(it.origin) && original[it.origin]?.purpose === p).map(it => it.origin!).sort((a, b) => a - b);
    const entries = list.filter(it => it.origin != null && owned.has(it.origin) && original[it.origin]?.purpose === p)
      .map(it => ({ ...original[it.origin!]!, media: it.media }));
    positions.forEach((pos, i) => { result[pos] = entries[i]!; kept.add(pos); });
    for (const it of list) if (!(it.origin != null && owned.has(it.origin) && original[it.origin]?.purpose === p)) added.push({ media: it.media, purpose: p, label: null });
  }
  for (const i of owned) if (!kept.has(i)) result[i] = null;
  return [...result.filter((a): a is Attachment => a !== null), ...added];
}
/** New lineups: canonical order move, aim, detail, timing, effect..., extra... (P3-T6). */
export const attachmentsForNew = (images: KindImages): Attachment[] => applyImages([], images);

/** Point `stand` slot: first `stand` attachment; environment and other entries untouched. */
export function standImageOf(atts: readonly Attachment[]): MediaRef | null { return atts.find(a => a.purpose === 'stand')?.media ?? null; }
export function applyStandImage(atts: readonly Attachment[], media: MediaRef | null): Attachment[] {
  const i = atts.findIndex(a => a.purpose === 'stand');
  if (i < 0) return media ? [...atts.map(a => ({ ...a })), { media, purpose: 'stand', label: null }] : atts.map(a => ({ ...a }));
  if (!media) return atts.filter((_, j) => j !== i).map(a => ({ ...a }));
  return atts.map((a, j) => (j === i ? { ...a, media } : { ...a }));
}

// ---- auto-distribution ----

export interface SlotState { images: KindImages; standFilled: boolean; standEnabled: boolean; pending: readonly SlotId[] }

/** "未满": effect and extra are never full; the others are full once they have (or are receiving) an image. */
export function isFull(slot: SlotId, s: SlotState): boolean {
  if (slot === 'effect' || slot === 'extra') return false;
  if (s.pending.includes(slot)) return true;
  if (slot === 'stand') return s.standFilled || !s.standEnabled;
  return !!s.images[slot];
}
/** One image: the selected slot if not full, else the first empty of stand → timing, else effect. */
export function nextSlot(s: SlotState, selected: SlotId | null): SlotId {
  if (selected && !isFull(selected, s)) return selected;
  for (const slot of ['stand', 'move', 'aim', 'detail', 'timing'] as const) if (!isFull(slot, s)) return slot;
  return 'effect';
}
/** n images at once: fixed order regardless of what is filled; returns how many filled slots get replaced. */
export function distribute(n: number, s: SlotState, selected: SlotId | null): { slots: SlotId[]; replaces: number } {
  if (n <= 0) return { slots: [], replaces: 0 };
  if (n === 1) return { slots: [nextSlot(s, selected)], replaces: 0 };
  const slots: SlotId[] = [];
  for (let i = 0; i < n; i++) slots.push(MULTI_ORDER[Math.min(i, MULTI_ORDER.length - 1)]!);
  let replaces = 0;
  for (const slot of new Set(slots)) {
    if (slot === 'stand' ? s.standFilled : slot !== 'effect' && slot !== 'extra' && !!s.images[slot]) replaces++;
  }
  return { slots, replaces };
}
/** Puts an uploaded image into a slot of a KindSet (stand is handled on the point). Replace keeps the origin. */
export function putImage(images: KindImages, slot: Exclude<SlotId, 'stand'>, media: MediaRef): KindImages {
  if (slot === 'effect' || slot === 'extra') return { ...images, [slot]: [...images[slot], { media, origin: null }] };
  const cur = images[slot];
  return { ...images, [slot]: { media, origin: cur?.origin ?? null } };
}
export function clearImage(images: KindImages, slot: Exclude<SlotId, 'stand'>, index = 0): KindImages {
  if (slot === 'effect' || slot === 'extra') return { ...images, [slot]: images[slot].filter((_, i) => i !== index) };
  return { ...images, [slot]: null };
}
export function replaceListImage(images: KindImages, slot: ListPurpose, index: number, media: MediaRef): KindImages {
  return { ...images, [slot]: images[slot].map((it, i) => (i === index ? { media, origin: it.origin } : it)) };
}
/** Alt+←/→ or drag within one purpose. */
export function moveImage(images: KindImages, slot: ListPurpose, from: number, to: number): KindImages {
  const list = images[slot].slice();
  if (from < 0 || to < 0 || from >= list.length || to >= list.length || from === to) return images;
  const [it] = list.splice(from, 1); list.splice(to, 0, it!);
  return { ...images, [slot]: list };
}
export const sameMedia = (a: MediaRef | null | undefined, b: MediaRef | null | undefined) => (a && b ? key(a) === key(b) : a === b);
/** "已填 n / 总数" (P3-T3 tab suffix). */
export function filledCount(images: KindImages, standFilled: boolean): { filled: number; total: number } {
  const singles = SINGLE_PURPOSES.filter(p => images[p]).length;
  return { filled: (standFilled ? 1 : 0) + singles + images.effect.length + images.extra.length, total: 5 + images.effect.length + images.extra.length };
}
