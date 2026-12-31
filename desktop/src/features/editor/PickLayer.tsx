// 03 P3-T2 map overlay while picking: prompt bar, rubber band (arrow toward the effect end), reuse hint, new-end marks.
import { yieldViewport } from '../cards/placement';
import { useLayoutEffect, useRef, type MutableRefObject } from 'react';
import type { Location } from '../../../src-tauri/bindings/Location';
import type { MapViewApi } from '../map/MapView';
import type { PickState } from './pick';
import type { PointDraft } from './draft';
import { zh } from '../../text/zh';
import './PickLayer.css';

const t = zh.editor;

export interface PickLayerProps {
  /** Keep the draft preview visible after picking. */
  pick: PickState | null;
  stand: PointDraft;
  land: PointDraft;
  locations: readonly Location[];
  mapApi: MutableRefObject<MapViewApi | null>;
  area: () => HTMLElement | null;
  redraw: MutableRefObject<(() => void) | null>;
  narrow: boolean;
  creating: boolean;
  onSkip(): void;
  onCancel(): void;
}

const coordOf = (p: PointDraft, locs: readonly Location[]) =>
  p.mode === 'new' ? (p.x !== null && p.y !== null ? { x: p.x, y: p.y } : null)
    : p.mode === 'existing' ? locs.find(l => l.id === p.pointId)?.coordinate ?? null : null;

// Measure the final dock position, independent of the entrance animation.
function dockOverlap(host: HTMLElement) {
  const body = host.closest<HTMLElement>('.ws-body');
  if (!body) return 0;
  const width = body.querySelector<HTMLElement>('.ed')?.offsetWidth ?? 580;
  return Math.max(0, host.offsetLeft + host.offsetWidth + width - body.clientWidth);
}

