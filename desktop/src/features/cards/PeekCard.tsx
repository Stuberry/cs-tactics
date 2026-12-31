// Hover list ("peek"): a point's lineups shown next to its marker while the pointer is on it (B1).
// Not part of the card stack; it never yields the map. Positioned like the anchored point card (anchor.ts).
import { useCallback, useImperativeHandle, useLayoutEffect, useRef, type MutableRefObject, type Ref } from 'react';
import type { LineupVM, WorkspaceModel } from '../../model/types';
import type { MapViewApi } from '../map/MapView';
import type { MarkerRole } from '../map/markers';
import { openViewer } from '../lineup/viewer';
import { zh } from '../../text/zh';
import { zhPeek } from '../../text/zhPeek';
import { anchorToMarker } from './anchor';
import { PointCard } from './PointCard';
import type { PointRole } from './stack';
import './CardHost.css';

export interface PeekHandle { reposition(): void }

export interface PeekCardProps {
  model: WorkspaceModel;
  pointId: string;
  onPoint?: ((id: string, role: PointRole) => void) | undefined;
  role: PointRole;
  marker: MarkerRole;
  rows: readonly LineupVM[];
  index: number;
  author: boolean;
  mapApi: MutableRefObject<MapViewApi | null>;
  mapArea: () => HTMLElement | null;
  handle?: Ref<PeekHandle> | undefined;
  onIndex(i: number): void;
  onOpen(l: LineupVM): void;
  onEdit(l: LineupVM): void;
  onRole(role: PointRole): void;
  onNewHere(): void;
  onEditPoint(): void;
  onDeletePoint(): void;
  onTodo(text: string): void;
  onEnter(): void;
  onLeave(): void;
}

export function PeekCard(p: PeekCardProps) {
  const boxRef = useRef<HTMLDivElement>(null);
  const tailRef = useRef<HTMLSpanElement>(null);
  const pRef = useRef(p); pRef.current = p;
  const reposition = useCallback((moving = false) => {
    const { mapApi, mapArea, pointId, marker } = pRef.current;
    const el = boxRef.current, api = mapApi.current, view = api?.getView();
    if (!el || !api || !view) return;
    anchorToMarker({ moving, el, tail: tailRef.current, api, area: view.area, host: mapArea(), pointId, marker, avoidDocked: true });
  }, []);
  useImperativeHandle(p.handle, () => ({ reposition: () => reposition(true) }), [reposition]);
  useLayoutEffect(() => { reposition(); });

  const point = p.model.pointById.get(p.pointId);
  if (!point) return null;
  return (
    <div ref={boxRef} className="ch card pc-peek" data-mode="anchored" role="dialog" aria-modal="false" aria-label={zhPeek.region(point.name)}
      onPointerEnter={p.onEnter} onPointerLeave={p.onLeave}>
      <div className="ch-content">
        <PointCard point={point} role={p.role} rows={p.rows} counts={{ stand: point.asStand.length, land: point.asLand.length }} model={p.model}
          cursor={Math.min(p.index, Math.max(0, p.rows.length - 1))} variant="peek" author={p.author} pinned={false} showHint={false}
          onCursor={p.onIndex} onOpenLineup={p.onOpen} onPoint={p.onPoint} onRole={p.onRole} onPin={() => {}} onClose={() => {}} onTodo={p.onTodo}
          onEditLineup={p.onEdit} onNewHere={p.onNewHere}
          onStandImage={() => { if (point.standImage) openViewer([{ media: point.standImage, name: zh.cards.standImage }], 0, p.rows[0]?.kind ?? 'other'); }}
          onEditPoint={p.onEditPoint} onDeletePoint={p.onDeletePoint} />
      </div>
      <span ref={tailRef} className="ch-tail" aria-hidden="true" />
    </div>
  );
}
