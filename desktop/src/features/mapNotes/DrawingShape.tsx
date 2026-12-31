import { memo } from 'react';
import type { MapAnnotation } from '../../kernel/mapTools';
import { KindIcon } from '../../ui';
import { normalizedToContent, type Size } from '../map/viewport';
import type { LineupRefInfo } from './lineupRefs';

interface Props {
  annotation: MapAnnotation;
  content: Size;
  selected: boolean;
  /** Kind `lineup` only: the referenced lineup, or null when it no longer exists. */
  lineup?: LineupRefInfo | null | undefined;
}

/** Stand dot, dashed path and kind icon at the landing, in the lineup kind's colour. */
export function LineupRefShape({ info, content, unit, display, caption, ghost }: {
  info: LineupRefInfo | null; content: Size; unit: number; display: 'path' | 'landing'; caption?: string | undefined; ghost?: boolean;
}) {
  const icon = unit * 2.4;
  if (!info || !(info.land ?? info.stand)) return null;
  const end = normalizedToContent((info.land ?? info.stand)!, content);
  const start = info.land && info.stand && display === 'path' ? normalizedToContent(info.stand, content) : null;
  return (
    <g className="map-drawing-lineup" style={{ color: `var(--kind-${info.kind})` }} opacity={ghost ? 0.55 : 1}>
      {start && <>
        <line x1={start.x} y1={start.y} x2={end.x} y2={end.y} stroke="currentColor" strokeWidth={unit * 0.28} strokeDasharray={`${unit * 0.7} ${unit * 0.5}`} />
        <circle cx={start.x} cy={start.y} r={unit * 0.5} fill="currentColor" stroke="#121822" strokeWidth={unit * 0.15} />
      </>}
      <circle cx={end.x} cy={end.y} r={icon * 0.62} fill="#121822" stroke="currentColor" strokeWidth={unit * 0.22} />
      <g transform={`translate(${end.x - icon / 2} ${end.y - icon / 2})`}><KindIcon kind={info.kind} size={icon} /></g>
      {caption && <text x={end.x + icon * 0.8} y={end.y + unit * 0.5} fill="#f0f2f5" stroke="#121822" strokeWidth={unit * 0.25} paintOrder="stroke" fontSize={unit * 1.5}>{caption}</text>}
    </g>
  );
}

export const DrawingShape = memo(function DrawingShape({ annotation, content, selected, lineup }: Props) {
  const { points, kind, color } = annotation;
  if (!points[0]) return null;
  const a = normalizedToContent(points[0], content);
  const b = normalizedToContent(points[1] ?? points[0], content);
  const width = annotation.width * Math.min(content.width, content.height);
  let shape;

  if (kind === 'lineup') {
    const unit = Math.min(content.width, content.height) * 0.009;
    return (
      <g data-annotation-id={annotation.id} data-lineup-id={annotation.recipeId} data-selected={selected || undefined}>
        {lineup ? <LineupRefShape info={lineup} content={content} unit={unit} display={annotation.display ?? 'path'} caption={annotation.text} />
          : <circle cx={a.x} cy={a.y} r={unit} fill="#5b6270" stroke="#121822" strokeWidth={unit * 0.2} />}
      </g>
    );
  }

  switch (kind) {
    case 'rectangle':
      shape = <rect x={Math.min(a.x, b.x)} y={Math.min(a.y, b.y)} width={Math.abs(b.x - a.x)} height={Math.abs(b.y - a.y)} />;
      break;
    case 'ellipse':
      shape = <ellipse cx={(a.x + b.x) / 2} cy={(a.y + b.y) / 2} rx={Math.abs(b.x - a.x) / 2} ry={Math.abs(b.y - a.y) / 2} />;
      break;
    case 'arrow': {
      const dx = b.x - a.x, dy = b.y - a.y;
      const length = Math.hypot(dx, dy);
      if (!length) return null;
      const head = Math.min(width * 5, length * 0.45);
      const alongX = dx / length * head, alongY = dy / length * head;
      const backX = b.x - alongX, backY = b.y - alongY;
      shape = <path d={`M ${a.x} ${a.y} L ${b.x} ${b.y} M ${backX - alongY * 0.55} ${backY + alongX * 0.55} L ${b.x} ${b.y} L ${backX + alongY * 0.55} ${backY - alongX * 0.55}`} />;
      break;
    }
    case 'text': {
      const fontSize = width * 7.5;
      shape = (
        <text x={a.x} y={a.y + fontSize} fill={color} stroke="#121822" strokeWidth={width * 0.8} paintOrder="stroke" fontSize={fontSize} xmlSpace="preserve">
          {(annotation.text ?? '').split('\n').map((line, index) =>
            <tspan key={index} x={a.x} dy={index ? '1.25em' : 0}>{line || '\u00a0'}</tspan>)}
        </text>
      );
      break;
    }
    default:
      shape = points.length === 1
        ? <circle cx={a.x} cy={a.y} r={width / 2} fill={color} stroke="none" />
        : <polyline points={points.map(point => {
          const p = normalizedToContent(point, content);
          return `${p.x.toFixed(3)},${p.y.toFixed(3)}`;
        }).join(' ')} />;
  }

  return (
    <g data-annotation-id={annotation.id} data-selected={selected || undefined} fill="none" stroke={color} strokeWidth={width} strokeLinecap="round" strokeLinejoin="round">
      {shape}
    </g>
  );
});