export function PickLayer(p: PickLayerProps) {
  const band = useRef<HTMLSpanElement>(null), arrow = useRef<HTMLSpanElement>(null);
  const startMark = useRef<SVGGElement>(null), endMark = useRef<SVGGElement>(null);
  const hint = useRef<HTMLSpanElement>(null), rail = useRef<HTMLDivElement>(null);
  const picking = !!p.pick;
  const step = p.pick?.step ?? 'land';
  const ends = p.pick ?? p;
  const api = p.mapApi.current;
  const stand = coordOf(ends.stand, p.locations), land = coordOf(ends.land, p.locations);
  const showStand = !!stand && (p.creating || ends.stand.mode === 'new');
  const showLand = !!land && (p.creating || ends.land.mode === 'new');

  // The cursor is transient. Keep it off the React render path and update only
  // the moving line end, the reuse label and the two affected marker buttons.
  useLayoutEffect(() => {
    const host = p.area(), map = p.mapApi.current, line = band.current;
    const tip = arrow.current;
    if (!host || !map || !line || !tip) return;
    const label = hint.current;
    let bounds = host.getBoundingClientRect();
    let frame = 0, sample: PointerEvent | null = null;
    let key: string | undefined;
    let a = stand && map.toArea(stand), b = land && map.toArea(land);
    // A fixed-size stroke and arrowhead use only compositor transforms.
    // Changing SVG line endpoints would invalidate layout on every frame.
    const showLine = (show: boolean) => {
      const visibility = show ? 'visible' : 'hidden';
      if (line.style.visibility !== visibility) line.style.visibility = tip.style.visibility = visibility;
    };
    const drawLine = (from: { x: number; y: number }, to: { x: number; y: number }) => {
      const dx = to.x - from.x, dy = to.y - from.y, length = Math.hypot(dx, dy);
      if (length < 12) { showLine(false); return; }
      const angle = Math.atan2(dy, dx);
      line.style.transform = `translate3d(${from.x}px,${from.y}px,0) rotate(${angle}rad) scaleX(${(length - 7) / 32})`;
      tip.style.transform = `translate3d(${to.x}px,${to.y}px,0) rotate(${angle}rad)`;
      showLine(true);
    };
    const paint = () => {
      frame = 0;
      if (!sample || !label) return;
      const x = sample.clientX - bounds.left, y = sample.clientY - bounds.top;
      const hit = map.hitAt(x, y);
      if (hit?.key !== key) {
        key = hit?.key;
        map.highlightPick(hit);
        label.style.visibility = hit ? 'visible' : 'hidden';
      }
      if (hit) label.style.transform = `translate3d(${hit.x}px,${hit.y - (hit.role === 'effect' ? 22 : 18)}px,0) translate(-50%,-100%)`;
      const cursor = hit ?? { x, y };
      if (step === 'land' && a) drawLine(a, cursor);
      else if (step === 'stand' && b) drawLine(cursor, b);
    };
    const redraw = () => {
      a = stand && map.toArea(stand);
      b = land && map.toArea(land);
      if (a) {
        startMark.current?.setAttribute('transform', `translate(${a.x} ${a.y})`);
      }
      if (b) {
        endMark.current?.setAttribute('transform', `translate(${b.x} ${b.y})`);
      }
      if (sample) { cancelAnimationFrame(frame); paint(); }
      else if (!picking && a && b && (showLand || showStand)) drawLine(a, b);
      else showLine(false);
    };
    const move = (e: PointerEvent) => {
      sample = e;
      if (!frame) frame = requestAnimationFrame(paint);
    };
    const out = () => {
      sample = null;
      cancelAnimationFrame(frame);
      frame = 0;
      key = undefined;
      map.highlightPick(null);
      if (label) label.style.visibility = 'hidden';
      showLine(false);
    };
    const resize = () => {
      bounds = host.getBoundingClientRect();
      if (rail.current) rail.current.style.right = p.narrow ? '' : dockOverlap(host) + 12 + 'px';
    };
    const observer = new ResizeObserver(resize);
    if (picking) {
      resize();
      observer.observe(host);
      host.addEventListener('pointermove', move);
      host.addEventListener('pointerleave', out);
    }
    p.redraw.current = redraw;
    redraw();
    return () => {
      p.redraw.current = null;
      observer.disconnect();
      cancelAnimationFrame(frame);
      map.highlightPick(null);
      if (label) label.style.visibility = 'hidden';
      host.removeEventListener('pointermove', move);
      host.removeEventListener('pointerleave', out);
    };
  }, [picking, step, p.narrow, p.area, p.mapApi, p.redraw, stand?.x, stand?.y, land?.x, land?.y, showStand, showLand]);

  // Make room once per new endpoint or pick step, never on typing or pan.
  useLayoutEffect(() => {
    const host = p.area();
    if (!api || !host || (!p.creating && !picking) || (p.narrow && !picking)) return;
    const points = [stand, land].filter((c): c is NonNullable<typeof c> => !!c);
    if (!points.length) return;
    const frame = requestAnimationFrame(() => {
      const view = api.getView();
      if (!view) return;
      const covered = p.narrow ? 0 : dockOverlap(host);
      const insets = { left: 0, top: picking ? (host.clientWidth < 600 ? 108 : 60) : 0, bottom: p.narrow ? 84 : 0,
        right: Math.min(covered, Math.max(0, view.area.width - 160)) };
      const target = yieldViewport({ ...view, points, card: null, insets, manual: false });
      if (target) api.animateTo(target, 235);
    });
    return () => cancelAnimationFrame(frame);
  }, [api, p.area, p.narrow, p.creating, picking, step, stand?.x, stand?.y, land?.x, land?.y]);
  return (
    <div className="pick-layer" data-tracking={picking || undefined}>
      <span ref={band} className="pick-band" aria-hidden="true" />
      <span ref={arrow} className="pick-tip" aria-hidden="true" />
      <svg className="pick-svg" aria-hidden="true">
        {showStand && <g ref={startMark}><circle r={9} className="pick-mark" /></g>}
        {showLand && <g ref={endMark}><rect x={-13} y={-13} width={26} height={26} rx={8} className="pick-mark" /></g>}
      </svg>
      {picking && <span ref={hint} className="pick-reuse">{t.reuseHint}</span>}
      {picking && <div className="pick-rail" ref={rail}><div className="pick-bar" role="status" onPointerDown={e => e.stopPropagation()} onPointerUp={e => e.stopPropagation()} onClick={e => e.stopPropagation()}>
        <span className="pick-dot" aria-hidden="true" />
        <strong key={step}>{step === 'stand' ? t.pickStand : t.pickLand}</strong>
        <span className="pick-hint">{t.pickHint}</span>
        <button type="button" className="pick-btn" onClick={p.onSkip}>{t.skip}</button>
        <button type="button" className="pick-btn" onClick={p.onCancel}>{t.escCancel}</button>
      </div></div>}
    </div>
  );
}
