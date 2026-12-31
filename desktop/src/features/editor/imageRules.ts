// 03 P3-T9 / C-4: images are saved as given. Only non-PNG/JPEG/WebP sources (F-2: kernel accepts WebP natively) are converted (losslessly, to PNG);
// anything over the kernel limits (F-13) is rejected, never shrunk. The conversion itself needs a canvas and
// lives in the UI layer; this is only the decision.
export const IMAGE_LIMITS = { bytes: 20 * 1024 * 1024, side: 8192, pixels: 32_000_000, batch: 20, batchBytes: 100 * 1024 * 1024 } as const;

export interface ImageMeta { mime: string; bytes: number; width: number; height: number }
export type ImageDecision =
  | { action: 'asIs' }
  | { action: 'convertPng' }
  | { action: 'reject'; reason: 'notImage' | 'tooLarge' };

const SAVED_AS_IS = new Set(['image/png', 'image/jpeg', 'image/jpg', 'image/pjpeg', 'image/webp']);

export function classifyImage(meta: ImageMeta): ImageDecision {
  const mime = meta.mime.toLowerCase();
  if (!mime.startsWith('image/')) return { action: 'reject', reason: 'notImage' };
  const { width: w, height: h } = meta;
  if (!(w > 0) || !(h > 0)) return { action: 'reject', reason: 'notImage' };
  if (w > IMAGE_LIMITS.side || h > IMAGE_LIMITS.side || w * h > IMAGE_LIMITS.pixels) return { action: 'reject', reason: 'tooLarge' };
  if (SAVED_AS_IS.has(mime)) return meta.bytes > IMAGE_LIMITS.bytes ? { action: 'reject', reason: 'tooLarge' } : { action: 'asIs' };
  return { action: 'convertPng' };
}
/** After conversion the PNG can still exceed the byte limit. */
export const convertedTooLarge = (pngBytes: number) => pngBytes > IMAGE_LIMITS.bytes;
