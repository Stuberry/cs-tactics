// P1-T5 marker drawings. Positioned by the caller inside a 0×0 anchor that is already counter-scaled,
// so every size here is in screen pixels.
import { memo } from 'react';
import type { FocusEvent, MouseEvent, PointerEvent } from 'react';
import type { Kind } from '../../model';
import { KindIcon } from '../../ui';
import type { MarkerRole } from './markers';
import './Marker.css';

export interface MarkerProps {
  /** Content-pixel position of the counter-scaled anchor. */
  x: number;
  y: number;
  role: MarkerRole;
  pointId: string;
  kinds: readonly Kind[];
  /** Throw ring colour: single kind or mixed. */
  ringKind?: Kind | 'mixed';
  count: number;
  label: string;
  dimmed: boolean;
  hovered: boolean;
  selected: boolean;
  /** P4-T2: member order of an open combo ("2", "1+"). */
  order?: string | undefined;
  /** P4-T2: candidate of a variant nobody chose yet. */
  question?: boolean | undefined;
  /** P1-T4b: overlapping markers stack; hovered / selected / pinned / editing draw on top. */
  raised?: boolean;
  onClick(pointId: string, role: MarkerRole, e: MouseEvent): void;
  onEnter(pointId: string, role: MarkerRole): void;
  onLeave(pointId: string, role: MarkerRole): void;
  /** P3-T14: pointer down (drag-to-move in author mode). */
  onDown?: ((pointId: string, role: MarkerRole, e: PointerEvent) => void) | undefined;
}

const kindVar = (k: Kind | 'mixed') => (k === 'mixed' ? 'var(--kind-map-other)' : `var(--kind-map-${k})`);

function Cells({ kinds }: { kinds: readonly Kind[] }) {
  if (kinds.length <= 1) return <span className="mk-cell" data-kind={kinds[0] ?? 'other'} style={{ background: kindVar(kinds[0] ?? 'other') }}><KindIcon kind={kinds[0] ?? 'other'} size={16} /></span>;
  const n = kinds.length;
  const shown = n > 4 ? kinds.slice(0, 3) : kinds;
  return (
    <span className="mk-grid" data-n={Math.min(n, 4)}>
      {shown.map(k => <span key={k} className="mk-cell" data-kind={k} style={{ background: kindVar(k) }}><KindIcon kind={k} size={12} /></span>)}
      {n > 4 && <span className="mk-cell mk-more">+{n - 3}</span>}
    </span>
  );
}

const canTranslate = typeof CSS !== 'undefined' && CSS.supports('translate', '1px');

export const Marker = memo(function Marker({ x, y, role, pointId, kinds, ringKind, count, label, dimmed, hovered, selected, order, question, raised, onClick, onEnter, onLeave, onDown }: MarkerProps) {
  const stop = (e: PointerEvent) => { if (e.pointerType !== 'touch' || onDown) e.stopPropagation(); onDown?.(pointId, role, e); };
  return (
    <div className="mk-anchor mk-position" style={{ ...(canTranslate ? { translate: x + 'px ' + y + 'px' } : { left: x, top: y }), zIndex: raised ? 3 : role === 'effect' ? 1 : 2 }}>
    <button type="button" className="mk" data-role={role} data-point-id={pointId} aria-label={label}
      data-dimmed={dimmed || undefined} data-hovered={hovered || undefined} data-selected={selected || undefined}
      aria-pressed={selected}
      onPointerDown={stop} onDoubleClick={e => e.stopPropagation()}
      onClick={e => { e.stopPropagation(); onClick(pointId, role, e); }}
      onPointerEnter={e => { if (e.pointerType !== 'touch') onEnter(pointId, role); }} onPointerLeave={e => { if (e.pointerType !== 'touch') onLeave(pointId, role); }}
      onFocus={(_e: FocusEvent) => onEnter(pointId, role)} onBlur={() => onLeave(pointId, role)}>
      {role === 'effect' && <span className="mk-square"><Cells kinds={kinds} /></span>}
      {role === 'throw' && <span className="mk-ring" style={{ ['--c' as string]: kindVar(ringKind ?? 'mixed') }}><span className="mk-dot" /></span>}
      {role === 'point' && <span className="mk-orphan" />}
      {count >= 2 && <span className="mk-count">{count}</span>}
      {order && <span className="mk-order" data-order={order}>{order}</span>}
      {question && <span className="mk-order mk-question" data-low={order ? true : undefined}>?</span>}
    </button>
    </div>
  );
});
