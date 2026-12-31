import type { Coordinate } from '../../../src-tauri/bindings/Coordinate';
import { zh } from '../../text/zh';
import type { MapOverlayGeometry } from '../map/MapView';
import { normalizedToScreen } from '../map/viewport';
import type { MapToolsSession, ToolSection } from './useMapTools';

const t = zh.mapTools;

export function MapToolMarkers({ geometry, section, tools }: { geometry: MapOverlayGeometry; section: ToolSection; tools: MapToolsSession }) {
  const { viewport, content } = geometry;
  const at = (point: Coordinate) => normalizedToScreen(viewport, point, content);
  const draft = tools.draft?.value;
  const selected = (id: string) => id === tools.selection || id === draft?.id;
  const walls = tools.draft?.kind === 'wallbangs'
    ? [...tools.data.wallbangs.filter(row => row.id !== tools.draft?.value.id), tools.draft.value]
    : tools.data.wallbangs;
  const notes = tools.draft?.kind === 'notes'
    ? [...tools.data.notes.filter(row => row.id !== tools.draft?.value.id), tools.draft.value]
    : tools.data.notes;

  const pin = (coordinate: Coordinate, id: string, name: string, role: 'attack' | 'target' | 'coordinate') => {
    const { x, y } = at(coordinate);
    const active = selected(id);
    const canSelect = !tools.pick && !tools.busy && id !== draft?.id;
    const label = [name, t.positions[role]].filter(Boolean).join(' · ');
    return (
      <button type="button" key={`${id}:${role}`} className="map-tools-pin" data-role={role} data-selected={active || undefined}
        style={{ left: x, top: y }} aria-label={label} title={label} disabled={!canSelect}
        onPointerDown={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()}
        onClick={() => void tools.select(id)}>
        {t.pin[role]}
      </button>
    );
  };

  return (
    <div className="map-tools-markers">
      {section === 'wallbangs' && <>
        <svg className="map-tools-links" aria-hidden="true">
          {walls.map(({ id, attack, target }) => {
            if (!attack || !target) return null;
            const from = at(attack), to = at(target);
            return <line key={id} x1={from.x} y1={from.y} x2={to.x} y2={to.y} data-selected={selected(id) || undefined} />;
          })}
        </svg>
        {walls.flatMap(({ id, title, attack, target }) => [
          attack && pin(attack, id, title, 'attack'),
          target && pin(target, id, title, 'target'),
        ])}
      </>}
      {section === 'notes' && notes.map(({ id, title, coordinate }) => coordinate && pin(coordinate, id, title, 'coordinate'))}
    </div>
  );
}
