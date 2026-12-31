// P1-T2: pure viewport math. Screen = content × scale + (tx, ty); origin = map area top-left.
import type { Coordinate } from '../../../src-tauri/bindings/Coordinate';
import { mapDisplayAspect } from '../mapGeometry';

export interface Viewport { readonly scale: number; readonly tx: number; readonly ty: number }
export interface Size { readonly width: number; readonly height: number }
export interface Point2 { readonly x: number; readonly y: number }

export const FIT_PAD = 24;
export const MIN_FACTOR = 0.5;
export const MAX_FACTOR = 8;
export const WHEEL_K = 0.0016;
export const BUTTON_STEP = 1.5;
export const PAN_LIMIT = 0.6;
export const DEFAULT_CONTENT = 1024;

/** Intrinsic content size: reference size, else image pixels, else 1024×1024 (decided by mapDisplayAspect). */
export function contentSize(refW: number | null | undefined, refH: number | null | undefined, image: Size | null): Size {
  const a = mapDisplayAspect(refW, refH, image?.width ?? 0, image?.height ?? 0);
  if (a?.source === 'reference') return { width: refW as number, height: refH as number };
  if (a?.source === 'image' && image) return { width: image.width, height: image.height };
  return { width: DEFAULT_CONTENT, height: DEFAULT_CONTENT };
}

/** Parts of the map area covered by floating UI (e.g. the narrow-layout bottom sheet, P5-T3 rule 7). */
export interface Insets { readonly top: number; readonly right: number; readonly bottom: number; readonly left: number }
export const NO_INSETS: Insets = { top: 0, right: 0, bottom: 0, left: 0 };
export interface Rect { readonly x: number; readonly y: number; readonly width: number; readonly height: number }

/** Visible rectangle = area minus insets (negative insets ignored; never smaller than 1×1). */
export function visibleRect(area: Size, insets: Insets = NO_INSETS): Rect {
  const t = Math.max(0, insets.top), r = Math.max(0, insets.right), b = Math.max(0, insets.bottom), l = Math.max(0, insets.left);
  const width = Math.max(1, area.width - l - r), height = Math.max(1, area.height - t - b);
  return { x: Math.min(l, area.width - 1), y: Math.min(t, area.height - 1), width, height };
}
export function visibleCenter(area: Size, insets: Insets = NO_INSETS): Point2 {
  const v = visibleRect(area, insets);
  return { x: v.x + v.width / 2, y: v.y + v.height / 2 };
}
export const sameInsets = (a: Insets, b: Insets) => a.top === b.top && a.right === b.right && a.bottom === b.bottom && a.left === b.left;

export function fitScale(area: Size, content: Size, insets: Insets = NO_INSETS): number {
  const v = visibleRect(area, insets);
  const w = Math.max(1, v.width - FIT_PAD * 2), h = Math.max(1, v.height - FIT_PAD * 2);
  return Math.max(1e-6, Math.min(w / content.width, h / content.height));
}

/** Fit the content into the visible rectangle (area minus insets), centred there. */
export function fitViewport(area: Size, content: Size, insets: Insets = NO_INSETS): Viewport {
  const scale = fitScale(area, content, insets), v = visibleRect(area, insets);
  return { scale, tx: v.x + (v.width - content.width * scale) / 2, ty: v.y + (v.height - content.height * scale) / 2 };
}

export const scaleBounds = (fit: number) => ({ min: fit * MIN_FACTOR, max: fit * MAX_FACTOR });
export function clampScale(scale: number, fit: number): number {
  const { min, max } = scaleBounds(fit);
  return Math.min(max, Math.max(min, scale));
}

/** 60% rule: no content edge may move inward past 60% of the area in that direction. */
export function constrainPan(vp: Viewport, area: Size, content: Size): Viewport {
  const lim = (t: number, span: number, len: number) => {
    const max = len * PAN_LIMIT, min = len * (1 - PAN_LIMIT) - span;
    return Math.min(max, Math.max(min, t));
  };
  return { scale: vp.scale, tx: lim(vp.tx, content.width * vp.scale, area.width), ty: lim(vp.ty, content.height * vp.scale, area.height) };
}

/** Zoom keeping screen point (mx, my) fixed. Not clamped; callers clamp the scale first. */
export function zoomAbout(vp: Viewport, mx: number, my: number, scale: number): Viewport {
  const r = scale / vp.scale;
  return { scale, tx: mx - (mx - vp.tx) * r, ty: my - (my - vp.ty) * r };
}

export function wheelZoom(vp: Viewport, mx: number, my: number, deltaY: number, fit: number): Viewport {
  return zoomAbout(vp, mx, my, clampScale(vp.scale * Math.exp(-deltaY * WHEEL_K), fit));
}

export function buttonZoom(vp: Viewport, area: Size, dir: 1 | -1, fit: number, insets: Insets = NO_INSETS): Viewport {
  const s = dir > 0 ? vp.scale * BUTTON_STEP : vp.scale / BUTTON_STEP;
  const c = visibleCenter(area, insets);
  return zoomAbout(vp, c.x, c.y, clampScale(s, fit));
}

/** Double-click: ×2 and the clicked point moves to the visible centre. */
export function doubleClickZoom(vp: Viewport, area: Size, mx: number, my: number, fit: number, insets: Insets = NO_INSETS): Viewport {
  const c = screenToContent(vp, mx, my), m = visibleCenter(area, insets);
  const scale = clampScale(vp.scale * 2, fit);
  return { scale, tx: m.x - c.x * scale, ty: m.y - c.y * scale };
}

