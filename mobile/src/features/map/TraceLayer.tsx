// P1-T5 traces: straight dashed white lines in content coordinates; all screen sizes divided by scale.
import { memo } from 'react';

export type TraceStyle = 'main' | 'secondary' | 'all';
export interface TraceSeg { readonly id: string; readonly x1: number; readonly y1: number; readonly x2: number; readonly y2: number; readonly style: TraceStyle; /** P4-T2: hovered card row. */ readonly thick?: boolean | undefined }
export interface AimMark { readonly fromX: number; readonly fromY: number; readonly x: number; readonly y: number; readonly color: string }

export const THICK_WIDTH = 3;
export const TRACE = { minScreen: 70, padThrow: 24, padEffect: 34, dash: 7, gap: 6, arrowLen: 12, arrowBase: 11 } as const;
const WIDTH: Record<TraceStyle, number> = { main: 2.2, secondary: 1.6, all: 1.2 };
const OPACITY: Record<TraceStyle, number> = { main: 1, secondary: .38, all: .12 };

/** Segment endpoints in content px; returns null when too short on screen. Exported for tests/hit logic. */
export function traceGeometry(s: TraceSeg, scale: number) {
  const dx = s.x2 - s.x1, dy = s.y2 - s.y1, len = Math.hypot(dx, dy), screen = len * scale;
  if (screen < TRACE.minScreen) return null;
  const ux = dx / len, uy = dy / len, k = 1 / scale;
  const sx = s.x1 + ux * TRACE.padThrow * k, sy = s.y1 + uy * TRACE.padThrow * k;
  const tipX = s.x2 - ux * TRACE.padEffect * k, tipY = s.y2 - uy * TRACE.padEffect * k;
  const baseX = tipX - ux * TRACE.arrowLen * k, baseY = tipY - uy * TRACE.arrowLen * k;
  const hx = -uy * TRACE.arrowBase / 2 * k, hy = ux * TRACE.arrowBase / 2 * k;
  return { sx, sy, ex: baseX, ey: baseY, tipX, tipY, arrow: `${tipX},${tipY} ${baseX + hx},${baseY + hy} ${baseX - hx},${baseY - hy}` };
}

export const TraceLayer = memo(function TraceLayer({ width, height, scale, segs, aim }: { width: number; height: number; scale: number; segs: readonly TraceSeg[]; aim?: AimMark | null }) {
  const k = 1 / scale;
  return (
    <svg className="map-traces" width={width} height={height} viewBox={`0 0 ${width} ${height}`} aria-hidden="true">
      {segs.map(s => {
        const g = traceGeometry(s, scale);
        if (!g) return null;
        const arrowLess = s.style === 'all';
        return (
          <g key={s.id} opacity={OPACITY[s.style]} data-trace={s.id} data-style={s.style} data-thick={s.thick || undefined}>
            <line x1={g.sx} y1={g.sy} x2={arrowLess ? g.tipX : g.ex} y2={arrowLess ? g.tipY : g.ey}
              stroke="#fff" strokeWidth={(s.thick ? THICK_WIDTH : WIDTH[s.style]) * k} strokeDasharray={`${TRACE.dash * k} ${TRACE.gap * k}`} strokeLinecap="butt" />
            {!arrowLess && <polygon points={g.arrow} fill="#fff" />}
          </g>
        );
      })}
      {aim && (
        <g>
          <line x1={aim.fromX} y1={aim.fromY} x2={aim.x} y2={aim.y} stroke="#fff" strokeOpacity={.7} strokeWidth={1 * k} />
          <rect x={aim.x - 6 * k / Math.SQRT2} y={aim.y - 6 * k / Math.SQRT2} width={12 * k / Math.SQRT2} height={12 * k / Math.SQRT2}
            transform={`rotate(45 ${aim.x} ${aim.y})`} fill="var(--map-ring)" stroke={aim.color} strokeWidth={2 * k} />
        </g>
      )}
    </svg>
  );
});
