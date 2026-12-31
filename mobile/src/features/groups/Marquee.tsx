// 03 P4-T4 entry 2: Alt + drag on blank map (author mode) -> accent rectangle, markers inside light up live;
// release -> lineups with an end inside (filter-passing, de-duplicated) -> bar "已选 n 颗 [做成组合] [做成变体] [取消]".
import { useEffect, useRef, useState, type MutableRefObject } from 'react';
import type { LineupVM, WorkspaceModel } from '../../model/types';
import type { MapViewApi } from '../map/MapView';
import { Button } from '../../ui';
import { zh } from '../../text/zh';
import { marqueeLineups, normRect, tooSmall, type Rect } from './editLogic';
import './Marquee.css';

const t = zh.marquee;

export interface MarqueeProps {
  enabled: boolean;
  model: WorkspaceModel;
  lineups: readonly LineupVM[];
  mapApi: MutableRefObject<MapViewApi | null>;
  area(): HTMLElement | null;
  /** Draft protection: false = a draft exists (the guard takes over), do not start. */
  beforeStart(): boolean;
  onMake(kind: 'combo' | 'variant', lineups: readonly LineupVM[]): void;
}

export function Marquee(p: MarqueeProps) {
  const [rect, setRect] = useState<Rect | null>(null);
  const [result, setResult] = useState<LineupVM[] | null>(null);
  const props = useRef(p); props.current = p;
  useEffect(() => {
    const el = p.area();
    if (!el || !p.enabled) return;
    const down = (e: PointerEvent) => {
      if (!e.altKey || e.button !== 0) return;
      const tgt = e.target as HTMLElement;
      if (!tgt.closest('.map-view') || tgt.closest('.mk, .map-zoombar, .card, button, .ws-marquee-bar')) return;
      e.preventDefault(); e.stopPropagation();
      if (!props.current.beforeStart()) return;
      const r = el.getBoundingClientRect();
      const x0 = e.clientX - r.left, y0 = e.clientY - r.top;
      setResult(null);
      setRect({ x0, y0, x1: x0, y1: y0 });
      let last: Rect = { x0, y0, x1: x0, y1: y0 };
      const move = (ev: PointerEvent) => { last = { x0, y0, x1: ev.clientX - r.left, y1: ev.clientY - r.top }; setRect(last); };
      const up = () => {
        window.removeEventListener('pointermove', move, true); window.removeEventListener('pointerup', up, true);
        setRect(null);
        if (tooSmall(last)) return;
        const api = props.current.mapApi.current;
        if (!api) return;
        const m = props.current.model;
        const at = (pid: string) => { const c = m.pointById.get(pid)?.coordinate; return c && Number.isFinite(c.x) && Number.isFinite(c.y) ? api.toArea(c) : null; };
        setResult(marqueeLineups(props.current.lineups, last, at));
      };
      window.addEventListener('pointermove', move, true); window.addEventListener('pointerup', up, true);
    };
    el.addEventListener('pointerdown', down, true);
    return () => el.removeEventListener('pointerdown', down, true);
  }, [p.enabled]); // eslint-disable-line react-hooks/exhaustive-deps
  // n = 0: "框里没有道具", gone after 2 seconds.
  useEffect(() => {
    if (!result || result.length) return;
    const h = window.setTimeout(() => setResult(null), 2000);
    return () => window.clearTimeout(h);
  }, [result]);
  useEffect(() => { if (!p.enabled) { setRect(null); setResult(null); } }, [p.enabled]);
  useEffect(() => {
    if (!result) return;
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') setResult(null); };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [result]);

  const n = rect ? normRect(rect) : null;
  const lit = n && !tooSmall(n) ? (p.mapApi.current?.hitItems() ?? []).filter(h => h.x >= n.x0 && h.x <= n.x1 && h.y >= n.y0 && h.y <= n.y1) : [];
  return (
    <>
      {n && (
        <div className="ws-marquee" aria-hidden="true">
          <div className="ws-marquee-rect" style={{ left: n.x0, top: n.y0, width: n.x1 - n.x0, height: n.y1 - n.y0 }} />
          {lit.map(h => <span key={h.key} className="ws-marquee-lit" data-role={h.role} style={{ left: h.x, top: h.y }} />)}
        </div>
      )}
      {result && (
        <div className="ws-marquee-bar" role="status" aria-label={t.label}>
          {result.length === 0 ? <span>{t.none}</span> : <>
            <span className="ws-marquee-n">{t.selected(result.length)}</span>
            <Button size="sm" variant="primary" onClick={() => { const r = result; setResult(null); p.onMake('combo', r); }}>{t.combo}</Button>
            <Button size="sm" onClick={() => { const r = result; setResult(null); p.onMake('variant', r); }}>{t.variant}</Button>
            <Button size="sm" variant="ghost" onClick={() => setResult(null)}>{t.cancel}</Button>
          </>}
        </div>
      )}
    </>
  );
}