export function isFitted(vp: Viewport, area: Size, content: Size, eps = 0.5, insets: Insets = NO_INSETS): boolean {
  const f = fitViewport(area, content, insets);
  return Math.abs(f.scale - vp.scale) <= f.scale * 1e-4 && Math.abs(f.tx - vp.tx) <= eps && Math.abs(f.ty - vp.ty) <= eps;
}

/** Insets changed (sheet snapped): a fitted view re-fits into the new visible rectangle; a manual view stays put. */
export function insetViewport(vp: Viewport, area: Size, content: Size, wasFitted: boolean, insets: Insets): Viewport {
  return wasFitted ? fitViewport(area, content, insets) : vp;
}

/** Keep the content point under the old area centre under the new centre; stay fitted if it was. */
export function resizeViewport(vp: Viewport, oldArea: Size, newArea: Size, content: Size, wasFitted = isFitted(vp, oldArea, content), insets: Insets = NO_INSETS): Viewport {
  if (wasFitted) return fitViewport(newArea, content, insets);
  const c = screenToContent(vp, oldArea.width / 2, oldArea.height / 2);
  return { scale: vp.scale, tx: newArea.width / 2 - c.x * vp.scale, ty: newArea.height / 2 - c.y * vp.scale };
}

export const screenToContent = (vp: Viewport, x: number, y: number): Point2 => ({ x: (x - vp.tx) / vp.scale, y: (y - vp.ty) / vp.scale });
export const contentToScreen = (vp: Viewport, x: number, y: number): Point2 => ({ x: x * vp.scale + vp.tx, y: y * vp.scale + vp.ty });
export const normalizedToContent = (c: Coordinate, content: Size): Point2 => ({ x: c.x * content.width, y: c.y * content.height });
export const contentToNormalized = (p: Point2, content: Size): Coordinate => ({ x: p.x / content.width, y: p.y / content.height });
/** Null when the screen point is outside the content. */
export function screenToNormalized(vp: Viewport, x: number, y: number, content: Size): Coordinate | null {
  const n = contentToNormalized(screenToContent(vp, x, y), content);
  return Number.isFinite(n.x) && Number.isFinite(n.y) && n.x >= 0 && n.x <= 1 && n.y >= 0 && n.y <= 1 ? n : null;
}
export function normalizedToScreen(vp: Viewport, c: Coordinate, content: Size): Point2 {
  const p = normalizedToContent(c, content);
  return contentToScreen(vp, p.x, p.y);
}

/** Linear interpolation used by animated transitions (scale interpolated geometrically). */
export function lerpViewport(a: Viewport, b: Viewport, t: number, area: Size): Viewport {
  const scale = a.scale * Math.pow(b.scale / a.scale, t);
  // Interpolate the content point at the area centre so the motion reads as a straight zoom.
  const ca = screenToContent(a, area.width / 2, area.height / 2), cb = screenToContent(b, area.width / 2, area.height / 2);
  const cx = ca.x + (cb.x - ca.x) * t, cy = ca.y + (cb.y - ca.y) * t;
  return { scale, tx: area.width / 2 - cx * scale, ty: area.height / 2 - cy * scale };
}

export const SMOOTH_TAU_MS = 80;
export const SMOOTH_SCALE_EPS = 1e-3;
export const SMOOTH_PX_EPS = 0.5;
/** Speed limit: at most this much ln(scale) change per 60Hz frame (≈ ×1.04), so a burst of wheel notches never reads as a jump. */
export const SMOOTH_MAX_LOG_PER_FRAME = 0.04;

/** True when `a` is close enough to `b` to snap (scale within 0.1%, translation within 0.5px). */
export function viewportNear(a: Viewport, b: Viewport): boolean {
  return Math.abs(a.scale / b.scale - 1) < SMOOTH_SCALE_EPS && Math.abs(a.tx - b.tx) < SMOOTH_PX_EPS && Math.abs(a.ty - b.ty) < SMOOTH_PX_EPS;
}

/**
 * One frame of exponential smoothing from `current` toward `target` (frame interval `dt` ms, time constant `tau`).
 * Scale moves geometrically about the screen point both viewports map to the same content point, so a
 * cursor-anchored wheel target keeps the cursor anchor still. Returns `target` exactly once near enough.
 */
export function smoothStep(current: Viewport, target: Viewport, dt: number, tau = SMOOTH_TAU_MS): Viewport {
  if (viewportNear(current, target)) return target;
  let k = 1 - Math.exp(-Math.max(0, dt) / tau);
  const gap = Math.abs(Math.log(target.scale / current.scale)), cap = SMOOTH_MAX_LOG_PER_FRAME * Math.max(0, dt) / (1000 / 60);
  if (gap * k > cap) k = cap / gap;
  const scale = current.scale * Math.pow(target.scale / current.scale, k);
  let next: Viewport;
  const ds = target.scale - current.scale;
  if (Math.abs(ds) > current.scale * 1e-9) {
    // Fixed point p: current.s*c + current.t = target.s*c + target.t.
    const cx = (current.tx - target.tx) / ds, cy = (current.ty - target.ty) / ds;
    const px = current.scale * cx + current.tx, py = current.scale * cy + current.ty;
    next = zoomAbout(current, px, py, scale);
  } else {
    next = { scale, tx: current.tx + (target.tx - current.tx) * k, ty: current.ty + (target.ty - current.ty) * k };
  }
  return viewportNear(next, target) ? target : next;
}
