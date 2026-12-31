// P1-T2/T3/T5/T6 map area.
// Viewport ownership: INTERNAL. The view starts from `initialViewport` (or fits the window) and reports
// settled changes through `onViewportChange` 400ms after motion stops (P1-T2 persistence is the caller's job).
// Remount with a new `key` (e.g. the map id) to start over.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { MouseEvent, MutableRefObject, PointerEvent as ReactPointerEvent, ReactNode, KeyboardEvent } from 'react';
import type { Coordinate } from '../../../src-tauri/bindings/Coordinate';
import type { Kind, LineupVM, PointVM } from '../../model';
import { buildMarkers, type MarkerRole } from './markers';
import { estimateLabelWidth, placeLabels, spreadOverlaps, truncateLabel, type LayoutItem } from './layout';
import { markerKey, resolveFocus, stepWheelCycle, tabOrder, type FocusTarget } from './focus';
import { DUAL_OFFSET, hitTest, type HitItem } from './hit';
import {
  buttonZoom, constrainPan, contentSize, doubleClickZoom, fitScale, fitViewport, insetViewport, lerpViewport, NO_INSETS, resizeViewport, sameInsets,
  scaleBounds, screenToNormalized, visibleCenter, wheelZoom, type Insets, type Size, type Viewport,
} from './viewport';
import { beginPan, trackPan, glideTarget } from './glide';
import { useMapMotion, reducedMotion } from './useMapMotion';
import { Marker } from './Marker';
import { TraceLayer, type TraceSeg, type AimMark } from './TraceLayer';
import { ZoomBar } from './ZoomBar';
import { zh } from '../../text/zh';

const mapText = zh.map;
import './MapView.css';

export interface MarkerRef { readonly pointId: string; readonly role: MarkerRole }
/** Rect in map-area pixels (origin = the map area's top-left). */
export interface AreaRect { readonly left: number; readonly top: number; readonly width: number; readonly height: number }
/** Imperative read access for floating UI anchored to the map (P2-T2 cards). */
export interface MapViewApi {
  /** Screen rect of a marker drawing (null when the marker is not on the map). */
  getMarkerRect(pointId: string, role: MarkerRole): AreaRect | null;
  /** Current view, area, content size and fit scale. */
  getView(): { vp: Viewport; area: Size; content: Size; fit: number } | null;
  /** Programmatic move (does not count as a manual pan/zoom). */
  animateTo(vp: Viewport, ms?: number): void;
  /** P3-T2: every marker as a hit item in map-area pixels (as drawn, after spreading). */
  hitItems(): HitItem[];
  /** Top-most marker under a map-area point (exact hit area + slop, no snapping). */
  hitAt(x: number, y: number): HitItem | null;
  /** Normalised map coordinate -> map-area pixels. */
  toArea(c: Coordinate): { x: number; y: number } | null;
  /** Map-area pixels -> normalised coordinate (may be outside 0..1). */
  toMap(x: number, y: number): Coordinate | null;
}
export interface MapViewProps {
  lineups: readonly LineupVM[];
  points: readonly PointVM[];
  /** True when any filter condition is active (hides unreferenced points, P1-T4 rule 6). */
  hasFilter: boolean;
  referenceWidth?: number | null | undefined;
  referenceHeight?: number | null | undefined;
  /** Resolves to an image URL, or null when the map has no background. */
  loadBackground?: (() => Promise<string | null>) | undefined;
  /** Call-to-action shown with the "no background" hint (e.g. a button to the library page). */
  noBackgroundAction?: ReactNode;
  selectedMarker?: MarkerRef | null | undefined;
  /** Markers to draw as a translucent dashed outline when the filter removed them (A-2-7). */
  ghostMarkers?: readonly MarkerRef[] | undefined;
  selectedLineupId?: string | null | undefined;
  pinnedMarkers?: readonly MarkerRef[] | undefined;
  editingLineupId?: string | null | undefined;
  /** Focus coming from the open card (beats hover). */
  cardFocus?: FocusTarget | null | undefined;
  /** Hover coming from the list (`source: 'list'`); beats marker hover. */
  listHover?: FocusTarget | null | undefined;
  showAllTraces?: boolean | undefined;
  /** P4-T2: badges of the open group card, by point id. Order badges sit on effect markers; "?" on either end. */
  orderBadges?: ReadonlyMap<string, string> | undefined;
  questionPointIds?: ReadonlySet<string> | undefined;
  /** P4-T2: traces drawn 3px thick (the hovered card row). */
  thickLineupIds?: readonly string[] | undefined;
  initialViewport?: Viewport | null | undefined;
  /** Alternative start: content-pixel point to put at the area centre, with a scale (device prefs shape). */
  initialCenter?: { cx: number; cy: number; scale: number } | null | undefined;
  /** Settled view as "content point at the area centre" + scale (same 400ms rule as onViewportChange). */
  onCenterChange?: ((c: { cx: number; cy: number; scale: number }) => void) | undefined;
  /** Animate so this normalised coordinate sits at the area centre; a new `nonce` repeats it. */
  centerRequest?: { x: number; y: number; nonce: number } | null | undefined;
  onMarkerClick?: ((pointId: string, role: MarkerRole, event: MouseEvent) => void) | undefined;
  /** Fired after the 80ms enter / 120ms leave delays. */
  onMarkerHover?: ((marker: MarkerRef | null) => void) | undefined;
  /** Wheel over a marker with count ≥ 2 cycles its lineups. */
  onMarkerCycle?: ((marker: MarkerRef, lineupId: string) => void) | undefined;
  onBackgroundClick?: ((coord: Coordinate, event: MouseEvent | PointerEvent | ReactPointerEvent) => void) | undefined;
  onViewportChange?: ((vp: Viewport) => void) | undefined;
  /** Screen pixels of the map area covered by floating UI (narrow bottom sheet). Fit, centring and zoom buttons use the rest.
   *  A change re-fits only while the view is still fitted (no manual pan/zoom since load). */
  visibleInsets?: Insets | undefined;
  /** Filled with the imperative API while mounted. */
  apiRef?: MutableRefObject<MapViewApi | null> | undefined;
  /** Every viewport change, frame by frame (anchored cards follow markers). */
  onLiveView?: ((vp: Viewport) => void) | undefined;
  /** The user panned or zoomed (drag, wheel, double-click, zoom bar). */
  onUserMove?: (() => void) | undefined;
  /** P3-T2: picking a point; markers dim to .42 and every click arrives as a background click (the caller hit-tests). */
  picking?: boolean | undefined;
  /** Marker under the pointer while picking (drawn at 1.15×). */
  pickHover?: MarkerRef | null | undefined;
  /** P3-T14 author mode: markers (and the selected lineup's aim) can be dragged. Resolve true = saved there, false = snap back. */
  dragEnabled?: boolean | undefined;
  onPointDrop?: ((pointId: string, c: Coordinate) => Promise<boolean>) | undefined;
  onAimDrop?: ((lineupId: string, c: Coordinate) => Promise<boolean>) | undefined;
  className?: string | undefined;
}

