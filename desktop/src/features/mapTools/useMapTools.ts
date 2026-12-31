import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Coordinate } from '../../../src-tauri/bindings/Coordinate';
import type { Kernel } from '../../kernel/client';
import { isKernelErrorCode } from '../../kernel/errors';
import type { MapAnnotation, MapLayer, MapNote, MapToolsData, VersionedMapTools, Wallbang } from '../../kernel/mapTools';
import { findLayer, mapLayer } from '../mapNotes/layers';
import { runWrite } from '../../kernel/writeLock';
import { zh } from '../../text/zh';
import { toast } from '../../ui';
import { askLeave } from '../authoring/store';
import { prepareImage } from '../editor/useEditor';
import type { ImageSourceIn } from '../editor/useEditor';
import { isHttpUrl } from '../lineup/video';
import { splitLead } from './noteText';

export type MapSection = 'lineups' | 'wallbangs' | 'notes';
export type ToolSection = Exclude<MapSection, 'lineups'>;
export type MapPick = 'attack' | 'target' | 'coordinate';
type WallbangDraft = Omit<Wallbang, 'attack' | 'target'> & { attack: Coordinate | null; target: Coordinate | null };
export type RecordDraft = { kind: 'wallbangs'; value: WallbangDraft } | { kind: 'notes'; value: MapNote };
type MapState = {
  snapshot: VersionedMapTools | null;
  loadFailed: boolean;
  draft: RecordDraft | null;
  annotations: MapAnnotation[] | null;
  /** Unsaved layer tree; saved together with the base annotations by "save canvas". */
  layers: MapLayer[] | null;
  selection: string | null;
  pick: MapPick | null;
  busy: boolean;
  boardPending: boolean;
};
type Change = { kind: 'wallbangs'; id: string; value: Wallbang | null } | { kind: 'notes'; id: string; value: MapNote | null };

const t = zh.mapTools;
const EMPTY: MapToolsData = { wallbangs: [], notes: [], annotations: [] };
const INITIAL: MapState = { snapshot: null, loadFailed: false, draft: null, annotations: null, layers: null, selection: null, pick: null, busy: false, boardPending: false };
const same = (a: unknown, b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b);
const recordDirty = (s: MapState) => !!s.draft && !same(s.draft.value, s.snapshot?.data[s.draft.kind].find(r => r.id === s.draft?.value.id));
const boardDirty = (s: MapState) => (s.annotations !== null && !same(s.annotations, s.snapshot?.data.annotations ?? []))
  || (s.layers !== null && !same(s.layers, s.snapshot?.data.layers ?? []));
const layersOf = (s: MapState) => s.layers ?? s.snapshot?.data.layers ?? [];
const finishFields = () => {
  // The shared video input commits a typed URL and times on blur.
  if (document.activeElement instanceof HTMLElement && document.activeElement.closest('.map-tools-panel')) document.activeElement.blur();
};

function upsert<T extends { id: string }>(rows: T[], id: string, value: T | null) {
  if (!value) return rows.filter(row => row.id !== id);
  return rows.some(row => row.id === id) ? rows.map(row => row.id === id ? value : row) : [...rows, value];
}

function recordChange(d: RecordDraft): Change | null {
  const { title, text } = splitLead(d.value.title, d.value.text);
  if (!title && !text.trim()) { toast(t.textRequired, 'error'); return null; }
  if (d.kind === 'wallbangs') {
    const { attack, target } = d.value;
    if (!attack || !target) { toast(t.positionsRequired, 'error'); return null; }
    if (attack.x === target.x && attack.y === target.y) { toast(t.positionsDistinct, 'error'); return null; }
    return { kind: d.kind, id: d.value.id, value: { ...d.value, title, text, attack, target } };
  }
  const { video } = d.value;
  if (video && ((video.kind === 'url' && !isHttpUrl(video.url?.trim() ?? '')) ||
    (video.kind === 'local' && !video.file?.trim()) ||
    (video.start !== null && video.end !== null && video.start >= video.end))) {
    toast(t.videoInvalid, 'error');
    return null;
  }
  return { kind: d.kind, id: d.value.id, value: { ...d.value, title, text, video: video?.kind === 'url' ? { ...video, url: video.url?.trim() ?? null } : video } };
}

