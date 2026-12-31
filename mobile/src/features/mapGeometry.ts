import type { Coordinate } from '../../src-tauri/bindings/Coordinate';
export type ScreenRect = { left: number; top: number; width: number; height: number };
/** Map a screen point into the visible image; reject degenerate or non-finite geometry. */
export function screenToNormalized(x: number, y: number, rect: ScreenRect): Coordinate | null {
  if (![x, y, rect.left, rect.top, rect.width, rect.height].every(Number.isFinite) || rect.width <= 0 || rect.height <= 0) return null;
  return { x: Math.max(0, Math.min(1, (x - rect.left) / rect.width)), y: Math.max(0, Math.min(1, (y - rect.top) / rect.height)) };
}
export function normalizedToScreen(c: Coordinate, rect: ScreenRect): { x: number; y: number } | null {
  if (![c.x, c.y, rect.left, rect.top, rect.width, rect.height].every(Number.isFinite) || rect.width <= 0 || rect.height <= 0 || c.x < 0 || c.x > 1 || c.y < 0 || c.y > 1) return null;
  return { x: rect.left + c.x * rect.width, y: rect.top + c.y * rect.height };
}

/** A valid reference frame governs display; otherwise fall back to the image's own pixels. */
export function mapDisplayAspect(width: number | null | undefined, height: number | null | undefined, imageWidth: number, imageHeight: number): { ratio: number; source: 'reference' | 'image' } | null {
  if (width != null && height != null && Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0 && Number.isFinite(width / height) && width / height > 0) return { ratio: width / height, source: 'reference' };
  if (Number.isFinite(imageWidth) && Number.isFinite(imageHeight) && imageWidth > 0 && imageHeight > 0) return { ratio: imageWidth / imageHeight, source: 'image' };
  return null;
}