const ANIM_MS = 160;
const DRAG_PX = 4;
const HOVER_IN = 80, HOVER_OUT = 120;

interface DisplayMarker { key: string; role: MarkerRole; pointId: string; name: string; x: number; y: number; kinds: readonly Kind[]; ringKind?: Kind | 'mixed'; count: number; lineupIds: readonly string[] }

export function MapView(props: MapViewProps) {
  const { lineups, points, hasFilter, referenceWidth, referenceHeight, loadBackground, noBackgroundAction, selectedMarker, selectedLineupId,
    pinnedMarkers, editingLineupId, cardFocus, listHover, showAllTraces, initialViewport, onMarkerClick, onMarkerHover, onMarkerCycle,
    onBackgroundClick, onViewportChange, initialCenter, onCenterChange, centerRequest, className } = props;
  const insetsIn = props.visibleInsets ?? NO_INSETS;
  const insetsMemo = useRef(insetsIn);
  if (!sameInsets(insetsMemo.current, insetsIn)) insetsMemo.current = insetsIn;
  const insets = insetsMemo.current;
  const insetsRef = useRef(insets); insetsRef.current = insets;
  const rootRef = useRef<HTMLDivElement>(null);
  const [area, setArea] = useState<Size | null>(null);
  const [bg, setBg] = useState<{ status: 'loading' | 'none' | 'ready'; url?: string; size?: Size }>({ status: loadBackground ? 'loading' : 'none' });
  const content = useMemo(() => contentSize(referenceWidth, referenceHeight, bg.size ?? null), [referenceWidth, referenceHeight, bg.size]);
  const { vp, vpRef, layerRef, setVp, move, finish } = useMapMotion(props.onLiveView, false);
  const areaRef = useRef<Size | null>(null); areaRef.current = area;
  const contentRef = useRef(content); contentRef.current = content;
  const fittedRef = useRef(!initialViewport && !initialCenter);
  const animRef = useRef<number | null>(null);
  /** Cached client rect of the map area; refreshed on resize and pointer entry to avoid forced layout per wheel event. */
  const rectRef = useRef<DOMRect | null>(null);
  const rect = () => rectRef.current ?? (rectRef.current = rootRef.current?.getBoundingClientRect() ?? null);
  const [panning, setPanning] = useState(false);
  const [hover, setHover] = useState<string | null>(null);
  const overKeyRef = useRef<string | null>(null);
  const hoverTimer = useRef<number | null>(null);
  const [cycle, setCycle] = useState<{ key: string; acc: number; index: number } | null>(null);

  // Background.
  useEffect(() => {
    if (!loadBackground) { setBg({ status: 'none' }); return; }
    let alive = true;
    setBg({ status: 'loading' });
    loadBackground().then(url => {
      if (!alive) return;
      if (!url) { setBg({ status: 'none' }); return; }
      // Let the visible element own the request. Android's no-store protocol
      // must not read and verify the same map twice for an offscreen probe.
      setBg({ status: 'loading', url });
    }, () => alive && setBg({ status: 'none' }));
    return () => { alive = false; };
  }, [loadBackground]);

  // Area size + resize rule.
  useLayoutEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    const measure = () => {
      const next = { width: el.clientWidth, height: el.clientHeight };
      rectRef.current = null;
      if (next.width <= 0 || next.height <= 0) return;
      const prev = areaRef.current;
      if (prev && prev.width === next.width && prev.height === next.height) return;
      setArea(next);
      setVp(v => {
        if (!v || !prev) {
          if (fittedRef.current) return fitViewport(next, contentRef.current, insetsRef.current);
          if (initialViewport) return initialViewport;
          if (initialCenter) return { scale: initialCenter.scale, tx: next.width / 2 - initialCenter.cx * initialCenter.scale, ty: next.height / 2 - initialCenter.cy * initialCenter.scale };
          return fitViewport(next, contentRef.current, insetsRef.current);
        }
        return resizeViewport(v, prev, next, contentRef.current, fittedRef.current, insetsRef.current);
      });
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Content size changes (background arrived) keep a fitted view fitted.
  useEffect(() => {
    if (area && fittedRef.current) setVp(fitViewport(area, content, insetsRef.current));
  }, [content.width, content.height]); // eslint-disable-line react-hooks/exhaustive-deps

  // Insets changed (sheet snapped, P5-T3 rule 7): re-fit once, only while the user has not moved the view.
  const firstInsets = useRef(true);
  useEffect(() => {
    if (firstInsets.current) { firstInsets.current = false; return; }
    const a = areaRef.current, v = vpRef.current;
    if (!a || !v || !fittedRef.current) return;
    animateTo(insetViewport(v, a, contentRef.current, true, insets), true);
  }, [insets]); // eslint-disable-line react-hooks/exhaustive-deps

  const fit = area ? fitScale(area, content, insets) : 1;
  const userMoveCb = useRef(props.onUserMove); userMoveCb.current = props.onUserMove;
  const userMoved = () => userMoveCb.current?.();
  const stopAnim = () => { if (animRef.current != null) cancelAnimationFrame(animRef.current); animRef.current = null; };
  const apply = useCallback((next: Viewport, fitted = false) => {
    stopAnim(); fittedRef.current = fitted;
    const a = areaRef.current;
    move(a && !fitted ? constrainPan(next, a, contentRef.current) : next);
  }, []);
  const animateTo = useCallback((target: Viewport, fitted = false, ms = ANIM_MS) => {
    const a = areaRef.current, from = vpRef.current;
    if (!a || !from) return;
    const to = fitted ? target : constrainPan(target, a, contentRef.current);
    stopAnim(); fittedRef.current = fitted;
    if (ms <= 0 || reducedMotion() || (from.tx === to.tx && from.ty === to.ty && from.scale === to.scale)) { setVp(to); return; }
    const t0 = performance.now();
    const step = (now: number) => {
      const t = Math.min(1, Math.max(0, (now - t0) / ms)), e = 1 - Math.pow(1 - t, 3);
      if (t >= 1) setVp(to);
      else move(lerpViewport(from, to, e, a), true);
      animRef.current = t < 1 ? requestAnimationFrame(step) : null;
    };
    animRef.current = requestAnimationFrame(step);
  }, []);
  useEffect(() => stopAnim, []);

  // Settled viewport report (400ms).
  useEffect(() => {
    if (!vp || !onViewportChange) return;
    const t = window.setTimeout(() => { if (vp === vpRef.current) onViewportChange(vp); }, 400);
    return () => window.clearTimeout(t);
  }, [vp, onViewportChange]);
  useEffect(() => {
    const a = areaRef.current;
    if (!vp || !a || !onCenterChange) return;
    const t = window.setTimeout(() => vp === vpRef.current && onCenterChange({ cx: (a.width / 2 - vp.tx) / vp.scale, cy: (a.height / 2 - vp.ty) / vp.scale, scale: vp.scale }), 400);
    return () => window.clearTimeout(t);
  }, [vp, onCenterChange]);
  useEffect(() => {
    const a = areaRef.current, v = vpRef.current, c = contentRef.current;
    if (!centerRequest || !a || !v) return;
    const m = visibleCenter(a, insetsRef.current);
    animateTo({ scale: v.scale, tx: m.x - centerRequest.x * c.width * v.scale, ty: m.y - centerRequest.y * c.height * v.scale });
  }, [centerRequest?.nonce]); // eslint-disable-line react-hooks/exhaustive-deps

  // Markers (P1-T4).
  const markers = useMemo(() => buildMarkers(lineups, points, { hasFilter }), [lineups, points, hasFilter]);
  const display = useMemo(() => {
    const list: DisplayMarker[] = [];
    const effectIds = new Set(markers.effects.map(m => m.pointId));
    for (const m of markers.effects) list.push({ key: markerKey('effect', m.pointId), role: 'effect', pointId: m.pointId, name: m.name, x: m.x, y: m.y, kinds: m.kinds, count: m.count, lineupIds: m.lineupIds });
    for (const m of markers.orphans) list.push({ key: markerKey('point', m.pointId), role: 'point', pointId: m.pointId, name: m.name, x: m.x, y: m.y, kinds: [], count: 0, lineupIds: [] });
    for (const m of markers.throws) list.push({ key: markerKey('throw', m.pointId), role: 'throw', pointId: m.pointId, name: m.name, x: m.x, y: m.y, kinds: m.kind === 'mixed' ? [] : [m.kind], ringKind: m.kind, count: m.count, lineupIds: m.lineupIds, ...(effectIds.has(m.pointId) ? { dual: true } : {}) } as DisplayMarker);
    // DOM order = Tab order (reading order by position), A-1-5.
    return tabOrder(list);
  }, [markers]);
  const byKey = useMemo(() => new Map(display.map(d => [d.key, d])), [display]);

  const selectedKey = selectedMarker ? markerKey(selectedMarker.role, selectedMarker.pointId) : null;
  const pinnedKeys = useMemo(() => new Set((pinnedMarkers ?? []).map(m => markerKey(m.role, m.pointId))), [pinnedMarkers]);
  const editingKeys = useMemo(() => {
    const l = editingLineupId ? lineups.find(x => x.id === editingLineupId) : null;
    const s = new Set<string>();
    if (l?.stand) s.add(markerKey('throw', l.stand.id));
    if (l?.land) s.add(markerKey('effect', l.land.id));
    return s;
  }, [editingLineupId, lineups]);

  // Focus (P1-T6).
  const hoverTarget: FocusTarget | null = listHover ?? (hover ? (() => { const d = byKey.get(hover); return d ? { type: d.role, pointId: d.pointId } as FocusTarget : null; })() : null);
  const editingTarget: FocusTarget | null = editingLineupId ? { type: 'lineup', lineupId: editingLineupId } : null;
  const focusKey = (t: FocusTarget | null) => (t && t.type !== 'lineup' && t.type !== 'group' ? markerKey(t.type, t.pointId) : null);
  const activeTarget = editingTarget ?? cardFocus ?? hoverTarget;
  const cycledId = cycle && cycle.key === focusKey(activeTarget) ? byKey.get(cycle.key)?.lineupIds[cycle.index] ?? null : null;
  const focus = useMemo(() => resolveFocus({ editing: editingTarget, card: cardFocus, hover: hoverTarget }, markers, cycledId ?? selectedLineupId),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [markers, editingLineupId, cardFocus, listHover, hover, cycledId, selectedLineupId]);

  // The camera publishes a settled viewport, except for live editing overlays.
  const scale = vp?.scale ?? 1;
  const ls = scale;
  const layout = useMemo(() => {
    const items: LayoutItem[] = display.map(d => {
      const dual = (d as DisplayMarker & { dual?: boolean }).dual;
      return { key: d.key, pointId: d.pointId, role: d.role, x: d.x * content.width * ls + (dual ? DUAL_OFFSET : 0), y: d.y * content.height * ls + (dual ? DUAL_OFFSET : 0) };
    });
    const pos = spreadOverlaps(items);
    const spread = items.map(it => ({ ...it, ...pos.get(it.key)! }));
    // No clustering (P1-T4b, 2026-11-17): overlapping markers simply stack.
    const at = new Map(spread.map(s => [s.key, { x: s.x / ls, y: s.y / ls }]));
    return { at, scale: ls };
  }, [display, content.width, content.height, ls]);
  const raisedKeys = useMemo(() => {
    const s = new Set<string>([...pinnedKeys, ...editingKeys]);
    if (selectedKey) s.add(selectedKey);
    if (hover) s.add(hover);
    return s;
  }, [pinnedKeys, editingKeys, selectedKey, hover]);

  // ---- P3-T14 drag: the dragged marker follows the pointer, lines redraw, a shadow stays at the original spot.
  type MDrag = { kind: 'point'; pointId: string; x: number; y: number } | { kind: 'aim'; lineupId: string; x: number; y: number };
  const [mdrag, setMdrag] = useState<MDrag | null>(null);
  const suppressClick = useRef(false);
  const dropCbs = useRef({ point: props.onPointDrop, aim: props.onAimDrop }); dropCbs.current = { point: props.onPointDrop, aim: props.onAimDrop };
  const startDrag = (target: { kind: 'point'; pointId: string } | { kind: 'aim'; lineupId: string }, e: { button: number; clientX: number; clientY: number }) => {
    if (!props.dragEnabled || e.button !== 0) return;
    const sx = e.clientX, sy = e.clientY;
    let moved = false, cur: { x: number; y: number } | null = null;
    const toContent = (cx: number, cy: number) => {
      const v = vpRef.current, r = rect(), c = contentRef.current;
      if (!v || !r) return null;
      return { x: Math.min(Math.max((cx - r.left - v.tx) / v.scale, 0), c.width), y: Math.min(Math.max((cy - r.top - v.ty) / v.scale, 0), c.height) };
    };
    const move = (ev: PointerEvent) => {
      if (!moved && Math.hypot(ev.clientX - sx, ev.clientY - sy) <= DRAG_PX) return;
      moved = true;
      const p = toContent(ev.clientX, ev.clientY);
      if (p) { cur = p; setMdrag({ ...target, ...p }); }
    };
    const cleanup = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); window.removeEventListener('keydown', key, true); };
    const quiet = () => { suppressClick.current = true; window.setTimeout(() => { suppressClick.current = false; }, 0); };
    const key = (ev: globalThis.KeyboardEvent) => { if (ev.key === 'Escape' && moved) { ev.preventDefault(); ev.stopPropagation(); cleanup(); setMdrag(null); quiet(); } };
    const up = async () => {
      cleanup();
      if (!moved || !cur) return;
      quiet();
      const c = contentRef.current, at = { x: cur.x / c.width, y: cur.y / c.height };
      const cb = target.kind === 'point' ? dropCbs.current.point : dropCbs.current.aim;
      const id = target.kind === 'point' ? target.pointId : target.lineupId;
      try { if (cb) await cb(id, at); } finally { setMdrag(null); }
    };
    window.addEventListener('pointermove', move); window.addEventListener('pointerup', up); window.addEventListener('keydown', key, true);
  };
  const at = useMemo(() => {
    if (!mdrag || mdrag.kind !== 'point') return layout.at;
    const m = new Map(layout.at);
    for (const role of ['throw', 'effect', 'point'] as const) { const k = markerKey(role, mdrag.pointId); if (m.has(k)) m.set(k, { x: mdrag.x, y: mdrag.y }); }
    return m;
  }, [layout.at, mdrag]);

  const thick = useMemo(() => new Set(props.thickLineupIds ?? []), [props.thickLineupIds]);
  const segs = useMemo<TraceSeg[]>(() => {
    const out: TraceSeg[] = [];
    for (const t of markers.traces) {
      const style = focus.mainTraceIds.has(t.lineupId) ? 'main' : focus.secondaryTraceIds.has(t.lineupId) ? 'secondary' : showAllTraces ? 'all' : null;
      if (!style) continue;
      const a = at.get(markerKey('throw', t.from)), b = at.get(markerKey('effect', t.to));
      if (a && b) out.push({ id: t.lineupId, x1: a.x, y1: a.y, x2: b.x, y2: b.y, style, thick: thick.has(t.lineupId) });
    }
    // Secondary/all first so the main line draws on top.
    const rank = { all: 0, secondary: 1, main: 2 } as const;
    return out.sort((p, q) => rank[p.style] - rank[q.style]);
  }, [markers.traces, focus, showAllTraces, at, thick]);

  const aim = useMemo<AimMark | null>(() => {
    const l = selectedLineupId ? lineups.find(x => x.id === selectedLineupId) : null;
    if (!l?.aimCoordinate || !l.stand || !Number.isFinite(l.aimCoordinate.x) || !Number.isFinite(l.aimCoordinate.y)) return null;
    const from = at.get(markerKey('throw', l.stand.id));
    if (!from) return null;
    const d = mdrag?.kind === 'aim' && mdrag.lineupId === l.id ? mdrag : null;
    return { fromX: from.x, fromY: from.y, x: d ? d.x : l.aimCoordinate.x * content.width, y: d ? d.y : l.aimCoordinate.y * content.height, color: `var(--kind-map-${l.kind})` };
  }, [selectedLineupId, lineups, at, content, mdrag]);

  // Labels (P1-T5).
  const labels = useMemo(() => {
    const keys: string[] = [];
    const push = (k: string | null) => { if (k && byKey.has(k) && !keys.includes(k)) keys.push(k); };
    push(selectedKey); push(hover); pinnedKeys.forEach(push);
    for (const d of display) if (d.role === 'point') push(d.key);
    const boxes = keys.map(k => {
      const d = byKey.get(k)!, p = layout.at.get(k)!, text = truncateLabel(d.name);
      return { key: k, text, x: p.x * layout.scale, y: p.y * layout.scale, width: estimateLabelWidth(text), height: 20, markerHalf: d.role === 'effect' ? 15 : d.role === 'throw' ? 10 : 7 };
    });
    const place = placeLabels(boxes);
    return boxes.map(b => ({ ...b, place: place.get(b.key)! })).filter(b => b.place !== 'hidden');
  }, [selectedKey, hover, pinnedKeys, display, byKey, layout]);

  // Hover with delays.
  const enter = useCallback((pointId: string, role: MarkerRole) => {
    const k = markerKey(role, pointId);
    overKeyRef.current = k;
    if (hoverTimer.current) window.clearTimeout(hoverTimer.current);
    hoverTimer.current = window.setTimeout(() => setHover(k), HOVER_IN);
  }, []);
  const leave = useCallback((pointId: string, role: MarkerRole) => {
    const k = markerKey(role, pointId);
    if (overKeyRef.current === k) overKeyRef.current = null;
    if (hoverTimer.current) window.clearTimeout(hoverTimer.current);
    hoverTimer.current = window.setTimeout(() => { setHover(h => (overKeyRef.current ? overKeyRef.current : h === k ? null : h)); }, HOVER_OUT);
  }, []);
  useEffect(() => () => { if (hoverTimer.current) window.clearTimeout(hoverTimer.current); }, []);
  const hoverCb = useRef(onMarkerHover); hoverCb.current = onMarkerHover;
  useEffect(() => { const d = hover ? byKey.get(hover) : null; hoverCb.current?.(d ? { pointId: d.pointId, role: d.role } : null); }, [hover, byKey]);
  useEffect(() => { if (cycle && cycle.key !== hover) setCycle(null); }, [hover, cycle]);

  const clickCb = useRef(onMarkerClick); clickCb.current = onMarkerClick;
  const markerClick = useCallback((pointId: string, role: MarkerRole, e: MouseEvent) => { if (suppressClick.current) return; clickCb.current?.(pointId, role, e); }, []);
  const startDragRef = useRef(startDrag); startDragRef.current = startDrag;
  const markerDown = useCallback((pointId: string, _role: MarkerRole, e: ReactPointerEvent) => startDragRef.current({ kind: 'point', pointId }, e), []);

  // Wheel: non-passive; cycles on a count ≥ 2 marker, zooms elsewhere.
  const cycleCb = useRef(onMarkerCycle); cycleCb.current = onMarkerCycle;
  const selectedRef = useRef(selectedLineupId); selectedRef.current = selectedLineupId;
  const byKeyRef = useRef(byKey); byKeyRef.current = byKey;
  useEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const over = overKeyRef.current ? byKeyRef.current.get(overKeyRef.current) : null;
      if (over && over.count >= 2) {
        setCycle(c => {
          const sel = selectedRef.current ? over.lineupIds.indexOf(selectedRef.current) : -1;
          const base = c && c.key === over.key ? c : { key: over.key, acc: 0, index: Math.max(0, sel) };
          const next = { key: over.key, ...stepWheelCycle(base, e.deltaY, over.count) };
          if (next.index !== base.index) cycleCb.current?.({ pointId: over.pointId, role: over.role }, over.lineupIds[next.index]!);
          return next;
        });
        return;
      }
      const v = vpRef.current, a = areaRef.current;
      if (!v || !a) return;
      const r = rect();
      if (!r) return;
      userMoveCb.current?.();
      const dy = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaMode === 2 ? e.deltaY * a.height : e.deltaY;
      apply(wheelZoom(v, e.clientX - r.left, e.clientY - r.top, dy, fitScale(a, contentRef.current, insetsRef.current)));
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [apply]);

  // Drag-to-pan and background click.
  const drag = useRef<ReturnType<typeof beginPan> | null>(null);
  const fingers = useRef(new Map<number, { x: number; y: number }>());
  const pinch = useRef<{ vp: Viewport; x: number; y: number; span: number } | null>(null);
  const suppressTap = useRef(false);
  const pinchPosition = () => {
    const [a, b] = fingers.current.values();
    const r = rect();
    if (!a || !b || !r) return null;
    return { x: (a.x + b.x) / 2 - r.left, y: (a.y + b.y) / 2 - r.top, span: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)) };
  };
  const touchDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.pointerType !== 'touch') return;
    if (fingers.current.size === 0) suppressTap.current = false;
    fingers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (fingers.current.size === 1) { stopAnim(); finish(); return; }
    const v = vpRef.current, start = pinchPosition();
    if (!v || !start) return;
    if (!pinch.current) {
      pinch.current = { ...start, vp: v };
      drag.current = null;
      suppressTap.current = true;
      setPanning(true);
      userMoved();
    }
    for (const id of fingers.current.keys()) e.currentTarget.setPointerCapture(id);
    e.stopPropagation();
  };
  const touchMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!fingers.current.has(e.pointerId)) return;
    fingers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (!pinch.current) return;
    const start = pinch.current, next = pinchPosition(), a = areaRef.current;
    if (!start || !next || !a) return;
    const limits = scaleBounds(fitScale(a, contentRef.current, insetsRef.current));
    const scale = Math.min(limits.max, Math.max(limits.min, start.vp.scale * next.span / start.span));
    const ratio = scale / start.vp.scale;
    apply({ scale, tx: next.x - (start.x - start.vp.tx) * ratio, ty: next.y - (start.y - start.vp.ty) * ratio });
  };
  const touchEnd = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!fingers.current.delete(e.pointerId)) return;
    if (!pinch.current) return;
    const next = pinchPosition(), v = vpRef.current;
    pinch.current = next && v ? { ...next, vp: v } : null;
    if (!pinch.current) {
      const [finger] = fingers.current;
      if (v && finger && e.type !== 'pointercancel') {
        // Keep the remaining finger attached to the map after a pinch.
        drag.current = beginPan(finger[0], finger[1].x, finger[1].y, e.timeStamp, v, true);
      } else { finish(); setPanning(false); }
    }
  };
  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || !vp || (e.pointerType === "touch" && suppressTap.current)) return;
    stopAnim();
    finish();
    drag.current = beginPan(e.pointerId, e.clientX, e.clientY, e.timeStamp, vpRef.current ?? vp);
  };
  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    const dx = e.clientX - d.x, dy = e.clientY - d.y;
    if (!d.moved && Math.hypot(dx, dy) <= DRAG_PX) return;
    if (!d.moved) { d.moved = true; userMoved(); setPanning(true); try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* ignore */ } }
    if (e.pointerType === 'touch') trackPan(d, e.clientX, e.clientY, e.timeStamp);
    apply({ scale: d.vp.scale, tx: d.vp.tx + dx, ty: d.vp.ty + dy });
  };
  const onPointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    drag.current = null;
    if (d.moved) {
      const v = vpRef.current, a = areaRef.current;
      setPanning(false);
      if (e.pointerType === 'touch') suppressTap.current = true;
      const glide = e.pointerType === 'touch' && v && a && !props.picking && !reducedMotion()
        ? glideTarget(d, e.timeStamp, v, a) : null;
      if (glide) animateTo(glide.vp, false, glide.ms);
      else finish();
      return;
    }
    if (e.pointerType === "touch" && e.target instanceof Element && e.target.closest(".mk")) return;
    const v = vpRef.current, r = rect();
    if (!v || !r || !onBackgroundClick) return;
    const n = screenToNormalized(v, e.clientX - r.left, e.clientY - r.top, content);
    if (n) onBackgroundClick(n, e);
  };
  const onDoubleClick = (e: MouseEvent<HTMLDivElement>) => {
    const v = vpRef.current, a = areaRef.current, r = rect();
    if (!v || !a || !r) return;
    userMoved();
    animateTo(doubleClickZoom(v, a, e.clientX - r.left, e.clientY - r.top, fit, insets));
  };
  const doFit = () => { userMoved(); if (area) animateTo(fitViewport(area, content, insets), true); };
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === '0' && !e.ctrlKey && !e.metaKey && !e.altKey && !(e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement)) { e.preventDefault(); doFit(); }
  };

  // Imperative API (P2-T2): marker rects come from the layout, so they track every frame without touching the DOM.
  const layoutRef = useRef(layout); layoutRef.current = layout;
  const fitRef = useRef(fit); fitRef.current = fit;
  useEffect(() => {
    const ref = props.apiRef;
    if (!ref) return;
    ref.current = {
      getMarkerRect(pointId, role) {
        const v = vpRef.current, p = layoutRef.current.at.get(markerKey(role, pointId));
        if (!v || !p) return null;
        const half = role === 'effect' ? 15 : role === 'throw' ? 10 : 7;
        const x = p.x * v.scale + v.tx, y = p.y * v.scale + v.ty;
        return { left: x - half, top: y - half, width: half * 2, height: half * 2 };
      },
      getView() {
        const v = vpRef.current, a = areaRef.current;
        return v && a ? { vp: v, area: a, content: contentRef.current, fit: fitRef.current } : null;
      },
      animateTo(target, ms) { animateTo(target, false, ms); },
      hitItems() {
        const v = vpRef.current;
        if (!v) return [];
        const out: HitItem[] = [];
        for (const [key, p] of layoutRef.current.at) {
          const d = byKeyRef.current.get(key);
          if (d) out.push({ key, pointId: d.pointId, role: d.role, x: p.x * v.scale + v.tx, y: p.y * v.scale + v.ty });
        }
        return out;
      },
      hitAt(x, y) { return hitTest(this.hitItems(), x, y); },
      toArea(c) {
        const v = vpRef.current, k = contentRef.current;
        return v ? { x: c.x * k.width * v.scale + v.tx, y: c.y * k.height * v.scale + v.ty } : null;
      },
      toMap(x, y) {
        const v = vpRef.current, k = contentRef.current;
        return v ? { x: (x - v.tx) / v.scale / k.width, y: (y - v.ty) / v.scale / k.height } : null;
      },
    };
    return () => { ref.current = null; };
  }, [props.apiRef, animateTo]);

  const inv = 1 / scale;
  const bounds = scaleBounds(fit);
  const ariaFor = (d: DisplayMarker) => d.role === 'effect' ? mapText.effectLabel(d.name, d.count) : d.role === 'throw' ? mapText.throwLabel(d.name, d.count) : mapText.orphanLabel(d.name);
  const pickHoverKey = props.picking && props.pickHover ? markerKey(props.pickHover.role, props.pickHover.pointId) : null;

  // Reuse the entire marker subtree while only the viewport transform changes.
  const markerNodes = useMemo(() => display.map(d => {
    const p = at.get(d.key);
    if (!p) return null;
    return (
      <Marker key={d.key} x={p.x} y={p.y} role={d.role} pointId={d.pointId} kinds={d.kinds} ringKind={d.ringKind} count={d.count} label={ariaFor(d)}
          dimmed={!!props.picking || (focus.active && !focus.litMarkerKeys.has(d.key))} hovered={pickHoverKey ? pickHoverKey === d.key : hover === d.key} selected={selectedKey === d.key}
          order={d.role === 'effect' ? props.orderBadges?.get(d.pointId) : undefined} question={d.role !== 'point' && !!props.questionPointIds?.has(d.pointId)} raised={raisedKeys.has(d.key)}
          onClick={markerClick} onEnter={enter} onLeave={leave} onDown={props.dragEnabled ? markerDown : undefined} />
    );
  }), [
    display, at, props.picking, focus, pickHoverKey, hover, selectedKey, props.orderBadges, props.questionPointIds,
    raisedKeys, markerClick, enter, leave, props.dragEnabled, markerDown,
  ]);

  return (
    <div ref={rootRef} className={`map-view${className ? ` ${className}` : ''}`} data-panning={panning || undefined} data-picking={props.picking || undefined} data-dragging={mdrag ? true : undefined} tabIndex={0} role="region" aria-label={mapText.region}
      onPointerDownCapture={touchDown} onPointerMoveCapture={touchMove} onPointerUpCapture={touchEnd} onPointerCancelCapture={touchEnd}
      onClickCapture={e => {
        if (suppressTap.current && e.detail > 0 && (e.nativeEvent as PointerEvent).pointerType === 'touch') {
          e.preventDefault();
          e.stopPropagation();
        }
      }}
      onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={() => { drag.current = null; finish(); setPanning(false); }}
      onDoubleClick={onDoubleClick} onKeyDown={onKeyDown} onPointerEnter={() => { rectRef.current = null; }}>
      {vp && (
        <div ref={layerRef} className="map-content" data-dense={display.length > 64 || undefined} style={{ width: content.width, height: content.height, ['--inv' as string]: inv }}>
          {bg.status !== 'ready' && <div className="map-grid" style={{ backgroundSize: '50px 50px' }} />}
          {bg.url && <img className="map-bg" src={bg.url} alt="" decoding="async" draggable={false}
            data-ready={bg.status === 'ready' || undefined} width={content.width} height={content.height}
            onLoad={e => {
              const size = { width: e.currentTarget.naturalWidth, height: e.currentTarget.naturalHeight };
              setBg(old => old.url === bg.url ? { ...old, status: 'ready', size } : old);
            }}
            onError={() => setBg(old => old.url === bg.url ? { status: 'none' } : old)} />}
          <TraceLayer width={content.width} height={content.height} scale={scale} segs={segs} aim={aim} />
          {markerNodes}
          {mdrag?.kind === 'point' && (['throw', 'effect', 'point'] as const).map(role => {
            const o = layout.at.get(markerKey(role, mdrag.pointId));
            return o ? <div key={`shadow:${role}`} className="mk-anchor" style={{ left: o.x, top: o.y, zIndex: 0 }}><span className="mk-shadow" data-role={role} aria-hidden="true" /></div> : null;
          })}
          {aim && props.dragEnabled && selectedLineupId && (
            <div className="mk-anchor" style={{ left: aim.x, top: aim.y, zIndex: 5 }}>
              <button type="button" className="mk-aim" aria-label={mapText.aimHandle} style={{ ['--c' as string]: aim.color }}
                onPointerDown={e => { e.stopPropagation(); startDrag({ kind: 'aim', lineupId: selectedLineupId }, e); }}
                onClick={e => e.stopPropagation()} onDoubleClick={e => e.stopPropagation()} />
            </div>
          )}
          {(props.ghostMarkers ?? []).map(g => {
            if (byKey.has(markerKey(g.role, g.pointId))) return null;
            const c = points.find(pt => pt.id === g.pointId)?.coordinate;
            if (!c || !Number.isFinite(c.x) || !Number.isFinite(c.y)) return null;
            return (
              <div key={`ghost:${markerKey(g.role, g.pointId)}`} className="mk-anchor" style={{ left: c.x * content.width, top: c.y * content.height, zIndex: 0 }}>
                <span className="mk-ghost" data-role={g.role} data-ghost-point={g.pointId} aria-hidden="true" />
              </div>
            );
          })}
          {labels.map(l => (
            <div key={`label:${l.key}`} className="mk-anchor" style={{ left: l.x / layout.scale, top: l.y / layout.scale, zIndex: 4 }}>
              <span className="mk-label" style={{ top: l.place === 'below' ? l.markerHalf + 6 : -(l.markerHalf + 6 + l.height) }}>{l.text}</span>
            </div>
          ))}
        </div>
      )}
      {bg.status === 'none' && (
        <div className="map-empty" onPointerDown={e => e.stopPropagation()} onDoubleClick={e => e.stopPropagation()}>
          <span>{mapText.noBackground}</span>
          {noBackgroundAction}
        </div>
      )}
      <ZoomBar canOut={scale > bounds.min * 1.0001} canIn={scale < bounds.max * 0.9999}
        onZoomOut={() => vp && area && (userMoved(), animateTo(buttonZoom(vpRef.current ?? vp, area, -1, fit, insets)))}
        onZoomIn={() => vp && area && (userMoved(), animateTo(buttonZoom(vpRef.current ?? vp, area, 1, fit, insets)))} onFit={doFit} />
    </div>
  );

}

