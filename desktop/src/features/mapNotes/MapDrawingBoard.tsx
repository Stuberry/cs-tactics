import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { ArrowUpRight, Circle, Eraser, Hand, Library, MousePointer2, PenLine, Redo2, Repeat2, Route, Square, Type, Undo2 } from 'lucide-react';
import type { Coordinate } from '../../../src-tauri/bindings/Coordinate';
import type { Kind } from '../../../src-tauri/bindings/Kind';
import type { MapAnnotation } from '../../kernel/mapTools';
import { zh } from '../../text/zh';
import { KindIcon } from '../../ui';
import { zhDrawing as labels } from '../../text/zhDrawing';
import type { MapOverlayGeometry } from '../map/MapView';
import { contentToNormalized, normalizedToContent, normalizedToScreen, screenToContent, type Point2 } from '../map/viewport';
import { DrawingShape, LineupRefShape } from './DrawingShape';
import { LibraryPanel, NearestPanel, type LineupGroupOption } from './LineupPanel';
import { anchorOf, type LineupIndex } from './lineupRefs';
import './MapDrawingBoard.css';

type Tool = 'pan' | 'select' | 'pen' | 'arrow' | 'rectangle' | 'ellipse' | 'text' | 'erase' | 'lineup';
export type LineupMode = 'nearest' | 'library';
export interface CreateLineupRequest { kind: Kind; throwAt: Coordinate | null; effectAt: Coordinate | null }
const LINEUP_KINDS: readonly Kind[] = ['smoke', 'flash', 'molotov', 'he'];
type ShapeTool = 'pen' | 'arrow' | 'rectangle' | 'ellipse';
type Gesture =
  | { mode: 'draw'; id: number; start: Point2; limit: number; annotation: MapAnnotation }
  | { mode: 'move'; id: number; start: Point2; original: MapAnnotation; annotation: MapAnnotation };

const tools = [
  { key: 'pan', Icon: Hand },
  { key: 'select', Icon: MousePointer2 },
  { key: 'pen', Icon: PenLine },
  { key: 'arrow', Icon: ArrowUpRight },
  { key: 'rectangle', Icon: Square },
  { key: 'ellipse', Icon: Circle },
  { key: 'text', Icon: Type },
  { key: 'erase', Icon: Eraser },
] as const;
const colors = [
  { value: '#FFCD70', name: labels.colors.amber },
  { value: '#69D9FF', name: labels.colors.cyan },
  { value: '#FF83A7', name: labels.colors.pink },
  { value: '#FFFFFF', name: labels.colors.white },
] as const;
const MAX_STROKE_POINTS = 8192;
const MAX_MAP_POINTS = 100_000;
const MAX_TEXT_BYTES = 2000;
const textEncoder = new TextEncoder();
const STROKE_WIDTH = 0.0035;
const HISTORY_LIMIT = 64;
const clamp = (number: number, min: number, max: number) => Math.max(min, Math.min(max, number));
const inside = (point: Point2) => point.x >= 0 && point.x <= 1 && point.y >= 0 && point.y <= 1;
const withinMap = (point: Point2): Point2 => ({ x: clamp(point.x, 0, 1), y: clamp(point.y, 0, 1) });

interface Props {
  geometry: MapOverlayGeometry;
  annotations: readonly MapAnnotation[];
  onChange(annotations: MapAnnotation[]): void;
  disabled?: boolean;
  onPendingChange?(pending: boolean): void;
  /** Lineups of this map, for drawing and inserting lineup references. */
  lineups?: LineupIndex | undefined;
  lineupGroups?: readonly LineupGroupOption[] | undefined;
  recentLineups?: readonly string[] | undefined;
  lineupMode?: LineupMode | undefined;
  onLineupMode?(mode: LineupMode): void;
  /** Opens the lineup editor prefilled with the picked positions; the new lineup is referenced once saved. */
  onCreateLineup?(request: CreateLineupRequest): void;
  onOpenLineup?(id: string): void;
  /** Reuse hints shown next to "新建道具并引用". */
  reuseNames?(request: CreateLineupRequest): { stand: string | null; land: string | null };
  /** Other visible layers, bottom to top, drawn under the editable one and read-only. */
  underlays?: readonly { readonly id: string; readonly annotations: readonly MapAnnotation[] }[] | undefined;
  /** Pen colour to start with, such as the active layer's colour. */
  defaultColor?: string | undefined;
  /** Points used by the rest of the map, for the shared point budget. */
  otherPoints?: number | undefined;
  /** Shown instead of the toolbar's normal state, for example when the active layer is locked or hidden. */
  readOnlyNotice?: string | undefined;
}