export function useMapTools(kernel: Kernel | null, libKey: string, mapId: string | null, active: boolean) {
  const scope = mapId ? JSON.stringify([libKey, mapId]) : '';
  const [state, setState] = useState<MapState>(INITIAL);
  const current = useRef(INITIAL);
  const generation = useRef(0);
  const mutate = useCallback((patch: Partial<MapState>) => {
    current.current = { ...current.current, ...patch };
    setState(current.current);
  }, []);

  useLayoutEffect(() => {
    current.current = INITIAL;
    setState(INITIAL);
    return () => { generation.current += 1; };
  }, [scope]);

  const load = useCallback(async () => {
    if (!kernel || !mapId) return;
    const token = ++generation.current;
    mutate({ snapshot: null, loadFailed: false });
    try {
      const snapshot = await kernel.mapTools(mapId);
      if (token === generation.current) mutate({ snapshot });
    } catch {
      if (token === generation.current) mutate({ loadFailed: true });
    }
  }, [kernel, mapId, mutate]);

  useEffect(() => {
    if (active) void load();
  }, [active, load, scope]);

  useEffect(() => {
    const preventUnload = (event: BeforeUnloadEvent) => {
      finishFields();
      const s = current.current;
      if (!recordDirty(s) && !boardDirty(s) && !s.boardPending && !s.busy) return;
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', preventUnload);
    return () => window.removeEventListener('beforeunload', preventUnload);
  }, []);

  const commit = useCallback(async (deletion?: Change, includeBoard = true) => {
    if (!deletion) finishFields();
    const s = current.current;
    if (!kernel || !mapId || !s.snapshot || s.busy) return false;
    if (includeBoard && s.boardPending) { toast(t.finishDrawingText, 'info'); return false; }
    const original = s.snapshot;
    const changedRecord = !deletion && recordDirty(s);
    const change = deletion ?? (changedRecord && s.draft ? recordChange(s.draft) : null);
    if (changedRecord && !change) return false;
    const board = includeBoard && boardDirty(s);
    const annotations = board ? s.annotations : null;
    const layers = board ? s.layers : null;
    if (!change && !annotations && !layers) { mutate({ draft: null, pick: null }); return true; }
    const nextData = (base: MapToolsData): MapToolsData => ({
      wallbangs: change?.kind === 'wallbangs' ? upsert(base.wallbangs, change.id, change.value) : base.wallbangs,
      notes: change?.kind === 'notes' ? upsert(base.notes, change.id, change.value) : base.notes,
      annotations: annotations ?? base.annotations,
      ...((layers ?? base.layers ?? []).length ? { layers: layers ?? base.layers ?? [] } : {}),
    });
    const token = generation.current;
    mutate({ busy: true });
    try {
      const save = (base: VersionedMapTools) => kernel.saveMapTools({ mapId, expectedRevision: base.revision, data: nextData(base.data) });
      const snapshot = await runWrite(async () => {
        try { return await save(original); }
        catch (error) {
          if (!isKernelErrorCode(error, 'CONFLICT')) throw error;
          const latest = await kernel.mapTools(mapId);
          if (change && !same(original.data[change.kind].find(r => r.id === change.id), latest.data[change.kind].find(r => r.id === change.id))) throw error;
          if (annotations && !same(original.data.annotations, latest.data.annotations)) throw error;
          if (layers && !same(original.data.layers ?? [], latest.data.layers ?? [])) throw error;
          return save(latest);
        }
      });
      if (token !== generation.current) return false;
      mutate({
        snapshot, draft: null, pick: null, busy: false,
        annotations: includeBoard ? null : s.annotations,
        layers: includeBoard ? null : s.layers,
        selection: change ? (change.value ? change.id : null) : s.selection,
      });
      toast(deletion ? t.deleted : t.saved);
      return true;
    } catch (error) {
      if (token !== generation.current) return false;
      mutate({ busy: false });
      toast(isKernelErrorCode(error, 'CONFLICT') ? t.conflict : t.saveFailed, 'error');
      return false;
    }
  }, [kernel, mapId, mutate]);

  const leave = useCallback(async (recordOnly = false): Promise<boolean> => {
    finishFields();
    const s = current.current;
    if (s.busy) { toast(t.busy, 'info'); return false; }
    if (!recordOnly && s.boardPending) { toast(t.finishDrawingText, 'info'); return false; }
    const items = [];
    if (recordDirty(s) && s.draft) items.push(t.sections[s.draft.kind]);
    if (!recordOnly && boardDirty(s)) items.push(t.drawing);
    if (items.length) {
      const answer = await askLeave(items);
      if (answer === 'continue') return false;
      if (answer === 'save') return commit(undefined, !recordOnly);
    }
    mutate({ draft: null, pick: null, ...(!recordOnly ? { annotations: null, layers: null } : {}) });
    return true;
  }, [commit, mutate]);

  const select = async (id: string) => {
    if (current.current.selection === id) return;
    if (await leave(true)) mutate({ selection: id });
  };

  const start = async (kind: ToolSection, id?: string) => {
    if (!await leave(true) || !current.current.snapshot) return;
    const data = current.current.snapshot.data;
    if (kind === 'wallbangs') {
      const value = id ? data.wallbangs.find(row => row.id === id) : { id: crypto.randomUUID(), title: '', text: '', attack: null, target: null };
      if (value) mutate({ draft: { kind, value }, selection: id ?? null, pick: id ? null : 'attack' });
    } else {
      const value = id ? data.notes.find(row => row.id === id) : {
        id: crypto.randomUUID(), title: '', text: '', tagIds: [], coordinate: null, attachments: [], video: null,
      };
      if (value) mutate({ draft: { kind, value }, selection: id ?? null });
    }
  };

  const updateDraft = (change: Partial<WallbangDraft> & Partial<MapNote>, id?: string) => {
    const d = current.current.draft;
    if (!d || current.current.busy || (id && d.value.id !== id)) return;
    if (d.kind === 'wallbangs') mutate({ draft: { kind: d.kind, value: { ...d.value, ...change } } });
    else mutate({ draft: { kind: d.kind, value: { ...d.value, ...change } } });
  };
  const pickAt = (coordinate: Coordinate) => {
    const s = current.current;
    if (!s.pick || !s.draft || s.busy) return;
    if (coordinate.x < 0 || coordinate.x > 1 || coordinate.y < 0 || coordinate.y > 1) { toast(t.pickInside, 'info'); return; }
    updateDraft({ [s.pick]: coordinate });
    mutate({ pick: s.pick === 'attack' && s.draft.kind === 'wallbangs' && !s.draft.value.target ? 'target' : null });
  };

  const addImages = async (id: string, sources: ImageSourceIn[]) => {
    const s = current.current;
    if (!kernel || s.busy || s.draft?.kind !== 'notes' || s.draft.value.id !== id) return;
    const token = generation.current;
    const attachments = s.draft.value.attachments;
    mutate({ busy: true });
    try {
      const prepared = await Promise.all(sources.slice(0, 20).map(prepareImage));
      for (const item of prepared) if (item.ok && item.preview) URL.revokeObjectURL(item.preview);
      const inputs = prepared.flatMap((item, index) => item.ok ? [{ clientId: String(index), source: item.input }] : []);
      const results = inputs.length ? await kernel.importImages(inputs) : [];
      const imported = results.flatMap(item => item.media ? [{ media: item.media, purpose: 'image', label: null }] : []);
      if (token !== generation.current) return;
      mutate({ busy: false });
      updateDraft({ attachments: [...attachments, ...imported] });
      if (imported.length !== sources.length) toast(t.imageImportFailed, 'error');
    } catch {
      if (token !== generation.current) return;
      mutate({ busy: false });
      toast(t.imageImportFailed, 'error');
    }
  };

  const setBoardPending = useCallback((boardPending: boolean) => mutate({ boardPending }), [mutate]);
  /** Replaces the annotations of one layer, or of the base canvas when `layerId` is null. */
  const setAnnotations = useCallback((annotations: MapAnnotation[], layerId: string | null = null) => {
    const s = current.current;
    if (!s.snapshot || s.busy) return;
    if (layerId === null) { mutate({ annotations }); return; }
    if (!findLayer(layersOf(s), layerId)) return;
    mutate({ layers: mapLayer(layersOf(s), layerId, layer => ({ ...layer, annotations })) });
  }, [mutate]);
  /** Edits the unsaved layer tree (metadata, order, nesting); saved with the canvas. */
  const editLayers = useCallback((edit: (layers: MapLayer[]) => MapLayer[]) => {
    const s = current.current;
    if (!s.snapshot || s.busy) return;
    mutate({ layers: edit(layersOf(s)) });
  }, [mutate]);

  const scopeRef = useRef(scope);
  scopeRef.current = scope;
  /** Adds annotations to the unsaved board, unless the map changed since `forScope` was read. */
  const appendAnnotations = useCallback((forScope: string, added: MapAnnotation[], layerId: string | null = null) => {
    const s = current.current;
    if (forScope !== scopeRef.current || !s.snapshot || s.busy || !added.length) return false;
    if (layerId === null) { mutate({ annotations: [...(s.annotations ?? s.snapshot.data.annotations), ...added] }); return true; }
    if (!findLayer(layersOf(s), layerId)) return false;
    mutate({ layers: mapLayer(layersOf(s), layerId, layer => ({ ...layer, annotations: [...layer.annotations, ...added] })) });
    return true;
  }, [mutate]);

  return {
    ...state, scope, appendAnnotations, data: state.snapshot?.data ?? EMPTY, annotationDraft: state.annotations ?? state.snapshot?.data.annotations ?? EMPTY.annotations, layerDraft: layersOf(state), editLayers,
    recordDirty: recordDirty(state), boardDirty: boardDirty(state), load, leave, select, start, updateDraft, pickAt, addImages,
    setPick: (pick: MapPick | null) => mutate({ pick }), clearSelection: () => mutate({ selection: null }),
    setBoardPending, setAnnotations, save: () => commit(),
    remove: (kind: ToolSection, id: string) => commit({ kind, id, value: null }, false),
  };
}

export type MapToolsSession = ReturnType<typeof useMapTools>;
