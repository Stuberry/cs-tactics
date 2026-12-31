import { Maximize, Minus, Plus } from 'lucide-react';
import { zh } from '../../text/zh';

const mapText = zh.map;

export function ZoomBar({ onZoomOut, onZoomIn, onFit, canOut, canIn }: { onZoomOut(): void; onZoomIn(): void; onFit(): void; canOut: boolean; canIn: boolean }) {
  return (
    <div className="map-zoombar" role="toolbar" aria-label={mapText.toolbar} onPointerDown={e => e.stopPropagation()} onDoubleClick={e => e.stopPropagation()}>
      <button type="button" aria-label={mapText.zoomOut} title={mapText.zoomOut} disabled={!canOut} onClick={onZoomOut}><Minus size={16} aria-hidden="true" /></button>
      <button type="button" aria-label={mapText.zoomIn} title={mapText.zoomIn} disabled={!canIn} onClick={onZoomIn}><Plus size={16} aria-hidden="true" /></button>
      <button type="button" aria-label={mapText.fit} title={mapText.fit} onClick={onFit}><Maximize size={15} aria-hidden="true" /></button>
    </div>
  );
}