const NO_LINEUPS: LineupIndex = new Map();

function makeAnnotation(kind: ShapeTool | 'text', point: Point2, color: string): MapAnnotation {
  return { id: crypto.randomUUID(), kind, color, points: [point], width: STROKE_WIDTH };
}

function moveAnnotation(annotation: MapAnnotation, start: Point2, end: Point2): MapAnnotation {
  let minX = 1, maxX = 0, minY = 1, maxY = 0;
  for (const { x, y } of annotation.points) {
    minX = Math.min(minX, x);
    maxX = Math.max(maxX, x);
    minY = Math.min(minY, y);
    maxY = Math.max(maxY, y);
  }
  const dx = clamp(end.x - start.x, -minX, 1 - maxX);
  const dy = clamp(end.y - start.y, -minY, 1 - maxY);
  if (!dx && !dy) return annotation;
  return { ...annotation, points: annotation.points.map(p => withinMap({ x: p.x + dx, y: p.y + dy })) };
}

export default function MapDrawingBoard({ geometry: { viewport, content, area }, annotations, onChange, disabled = false, onPendingChange,
  lineups = NO_LINEUPS, lineupGroups = [], recentLineups = [], lineupMode = 'nearest', onLineupMode, onCreateLineup, onOpenLineup, reuseNames,
  underlays = [], defaultColor, otherPoints = 0, readOnlyNotice }: Props) {
  const [tool, setTool] = useState<Tool>('pan');
  const [lineupKind, setLineupKind] = useState<Kind>('smoke');
  const [aim, setAim] = useState<{ throwAt: Coordinate | null; effectAt: Coordinate | null }>({ throwAt: null, effectAt: null });
  const [picked, setPicked] = useState<string[]>([]);
  const [hoverLineup, setHoverLineup] = useState<string | null>(null);
  const [color, setColor] = useState<string>(defaultColor ?? colors[0].value);
  useEffect(() => { if (defaultColor) setColor(defaultColor); }, [defaultColor]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const gestureRef = useRef<Gesture | null>(null);
  const [preview, setPreview] = useState<MapAnnotation | null>(null);
  const [textDraft, setTextDraft] = useState<{ annotation: MapAnnotation; value: string } | null>(null);
  const [notice, setNotice] = useState('');
  const [history, setHistory] = useState<{ past: (readonly MapAnnotation[])[]; future: (readonly MapAnnotation[])[] }>({ past: [], future: [] });
  const surface = useRef<HTMLDivElement>(null);
  const drawing = useRef<SVGSVGElement>(null);
  const reportPending = useRef(onPendingChange);
  reportPending.current = onPendingChange;

  useEffect(() => () => reportPending.current?.(false), []);

  const activeTool = disabled || textDraft ? 'pan' : tool;
  const selected = selectedId ? annotations.find(annotation => annotation.id === selectedId) : undefined;
  const pointCount = useMemo(() => otherPoints + annotations.reduce((sum, annotation) => sum + annotation.points.length, 0), [annotations, otherPoints]);
  const editingText = textDraft && annotations.some(annotation => annotation.id === textDraft.annotation.id);
  const textTooLong = !!textDraft && textEncoder.encode(textDraft.value.trim()).length > MAX_TEXT_BYTES;

  function commit(next: MapAnnotation[]) {
    setHistory({ past: [...history.past.slice(1 - HISTORY_LIMIT), annotations], future: [] });
    setNotice('');
    onChange(next);
  }

  function undo() {
    if (disabled || textDraft || gestureRef.current || history.past.length === 0) return;
    const previous = history.past[history.past.length - 1]!;
    setHistory({ past: history.past.slice(0, -1), future: [annotations, ...history.future] });
    setNotice('');
    onChange([...previous]);
  }

  function redo() {
    if (disabled || textDraft || gestureRef.current || history.future.length === 0) return;
    const [next, ...future] = history.future;
    setHistory({ past: [...history.past, annotations], future });
    setNotice('');
    onChange([...next!]);
  }

  const onCanvas = useMemo(() => new Set(annotations.flatMap(a => (a.kind === 'lineup' && a.recipeId ? [a.recipeId] : []))), [annotations]);

  function insertLineups(ids: readonly string[]) {
    const added = ids.filter(id => !onCanvas.has(id)).flatMap(id => {
      const info = lineups.get(id);
      const at = info && anchorOf(info);
      return at ? [{ id: crypto.randomUUID(), kind: 'lineup' as const, recipeId: id, color, width: STROKE_WIDTH, points: [withinMap(at)] }] : [];
    });
    if (added.length) commit([...annotations, ...added]);
    setPicked([]);
    setHoverLineup(null);
    setAim({ throwAt: null, effectAt: null });
  }

  function chooseTool(key: Tool, kind?: Kind) {
    setTool(key);
    if (kind) setLineupKind(kind);
    setSelectedId(null);
    setNotice('');
    setAim({ throwAt: null, effectAt: null });
    setPicked([]);
    setHoverLineup(null);
  }

  function erase(id: string) {
    if (selectedId === id) setSelectedId(null);
    commit(annotations.filter(annotation => annotation.id !== id));
  }

  function startText(annotation: MapAnnotation) {
    setTextDraft({ annotation, value: annotation.text ?? '' });
    setNotice('');
    reportPending.current?.(true);
  }

  function finishText(save: boolean) {
    if (!textDraft) return;
    const value = textDraft.value.trim();
    if (save) {
      if (!value || textTooLong || disabled) return;
      if (textDraft.annotation.text !== value) {
        const updated = { ...textDraft.annotation, text: value };
        commit(editingText
          ? annotations.map(annotation => annotation.id === updated.id ? updated : annotation)
          : [...annotations, updated]);
      }
    }
    setTextDraft(null);
    reportPending.current?.(false);
    drawing.current?.focus();
  }

  function mapPoint(event: PointerEvent<SVGSVGElement>) {
    const rect = surface.current!.getBoundingClientRect();
    return contentToNormalized(screenToContent(viewport, event.clientX - rect.left, event.clientY - rect.top), content);
  }

  function onPointerDown(event: PointerEvent<SVGSVGElement>) {
    if (activeTool === 'pan' && onOpenLineup && event.button === 0) {
      // A press on a lineup reference opens its card on click instead of panning the map.
      const id = event.target instanceof Element ? event.target.closest('[data-lineup-id]')?.getAttribute('data-lineup-id') : null;
      if (id && lineups.has(id)) { event.stopPropagation(); return; }
    }
    if (activeTool === 'lineup' && (event.button === 0 || event.button === 2) && event.isPrimary && !gestureRef.current) {
      event.stopPropagation();
      event.preventDefault();
      event.currentTarget.focus({ preventScroll: true });
      if (lineupMode === 'library') {
        const ghost = event.target instanceof Element ? event.target.closest('[data-ghost-id]')?.getAttribute('data-ghost-id') : null;
        if (ghost && !onCanvas.has(ghost)) setPicked(list => list.includes(ghost) ? list.filter(id => id !== ghost) : [...list, ghost]);
        return;
      }
      const point = mapPoint(event);
      if (!inside(point)) return;
      setAim(current => event.button === 2 ? { ...current, effectAt: point } : { ...current, throwAt: point });
      return;
    }
    if (activeTool === 'pan' || event.button !== 0 || !event.isPrimary || gestureRef.current) return;
    event.stopPropagation();
    event.preventDefault();
    const point = mapPoint(event);
    event.currentTarget.focus({ preventScroll: true });
    const target = event.target instanceof Element ? event.target.closest('[data-annotation-id]') : null;
    const id = target?.getAttribute('data-annotation-id');
    const hit = id ? annotations.find(annotation => annotation.id === id) : undefined;
    if (activeTool === 'erase') {
      if (hit) erase(hit.id);
      return;
    }
    if (activeTool === 'select') {
      setSelectedId(hit?.id ?? null);
      // A lineup reference sits where its lineup is; it can be selected and erased, not moved.
      if (!hit || hit.kind === 'lineup') return;
      gestureRef.current = { mode: 'move', id: event.pointerId, start: point, original: hit, annotation: hit };
    } else {
      if (activeTool === 'lineup') return;
      if (activeTool === 'text' && hit?.kind === 'text') {
        startText(hit);
        return;
      }
      if (!inside(point)) return;
      const available = MAX_MAP_POINTS - pointCount;
      if (available < (activeTool === 'pen' || activeTool === 'text' ? 1 : 2)) {
        setNotice(labels.tooManyPoints);
        return;
      }
      const annotation = makeAnnotation(activeTool as ShapeTool | 'text', point, color);
      if (activeTool === 'text') {
        startText(annotation);
        return;
      }
      gestureRef.current = { mode: 'draw', id: event.pointerId, start: point, limit: Math.min(available, MAX_STROKE_POINTS), annotation };
    }
    event.currentTarget.setPointerCapture(event.pointerId);
    setPreview(gestureRef.current.annotation);
  }

  function updateGesture(gesture: Gesture, point: Point2) {
    if (gesture.mode === 'move') {
      gesture.annotation = moveAnnotation(gesture.original, gesture.start, point);
      return;
    }
    const { annotation } = gesture;
    const last = annotation.points[annotation.points.length - 1]!;
    const end = withinMap(point);
    const distance = Math.hypot((end.x - last.x) * content.width, (end.y - last.y) * content.height) * viewport.scale;
    if (annotation.kind === 'pen') {
      if (distance < 2 || annotation.points.length === gesture.limit) return;
      gesture.annotation = { ...annotation, points: [...annotation.points, end] };
    } else {
      gesture.annotation = { ...annotation, points: [gesture.start, end] };
    }
  }

  function onPointerMove(event: PointerEvent<SVGSVGElement>) {
    const gesture = gestureRef.current;
    if (!gesture || gesture.id !== event.pointerId) return;
    event.stopPropagation();
    if (disabled) return;
    updateGesture(gesture, mapPoint(event));
    setPreview(gesture.annotation);
  }

  function cancelGesture(event: PointerEvent<SVGSVGElement>) {
    if (gestureRef.current?.id !== event.pointerId) return;
    event.stopPropagation();
    gestureRef.current = null;
    setPreview(null);
  }

  function onPointerUp(event: PointerEvent<SVGSVGElement>) {
    const gesture = gestureRef.current;
    if (!gesture || gesture.id !== event.pointerId) return;
    updateGesture(gesture, mapPoint(event));
    cancelGesture(event);
    if (disabled) return;
    const { annotation } = gesture;
    if (gesture.mode === 'move') {
      if (annotation !== gesture.original) commit(annotations.map(item => item.id === annotation.id ? annotation : item));
      return;
    }
    if (annotation.kind !== 'pen') {
      const end = annotation.points[1]!;
      const dx = Math.abs(end.x - gesture.start.x) * content.width * viewport.scale;
      const dy = Math.abs(end.y - gesture.start.y) * content.height * viewport.scale;
      if (annotation.kind === 'arrow' ? Math.hypot(dx, dy) < 3 : Math.min(dx, dy) < 3) return;
    }
    commit([...annotations, annotation]);
  }

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (disabled || textDraft || event.nativeEvent.isComposing) return;
    const modified = event.ctrlKey || event.metaKey;
    const key = event.key.toLowerCase();
    if (modified && (key === 'z' || key === 'y') && !event.altKey) {
      event.preventDefault();
      event.stopPropagation();
      if (key === 'y' || event.shiftKey) redo();
      else undo();
    } else if (selected && tool === 'select' && (key === 'delete' || key === 'backspace') && !gestureRef.current) {
      event.preventDefault();
      event.stopPropagation();
      erase(selected.id);
    } else if (!modified && !event.altKey && /^[1-4]$/.test(key) && lineupMode === 'nearest' && !(event.target instanceof HTMLInputElement)) {
      event.preventDefault();
      chooseTool('lineup', LINEUP_KINDS[Number(key) - 1]);
    } else if (!modified && !event.altKey && key === 'g' && lineupMode === 'library' && !(event.target instanceof HTMLInputElement)) {
      event.preventDefault();
      chooseTool('lineup');
    } else if (key === 'escape' && tool === 'lineup' && (aim.throwAt || aim.effectAt || picked.length)) {
      event.stopPropagation();
      setAim({ throwAt: null, effectAt: null });
      setPicked([]);
    } else if (key === 'escape' && tool !== 'pan') {
      event.stopPropagation();
      const gesture = gestureRef.current;
      gestureRef.current = null;
      if (gesture && drawing.current?.hasPointerCapture(gesture.id)) drawing.current.releasePointerCapture(gesture.id);
      setPreview(null);
      setSelectedId(null);
      setTool('pan');
    }
  }

  const unit = Math.min(content.width, content.height) * 0.009;
  const textAnchor = textDraft ? normalizedToScreen(viewport, textDraft.annotation.points[0]!, content) : null;
  const stopped = (event: { stopPropagation(): void }) => event.stopPropagation();
  return (
    <div ref={surface} className="map-drawing" data-tool={activeTool} onKeyDown={onKeyDown}>
      <svg ref={drawing} className="map-drawing-surface" role="region" aria-label={labels.canvas} tabIndex={tool !== 'pan' && !disabled ? 0 : -1}
        width={content.width} height={content.height}
        style={{ transform: `translate(${viewport.tx}px, ${viewport.ty}px) scale(${viewport.scale})` }}
        onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onDoubleClick={stopped}
        onPointerCancel={cancelGesture} onLostPointerCapture={cancelGesture}
        onContextMenu={event => { if (activeTool === 'lineup') event.preventDefault(); }}
        onClick={event => {
          if (activeTool !== 'pan' || !onOpenLineup) return;
          const id = event.target instanceof Element ? event.target.closest('[data-lineup-id]')?.getAttribute('data-lineup-id') : null;
          if (id && lineups.has(id)) { event.stopPropagation(); onOpenLineup(id); }
        }}>
        <rect className="map-drawing-hit" width={content.width} height={content.height} fill="transparent" />
        {underlays.map(layer => <g key={layer.id} className="map-drawing-underlay" data-layer-id={layer.id}>
          {layer.annotations.map(annotation => <DrawingShape key={annotation.id} annotation={annotation} content={content} selected={false}
            lineup={annotation.kind === 'lineup' ? lineups.get(annotation.recipeId ?? '') ?? null : undefined} />)}
        </g>)}
        {annotations.map(annotation => <DrawingShape key={annotation.id} annotation={!disabled && preview?.id === annotation.id ? preview : annotation}
          content={content} selected={!disabled && tool === 'select' && selectedId === annotation.id}
          lineup={annotation.kind === 'lineup' ? lineups.get(annotation.recipeId ?? '') ?? null : undefined} />)}
        {activeTool === 'lineup' && lineupMode === 'library' && [...lineups.values()].map(info => {
          if (onCanvas.has(info.id) || !anchorOf(info)) return null;
          const at = normalizedToContent(anchorOf(info)!, content);
          const on = picked.includes(info.id);
          return <g key={info.id} data-ghost-id={info.id} className="map-drawing-ghost" style={{ color: `var(--kind-${info.kind})` }} opacity={on ? 1 : 0.45}>
            <circle cx={at.x} cy={at.y} r={unit * 1.6} fill="#121822" stroke={on ? '#fff' : 'currentColor'} strokeWidth={unit * 0.3} />
            <g transform={`translate(${at.x - unit * 1.2} ${at.y - unit * 1.2})`}><KindIcon kind={info.kind} size={unit * 2.4} /></g>
          </g>;
        })}
        {activeTool === 'lineup' && hoverLineup && <LineupRefShape info={lineups.get(hoverLineup) ?? null} content={content} unit={unit} display="path" ghost />}
        {activeTool === 'lineup' && lineupMode === 'nearest' && <AimMarks throwAt={aim.throwAt} effectAt={aim.effectAt} content={content} unit={unit} kind={lineupKind} />}
        {!disabled && preview && gestureRef.current?.mode === 'draw' && <DrawingShape annotation={preview} content={content} selected={false} />}
      </svg>
      <div className="map-drawing-controls" onPointerDown={stopped} onPointerUp={stopped} onDoubleClick={stopped} onWheelCapture={stopped}>
        {(notice || readOnlyNotice) && <div className="map-drawing-notice" role="status">{notice || readOnlyNotice}</div>}
        <div className="map-drawing-tools" role="group" aria-label={labels.toolbar}>
          <div className="map-drawing-toolset">
            {tools.map(({ key, Icon }) => <button key={key} type="button" title={labels[key]} aria-label={labels[key]} aria-pressed={tool === key}
              disabled={disabled || !!textDraft} onClick={() => chooseTool(key)}><Icon size={17} aria-hidden="true" /></button>)}
          </div>
          {lineups.size > 0 && <div className="map-drawing-toolset" role="group" aria-label={labels.lineupTools}>
            {lineupMode === 'nearest'
              ? LINEUP_KINDS.map((kind, index) => <button key={kind} type="button" title={`${labels.lineupKind(zh.kinds[kind].name)} · ${index + 1}`}
                aria-label={labels.lineupKind(zh.kinds[kind].name)} aria-pressed={tool === 'lineup' && lineupKind === kind} disabled={disabled || !!textDraft}
                style={{ color: `var(--kind-${kind})` }} onClick={() => chooseTool('lineup', kind)}><KindIcon kind={kind} size={17} /></button>)
              : <button type="button" title={`${labels.lineupLibrary} · G`} aria-label={labels.lineupLibrary} aria-pressed={tool === 'lineup'}
                disabled={disabled || !!textDraft} onClick={() => chooseTool('lineup')}><Library size={17} aria-hidden="true" /></button>}
            {onLineupMode && <button type="button" title={labels.lineupMode[lineupMode]} aria-label={labels.switchLineupMode} disabled={disabled || !!textDraft}
              onClick={() => { onLineupMode(lineupMode === 'nearest' ? 'library' : 'nearest'); if (tool === 'lineup') chooseTool('lineup'); }}><Repeat2 size={15} aria-hidden="true" /></button>}
          </div>}
          <div className="map-drawing-toolset" role="group" aria-label={labels.color}>
            {[...(defaultColor && !colors.some(c => c.value === defaultColor) ? [{ value: defaultColor, name: labels.layerColor }] : []), ...colors].map(option => <button key={option.value} type="button" className="map-drawing-color" title={option.name} aria-label={option.name}
              aria-pressed={color === option.value} disabled={disabled || !!textDraft} onClick={() => setColor(option.value)}>
              <span style={{ backgroundColor: option.value }} />
            </button>)}
          </div>
          <div className="map-drawing-toolset">
            <button type="button" title={labels.undo} aria-label={labels.undo} onClick={undo} disabled={disabled || !!textDraft || !history.past.length}><Undo2 size={17} aria-hidden="true" /></button>
            <button type="button" title={labels.redo} aria-label={labels.redo} onClick={redo} disabled={disabled || !!textDraft || !history.future.length}><Redo2 size={17} aria-hidden="true" /></button>
            {selected?.kind === 'lineup' && tool === 'select' && <button type="button" title={selected.display === 'landing' ? labels.showPath : labels.showLanding}
              aria-label={selected.display === 'landing' ? labels.showPath : labels.showLanding} disabled={disabled}
              onClick={() => commit(annotations.map(a => a.id === selected.id ? (selected.display === 'landing' ? (({ display: _, ...rest }) => rest)(a) : { ...a, display: 'landing' as const }) : a))}>
              <Route size={17} aria-hidden="true" /></button>}
            {selected?.kind === 'text' && tool === 'select' && <button type="button" className="map-drawing-edit" disabled={disabled || !!textDraft}
              onClick={() => startText(selected)}>{labels.editText}</button>}
          </div>
        </div>
      </div>
      {!disabled && activeTool === 'lineup' && (
        <div className="map-lineup-dock" onPointerDown={stopped} onPointerUp={stopped} onDoubleClick={stopped} onWheelCapture={stopped} onContextMenu={stopped}>
          {lineupMode === 'nearest'
            ? <NearestPanel index={lineups} kind={lineupKind} throwAt={aim.throwAt} effectAt={aim.effectAt} onCanvas={onCanvas}
              reuse={reuseNames?.({ kind: lineupKind, ...aim }) ?? { stand: null, land: null }} onHover={setHoverLineup}
              onPick={id => insertLineups([id])} onClear={() => setAim({ throwAt: null, effectAt: null })}
              onCreate={() => { onCreateLineup?.({ kind: lineupKind, ...aim }); setAim({ throwAt: null, effectAt: null }); setHoverLineup(null); }} />
            : <LibraryPanel index={lineups} groups={lineupGroups} recent={recentLineups} selected={picked} onCanvas={onCanvas}
              onSelected={setPicked} onHover={setHoverLineup} onInsert={insertLineups} onClose={() => chooseTool('pan')} />}
        </div>
      )}
      {textDraft && textAnchor && (
        <form className="map-drawing-text-editor" aria-label={editingText ? labels.editText : labels.addText}
          style={{ left: clamp(textAnchor.x, 8, Math.max(8, area.width - 268)), top: clamp(textAnchor.y, 8, Math.max(8, area.height - 180)) }}
          onPointerDown={stopped} onPointerUp={stopped} onDoubleClick={stopped} onWheelCapture={stopped}
          onSubmit={event => { event.preventDefault(); finishText(true); }}
          onKeyDown={event => {
            if (event.nativeEvent.isComposing) return;
            if (event.key === 'Escape') {
              event.stopPropagation();
              finishText(false);
            } else if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
              event.preventDefault();
              finishText(true);
            }
          }}>
          <textarea autoFocus rows={3} aria-label={labels.addText} aria-invalid={textTooLong || undefined}
            placeholder={labels.addText} value={textDraft.value} onChange={event => setTextDraft({ ...textDraft, value: event.target.value })} />
          {textTooLong && <p role="alert">{labels.textTooLong}</p>}
          <div>
            <button type="button" onClick={() => finishText(false)}>{labels.cancel}</button>
            <button type="submit" disabled={disabled || !textDraft.value.trim() || textTooLong}>{labels.applyText}</button>
          </div>
        </form>
      )}
    </div>
  );
}

function AimMarks({ throwAt, effectAt, content, unit, kind }: { throwAt: Point2 | null; effectAt: Point2 | null; content: { width: number; height: number }; unit: number; kind: Kind }) {
  const a = throwAt && normalizedToContent(throwAt, content);
  const b = effectAt && normalizedToContent(effectAt, content);
  return (
    <g className="map-drawing-aim" style={{ color: `var(--kind-${kind})` }} pointerEvents="none">
      {a && b && <line x1={a.x} y1={a.y} x2={b.x} y2={b.y} stroke="#fff" strokeWidth={unit * 0.25} strokeDasharray={`${unit * 0.6} ${unit * 0.5}`} />}
      {a && <circle cx={a.x} cy={a.y} r={unit * 0.9} fill="none" stroke="#fff" strokeWidth={unit * 0.35} />}
      {b && <>
        <circle cx={b.x} cy={b.y} r={unit * 1.6} fill="#121822" stroke="#fff" strokeWidth={unit * 0.3} />
        <g transform={`translate(${b.x - unit * 1.2} ${b.y - unit * 1.2})`}><KindIcon kind={kind} size={unit * 2.4} /></g>
      </>}
    </g>
  );
}
