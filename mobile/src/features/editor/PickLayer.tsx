// 03 P3-T2 map overlay while picking: prompt bar, rubber band (arrow toward the effect end), reuse hint, new-end marks.
import { useEffect, useRef, useState, type MutableRefObject } from 'react';
import type { Location } from '../../../src-tauri/bindings/Location';
import type { MapViewApi, MarkerRef } from '../map/MapView';
import type { HitItem } from '../map/hit';
import type { PickState } from './pick';
import type { PointDraft } from './draft';
import { zh } from '../../text/zh';
import './PickLayer.css';

const t = zh.editor;

export interface PickLayerProps {
  /** null: not picking — only the draft's new ends and the line between the ends are drawn. */
  pick: PickState | null;
  stand: PointDraft;
  land: PointDraft;
  locations: readonly Location[];
  mapApi: MutableRefObject<MapViewApi | null>;
  area: () => HTMLElement | null;
  /** Bumped on every viewport frame so anchored drawings follow pan / zoom. */
  viewTick: number;
  onHover(m: MarkerRef | null): void;
  onSkip(): void;
  onCancel(): void;
}

const coordOf = (p: PointDraft, locs: readonly Location[]) =>
  p.mode === 'new' ? (p.x !== null && p.y !== null ? { x: p.x, y: p.y } : null)
    : p.mode === 'existing' ? locs.find(l => l.id === p.pointId)?.coordinate ?? null : null;

export function PickLayer(p: PickLayerProps) {
  const [mouse, setMouse] = useState<{ x: number; y: number } | null>(null);
  const [hit, setHit] = useState<HitItem | null>(null);
  const pickingRef = useRef(!!p.pick); pickingRef.current = !!p.pick;
  useEffect(() => { if (!p.pick) setHit(null); }, [p.pick]);
  useEffect(() => {
    const el = p.area();
    if (!el) return;
    const move = (e: PointerEvent) => {
      const r = el.getBoundingClientRect();
      const x = e.clientX - r.left, y = e.clientY - r.top;
      setMouse({ x, y });
      const h = pickingRef.current ? p.mapApi.current?.hitAt(x, y) ?? null : null;
      setHit(prev => (prev?.key === h?.key ? prev : h));
    };
    const out = () => { setMouse(null); setHit(null); };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerleave', out);
    return () => { el.removeEventListener('pointermove', move); el.removeEventListener('pointerleave', out); };
  }, [p.area, p.mapApi]); // eslint-disable-line react-hooks/exhaustive-deps
  const hoverCb = p.onHover;
  useEffect(() => { hoverCb(hit ? { pointId: hit.pointId, role: hit.role } : null); }, [hit]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => hoverCb(null), []); // eslint-disable-line react-hooks/exhaustive-deps

  const api = p.mapApi.current;
  void p.viewTick;
  const ends = p.pick ?? { stand: p.stand, land: p.land };
  const toArea = (e: PointDraft) => { const c = coordOf(e, p.locations); return c && api ? api.toArea(c) : null; };
  let line: { x1: number; y1: number; x2: number; y2: number } | null = null;
  const step = p.pick?.step ?? 'land';
  if (p.pick) {
    const fixed = toArea(step === 'land' ? ends.stand : ends.land);
    const cursor = hit ? { x: hit.x, y: hit.y } : mouse;
    // Arrow always points at the effect end: at the cursor while placing the effect, at the fixed end while placing the stand.
    line = fixed && cursor ? (step === 'land' ? { x1: fixed.x, y1: fixed.y, x2: cursor.x, y2: cursor.y } : { x1: cursor.x, y1: cursor.y, x2: fixed.x, y2: fixed.y }) : null;
  } else {
    const a = toArea(ends.stand), b = toArea(ends.land);
    // Existing ends already have their trace on the map; draw the line only when an end is new.
    line = a && b && (ends.stand.mode === 'new' || ends.land.mode === 'new') ? { x1: a.x, y1: a.y, x2: b.x, y2: b.y } : null;
  }
  const marks = (['stand', 'land'] as const).flatMap(role => {
    const e = ends[role];
    if (e.mode !== 'new' || !api) return [];
    const c = coordOf(e, p.locations);
    const a = c ? api.toArea(c) : null;
    return a ? [{ role, ...a }] : [];
  });
  return (
    <div className="pick-layer" aria-live="polite">
      <svg className="pick-svg" aria-hidden="true">
        <defs>
          <marker id="pick-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="8" markerHeight="8" orient="auto-start-reverse">
            <path d="M0,0 L10,5 L0,10 z" fill="#fff" />
          </marker>
        </defs>
        {line && <line x1={line.x1} y1={line.y1} x2={line.x2} y2={line.y2} className="pick-band" markerEnd="url(#pick-arrow)" />}
        {marks.map(m => m.role === 'land'
          ? <rect key={m.role} x={m.x - 13} y={m.y - 13} width={26} height={26} rx={8} className="pick-mark" />
          : <circle key={m.role} cx={m.x} cy={m.y} r={9} className="pick-mark" />)}
      </svg>
      {p.pick && hit && <span className="pick-reuse" style={{ left: hit.x, top: hit.y - (hit.role === 'effect' ? 22 : 18) }}>{t.reuseHint}</span>}
      {p.pick && <div className="pick-bar" role="status" onPointerDown={e => e.stopPropagation()} onPointerUp={e => e.stopPropagation()} onClick={e => e.stopPropagation()}>
        <span className="pick-dot" aria-hidden="true" />
        <strong>{step === 'stand' ? t.pickStand : t.pickLand}</strong>
        <span className="pick-hint">{t.pickHint}</span>
        <button type="button" className="pick-btn" onClick={p.onSkip}>{t.skip}</button>
        <button type="button" className="pick-btn" onClick={p.onCancel}>{t.escCancel}</button>
      </div>}
    </div>
  );
}
