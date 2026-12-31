// P1-T1 workspace screen: top bar (+ tray, search), map, list panel / bottom sheet (P1-T11).
import { MobileDetail } from './MobileDetail';
import { useMobileBack } from '../platform/mobileBack';
import { lazy, Suspense, type ReactNode, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import '../styles';
import type { GameMap } from '../../src-tauri/bindings/GameMap';
import type { SavedView } from '../../src-tauri/bindings/SavedView';
import type { VersionedPreferences } from '../../src-tauri/bindings/VersionedPreferences';
import { startupMaps } from '../kernel/startup';
import { getKernel, type Kernel } from '../kernel';
import { toKernelError, type KernelError } from '../kernel/errors';
import { isWriteLocked, runWrite } from '../kernel/writeLock';
import { createDevicePrefs, imageCache, libraryKey, updateLibraryPreferences, useWorkspace, workspaceStore } from '../query';
import type { LineupVM } from '../model/types';
import type { Status } from '../../src-tauri/bindings/Status';
import { ImageViewer } from '../features/lineup/ImageViewer';
import { withStart } from '../features/lineup/video';
import { appStore, useApp, type Mode } from '../features/app';
import { currentTheme, setTheme } from '../features/app/theme';
import { applyFilter, countOptions, filterToPrefill, fromSavedFilter, hasConditions, MAIN_KINDS, toSavedFilter, type Filter } from '../features/filter/logic';
import { DEFAULT_LIST_SORT, LIST_SORTS, type ListSort } from '../features/list/logic';
import { ListPanel, type ListTab } from '../features/list/ListPanel';
import { MapView, type MapViewApi } from '../features/map/MapView';
import { CardHost, type CardHostHandle } from '../features/cards/CardHost';
import * as Cards from '../features/cards/stack';
import { configureGroups, setRowHover, syncGroups, useGroupPresentation, useGroups } from '../features/groups/store';
import { GroupEditCard } from '../features/groups/GroupEditCard';
import { Marquee } from '../features/groups/Marquee';
import * as Ge from '../features/groups/editStore';
import { CONFIRMING } from '../features/editor/leave';
import { cardEffects, cursorOf, ghostMarkers, NO_CARD, pointRows, refExists, roleFromMarker } from '../features/cards/view';
import { groupPlaylist, presentImages, prunePresenting, startImage } from '../features/present/logic';
import { groupsStore } from '../features/groups/store';
import { dockDecision, dockWidth } from '../features/cards/placement';
import type { FocusTarget } from '../features/map/focus';
import { TopBar } from '../features/topbar/TopBar';
import { openLibraryPage, peekPendingFocus, takePendingFocus } from '../features/library/state';
import { PickLayer } from '../features/editor/PickLayer';
import * as Ed from '../features/editor/useEditor';
import { nearbyMiss } from '../features/editor/pick';
import type { LeaveAction } from '../features/editor/leave';
import type { MarkerRef } from '../features/map/MapView';
import { isEditableTarget } from '../features/app/hotkeys';
import * as Au from '../features/authoring/store';
import { AuthoringDialogs } from '../features/authoring/AuthoringDialogs';
import { PointEditCard } from '../features/authoring/PointEditCard';
import { PlaceBar } from '../features/authoring/PlaceBar';
import { FilterTray } from '../features/topbar/FilterTray';
import { FilterPanel, type ActiveView } from '../features/topbar/FilterPanel';
import { SearchBox, type SearchOpen } from '../features/topbar/SearchBox';
import {
  applyStatusOverrides, conditionChips, defaultSheetSnap, emptyKind, filterForNewMap, groupRows, layoutFor, listRows, nextStatus,
  overrideClear, overrideSet, pickInitialMap, prefillLabels, prefillSubtitle, sameFilter, searchAsIcon, sheetColumns, writeStatus,
  clearConditions, sheetCover, type StatusOverrides,
} from '../features/workspace/logic';
import { Button, IconButton, Sheet, Skeleton, ToastProvider, toast, type SheetSnap } from '../ui';
import { zh } from '../text/zh';
import './Workspace.css';

// P7-T3: the big view and the editor are not needed for the first screen; they load in their own chunks, prefetched
// once the workspace is idle (preloadDeferred) so opening them later does not wait on the network/disk.
const loadBigView = () => import('../features/present/BigView');
const loadEditorCard = () => import('../features/editor/EditorCard');
const BigView = lazy(() => loadBigView().then(m => ({ default: m.BigView })));
const EditorCard = lazy(() => loadEditorCard().then(m => ({ default: m.EditorCard })));
let preloaded = false;
function preloadDeferred(mobile: boolean) {
  if (preloaded) return; preloaded = true;
  const go = () => { void loadBigView().catch(() => { preloaded = false; }); if (!mobile) void loadEditorCard().catch(() => { preloaded = false; }); };
  if (typeof requestIdleCallback === 'function') requestIdleCallback(go, { timeout: 2000 }); else setTimeout(go, 500);
}

const w = zh.workspace;
const devicePrefs = createDevicePrefs();
const NO_OVERRIDES: StatusOverrides = new Map();

type Boot = { s: 'booting' } | { s: 'error'; error: KernelError } | { s: 'ready'; kernel: Kernel; libKey: string };

function useWindowSize() {
  const [size, setSize] = useState(() => ({ width: window.innerWidth, height: window.innerHeight }));
  useEffect(() => {
    const on = () => setSize({ width: window.innerWidth, height: window.innerHeight });
    window.addEventListener('resize', on);
    return () => window.removeEventListener('resize', on);
  }, []);
  return size;
}

function ErrorState({ error, onRetry }: { error: KernelError; onRetry: () => void }) {
  return (
    <div className="ws-error" role="alert">
      <p className="ws-error-title">{w.loadFailed}</p>
      <p className="ws-error-kind">{w.errorKind[error.kind]}</p>
      <Button variant="primary" onClick={onRetry}>{w.retry}</Button>
      <details className="ws-error-details"><summary>{w.details}</summary><code>{error.code}: {error.message}</code></details>
    </div>
  );
}

export function Workspace({ mobile = false, emptyLibrary }: { mobile?: boolean; emptyLibrary?: ReactNode } = {}) {
  const [boot, setBoot] = useState<Boot>({ s: 'booting' });
  const [bootNonce, setBootNonce] = useState(0);
  const [libPrefs, setLibPrefs] = useState<VersionedPreferences | null>(null);
  const ws = workspaceStore();
  const status = useWorkspace(s => s.status);
  const baseModel = useWorkspace(s => s.model);
  const maps = useWorkspace(s => s.maps);
  const mapId = useWorkspace(s => s.mapId);
  const wsError = useWorkspace(s => s.error);
  const showSkeleton = useWorkspace(s => s.showSkeleton);

  const filter = useApp(s => s.filter);
  const selection = useApp(s => s.selection);
  const hover = useApp(s => s.hover);
  const mode = useApp(s => s.mode);
  const cards = useApp(s => s.cards);
  const presenting = useApp(s => s.reading.presenting);
  const setFilter = useCallback((f: Filter) => appStore.getState().setFilter(f), []);
  const editing = Ed.useEditor(s => s.draft !== null);
  const pick = Ed.useEditor(s => s.pick);
  const draftEnds = Ed.useEditor(s => s.draft);
  const refreshFailed = Ed.useEditor(s => s.refreshFailed);
  const pointEditing = Au.useAuthoring(s => s.pointEdit !== null);
  const groupEditing = Ge.useGroupEdit(s => s.open !== null);
  const writeState = useApp(s => s.write);
  const [pickHover, setPickHover] = useState<MarkerRef | null>(null);
  const [viewTick, setViewTick] = useState(0);

  const { width, height } = useWindowSize();
  const layout = mobile ? (width >= 1024 && width > height ? 'wide' : 'narrow') : layoutFor(width);
  const topCard = Cards.current(cards);
  const halfRatio = mobile && topCard?.type === 'point' ? Math.min(0.60, Math.max(0.40, 418 / Math.max(1, height)))
    : mobile && width < 650 ? 0.28 : undefined;
  const narrow = layout === 'narrow';

  const [overrides, setOverrides] = useState<StatusOverrides>(NO_OVERRIDES);
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());
  const [allTraces, setAllTraces] = useState(false);
  const [dark, setDark] = useState(() => currentTheme() === 'dark');
  const [sort, setSort] = useState<ListSort>(() => { const v = devicePrefs.listSort(); return (LIST_SORTS as readonly string[]).includes(v ?? '') ? v as ListSort : DEFAULT_LIST_SORT; });
  const [collapsed, setCollapsed] = useState(() => devicePrefs.listCollapsed() ?? false);
  const [tab, setTab] = useState<ListTab>('lineups');
  const [snap, setSnap] = useState<SheetSnap>(() => mobile && window.innerHeight >= 600 ? 'half' : defaultSheetSnap(window.innerHeight));
  const mapApi = useRef<MapViewApi | null>(null);
  const listPosition = useMemo(() => ({ current: 0 }), [mapId, sort]);
  const cardHost = useRef<CardHostHandle | null>(null);
  const manualMove = useRef(false);
  const [hintViews, setHintViews] = useState(() => devicePrefs.cardHintViews());
  const [centerRequest, setCenterRequest] = useState<{ x: number; y: number; nonce: number } | null>(null);
  const [activeView, setActiveView] = useState<{ id: string; base: Filter } | null>(null);
  // P5-T3 rule 7: the part of the map area the bottom sheet covers at its current snap.
  const mapAreaRef = useRef<HTMLDivElement>(null);
  const getMapArea = useCallback(() => mapAreaRef.current, []);
  const [sheetInset, setSheetInset] = useState(0);
  useLayoutEffect(() => {
    const el = mapAreaRef.current;
    if (!narrow || !el) { setSheetInset(0); return; }
    const r = el.getBoundingClientRect();
    const covered = sheetCover(r.top, r.bottom, height, snap, halfRatio);
    // Fitting to a fully obscured map otherwise leaves a 1px viewport.
    // Counter-scaling the marker layers at that scale can exhaust the renderer.
    if (mobile) {
      const limit = Math.max(0, r.height - 160);
      setSheetInset(old => Math.min(limit, snap === 'full' ? old : covered));
    } else setSheetInset(covered);
  }, [narrow, snap, width, height, halfRatio, mobile]);
  const visibleInsets = useMemo(() => ({ top: 0, right: 0, left: 0, bottom: sheetInset }), [sheetInset]);

  // Boot: kernel -> library key + prefs -> maps -> initial map (library prefs, else first with background, else first).
  useEffect(() => {
    let alive = true;
    setBoot({ s: 'booting' });
    (async () => {
      const kernel = await getKernel();
      const [info, prefs, state] = await Promise.all([
        kernel.libraryInfo().catch(() => null),
        kernel.libraryPreferences().catch(() => null),
        startupMaps(kernel),
      ]);
      if (!alive) return;
      const libKey = libraryKey(info?.path ?? 'default');
      setLibPrefs(prefs);
      appStore.getState().setMode(mobile ? 'present' : devicePrefs.mode() ?? 'author');
      // P6-T2: a points-table row asked to come back focused on a point of its map.
      const focus = peekPendingFocus();
      const first = focus && state.maps.some(m => m.id === focus.mapId) ? focus.mapId : pickInitialMap(state.maps, prefs?.preferences.activeMapId);
      setBoot({ s: 'ready', kernel, libKey });
      if (first !== ws.getState().mapId || ws.getState().status !== 'ready') {
        const bg = state.maps.find(m => m.id === first)?.background;
        if (bg) void imageCache().full(bg).promise.catch(() => {});
        await ws.getState().load(first, first === null ? state : undefined);
      }
    })().catch(e => { if (alive) setBoot({ s: 'error', error: toKernelError(e) }); });
    return () => { alive = false; };
  }, [bootNonce, mobile, ws]);

  const model = useMemo(() => (baseModel ? applyStatusOverrides(baseModel, overrides) : null), [baseModel, overrides]);
  useEffect(() => { if (baseModel) preloadDeferred(mobile); }, [baseModel, mobile]);
  // A pending read changes the requested id before its point model arrives.
  // Keep the previous surface coherent, without making stale points interactive.
  const displayedMap = useWorkspace(s => s.view?.map);
  const switchingMap = status === 'loading' && !!displayedMap && displayedMap.id !== mapId;
  const map: GameMap | null = switchingMap ? displayedMap : maps.find(m => m.id === mapId) ?? null;
  const passing = useMemo(() => (model ? applyFilter(model, filter) : []), [model, filter]);
  const counts = useMemo(() => (model ? countOptions(model, filter) : null), [model, filter]);
  const rows = useMemo(() => (model ? listRows(passing, sort, model) : []), [passing, sort, model]);
  const groups = useMemo(() => (model ? groupRows(model, passing, filter) : []), [model, passing, filter]);
  const kinds = useMemo(() => model ? [...MAIN_KINDS, ...(['decoy', 'other'] as const).filter(k => model.lineups.some(l => l.kind === k))] : MAIN_KINDS, [model]);
  const chips = useMemo(() => (model ? conditionChips(filter, model) : []), [model, filter]);
  const prefill = useMemo(() => (model ? prefillSubtitle(prefillLabels(filterToPrefill(filter, model), model)) : null), [model, filter]);
  const views = useMemo(() => (libPrefs?.preferences.savedViews ?? []).filter(v => !v.filter.mapId || v.filter.mapId === mapId), [libPrefs, mapId]);
  const viewState: ActiveView | null = activeView && views.some(v => v.id === activeView.id) ? { id: activeView.id, modified: !sameFilter(activeView.base, filter) } : null;

  // ---- actions ----------------------------------------------------------------
  const kernel = boot.s === 'ready' ? boot.kernel : null;
  const libKey = boot.s === 'ready' ? boot.libKey : '';
  // P3: the editor controller needs the kernel, the workspace store and what happens after a save.
  const passingRef = useRef<ReadonlySet<string>>(new Set());
  useEffect(() => {
    if (!kernel) return;
    Ed.configureEditor({
      kernel, ws, toast,
      text: { saved: zh.editor.saved, savedN: zh.editor.savedN, imageTooLarge: zh.editor.imageTooLarge, queueFull: zh.editor.queueFull, notImage: zh.editor.notImage, uploadFailed: zh.editor.uploadFailed },
      onSaved: ids => {
        const id = ids[0];
        if (!id) return;
        appStore.getState().select({ lineupId: id, pointId: null, groupId: null });
        appStore.getState().updateCards(c => Cards.open(c, { type: 'lineup', lineupId: id }));
        // A-3-16: the filter stays; say so when the saved lineup does not pass it.
        const m = ws.getState().model;
        if (m && !applyFilter(m, appStore.getState().filter).some(l => l.id === id)) setTimeout(() => toast(zh.editor.notInFilter, 'info'), 0);
      },
    });
  }, [kernel, ws]);
  useEffect(() => {
    if (!kernel) return;
    Ge.configureGroupEdit({
      kernel, ws, toast,
      onSaved: id => {
        appStore.getState().select({ pointId: null, lineupId: null, groupId: id });
        appStore.getState().updateCards(c => Cards.open(c, { type: 'group', groupId: id }));
      },
      onDeleted: () => { appStore.getState().select({ pointId: null, lineupId: null, groupId: null }); },
    });
  }, [kernel, ws]);
  useEffect(() => {
    if (!kernel) return;
    Au.configureAuthoring({
      kernel, ws, toast,
      openLineup: id => {
        appStore.getState().select({ lineupId: id, pointId: null, groupId: null });
        appStore.getState().updateCards(c => Cards.open(c, { type: 'lineup', lineupId: id }));
      },
    });
    // P3-T13: the host's close request goes through the same leave check (browser preview: beforeunload in the editor card).
    return kernel.onCloseRequested(async () => {
      if (Au.authoringStore.getState().inline) await Au.commitInline();
      return Ed.leave('closeWindow');
    });
  }, [kernel, ws]);
  // P3-T15: Ctrl held -> inline-editable texts get a dashed outline (not while a draft exists, rule 7).
  const [ctrlHeld, setCtrlHeld] = useState(false);
  useEffect(() => {
    const on = (e: KeyboardEvent) => setCtrlHeld((e.ctrlKey || e.metaKey) && Au.inlineAllowed());
    const off = () => setCtrlHeld(false);
    window.addEventListener('keydown', on); window.addEventListener('keyup', on); window.addEventListener('blur', off);
    return () => { window.removeEventListener('keydown', on); window.removeEventListener('keyup', on); window.removeEventListener('blur', off); };
  }, []);
  /** P3-T13: run `next` after the draft check (dialog when dirty). */
  // W4-B: the point editor and the group editor are draft-protected too (same confirming actions).
  const guarded = (action: LeaveAction, next: () => void) => {
    const small = CONFIRMING.includes(action);
    void Ed.leave(action)
      .then(ok => ok && (small ? Au.leavePointEdit() : true))
      .then(ok => ok && (small ? Ge.leaveGroupEdit() : true))
      .then(ok => { if (ok) next(); });
  };
  const anyDraft = () => Ed.hasDraft() || !!Au.authoringStore.getState().pointEdit || !!Ge.groupEditStore.getState().open;
  const startNew = (entry: Parameters<typeof Ed.openNew>[0]) => { if (model && !refreshFailed) Ed.openNew(entry, model); };

  const saveLibPrefs = useCallback(async (change: Parameters<typeof updateLibraryPreferences>[1]) => {
    if (!kernel) return false;
    const r = await updateLibraryPreferences(kernel, change, libPrefs ?? undefined);
    if (r.ok) { setLibPrefs(r.value); return true; }
    toast(zh.filter.prefsFailed, 'error');
    return false;
  }, [kernel, libPrefs]);

  const switchMap = (id: string) => guarded('switchMap', () => {
    const app = appStore.getState();
    app.stopPresenting();
    app.resetForMapSwitch();
    app.setFilter(filterForNewMap(app.filter));
    setOverrides(NO_OVERRIDES); setActiveView(null); setCenterRequest(null);
    const bg = maps.find(m => m.id === id)?.background;
    if (bg) void imageCache().full(bg).promise.catch(() => {});
    void ws.getState().load(id);
    void saveLibPrefs(p => ({ ...p, activeMapId: id }));
  });

  const changeMode = (m: Mode) => guarded('switchMode', () => { const a = appStore.getState(); a.stopPresenting(); a.updateCards(Cards.close); a.setMode(m); devicePrefs.setMode(m); });
  // P5-T1: only 新建道具 leaves present mode (Ctrl edits stay in place).
  const toAuthorForNew = () => {
    if (appStore.getState().mode !== 'present') return;
    const a = appStore.getState(); a.stopPresenting(); a.setMode('author'); devicePrefs.setMode('author');
    toast(zh.present.switchedToAuthor, 'info');
  };
  // ---- P5-T1 present mode: what opens the big view ----------------------------
  const startAt = (ids: readonly string[], index: number, source: Parameters<ReturnType<typeof appStore.getState>['startPresenting']>[3]) => {
    const l = model?.lineupById.get(ids[index] ?? '');
    if (l) appStore.getState().startPresenting(ids, index, startImage(presentImages(l)), source);
  };
  const presentPoint = (pointId: string, role: 'stand' | 'land', lineupId?: string) => {
    if (!model) return;
    const ids = pointRows(model, pointId, role, sort).map(l => l.id);
    const i = lineupId ? ids.indexOf(lineupId) : cursorOf(appStore.getState().cards, pointId, role, ids.length);
    startAt(ids, Math.max(0, i), { type: 'point', pointId, role });
  };
  const presentList = (l: LineupVM) => {
    const ids = rows.flatMap(r => (r.type === 'lineup' ? [r.lineup.id] : []));
    const index = ids.indexOf(l.id);
    if (mobile && index < 0) startAt([l.id], 0, { type: 'filter' });
    else startAt(ids, Math.max(0, index), { type: 'filter' });
  };
  const presentGroupPlan = (groupId: string) => {
    const view = groupsStore.getState().entries[groupId]?.view;
    if (!model || !view || view.incomplete.some(i => i.reason === 'choiceRequired')) return;
    startAt(groupPlaylist(view.plan, model), 0, { type: 'group', groupId });
  };
  const locateLineup = (l: LineupVM) => {
    const a = appStore.getState();
    a.stopPresenting();
    a.select({ lineupId: l.id, pointId: null, groupId: null });
    a.updateCards(c => Cards.open(c, { type: 'lineup', lineupId: l.id }));
    const c = (l.stand && model?.pointById.get(l.stand.id)?.coordinate) || (l.land && model?.pointById.get(l.land.id)?.coordinate);
    if (c) setCenterRequest(r => ({ x: c.x, y: c.y, nonce: (r?.nonce ?? 0) + 1 }));
  };
  const toggleTheme = () => { const next = currentTheme() === 'dark' ? 'light' : 'dark'; setTheme(next); setDark(next === 'dark'); };
  // P6-T1: every library entry goes through the draft check first.
  const libraryTodo = () => mobile ? openLibraryPage() : guarded('openLibrary', () => openLibraryPage('maps'));
  const openLibrary = () => guarded('openLibrary', () => openLibraryPage());
  const copyLineup = (l: LineupVM) => guarded('ctrlClickOther', () => Au.openCopy(l.id));
  const editPoint = (pointId: string) => guarded('ctrlClickOther', () => Au.openPointEdit(pointId));

  const selectLineup = (l: LineupVM | null) => appStore.getState().select({ lineupId: l?.id ?? null, pointId: null, groupId: null });
  // README 4.4: click = read (open a card), Ctrl + click = edit (phase 3).
  const editLineup = (l: LineupVM) => guarded('ctrlClickOther', () => Ed.openEdit(l.id));
  const openLineupCard = (l: LineupVM, edit?: boolean) => {
    if (edit) { editLineup(l); return; }
    guarded('selectOtherLineup', () => {
      selectLineup(l);
      appStore.getState().updateCards(c => Cards.open(c, { type: 'lineup', lineupId: l.id }));
    });
  };
  // P5-T1: in present mode a list click goes straight to the big view (whole list, current sort).
  const openFromList = (l: LineupVM, edit?: boolean) => {
    if (mobile) { openLineupCard(l); return; }
    if (edit || appStore.getState().mode !== 'present') { openLineupCard(l, edit); return; }
    guarded('selectOtherLineup', () => { selectLineup(l); presentList(l); });
  };
  // P4-T1: list 合组 row / search result open the group card (filter unchanged, P4-T5).
  const openGroupCard = (groupId: string) => {
    appStore.getState().select({ pointId: null, lineupId: null, groupId });
    appStore.getState().updateCards(c => Cards.open(c, { type: 'group', groupId }));
  };
  // P4-T3 / P4-T4: the group editor (edit; new from the 合组 tab plus; new from the Alt marquee).
  const filterSide = (): 'T' | 'CT' | 'both' => { const s = appStore.getState().filter.side; return s === 'T' || s === 'CT' ? s : 'both'; };
  const editGroup = (groupId: string) => guarded('ctrlClickOther', () => { if (model) Ge.openGroupEdit(model, { type: 'edit', groupId }); });
  const newGroup = (kind: 'variant' | 'combo', lineups: readonly LineupVM[] = []) => guarded('newLineup', () => {
    if (model) Ge.openGroupEdit(model, { type: 'new', kind, side: filterSide(), rows: lineups.map(l => ({ key: Ge.rowKey(), target: { type: 'recipe', id: l.id }, note: null, label: null })) });
  });
  const filterGroup = (groupId: string) => setFilter({ ...appStore.getState().filter, groupId });
  const openPointCard = (pointId: string, role: 'stand' | 'land') => guarded('clickOtherMarker', () => {
    appStore.getState().select({ pointId, lineupId: null, groupId: null });
    appStore.getState().updateCards(c => Cards.open(c, { type: 'point', pointId, role }));
  });
  const newFromPoint = (pointId: string, role: 'stand' | 'land') => guarded('newLineup', () => startNew(role === 'land' ? { kind: 'pointLand', pointId } : { kind: 'pointStand', pointId }));
  const newLineup = () => guarded('newLineup', () => { toAuthorForNew(); startNew({ kind: 'new' }); });
  // P6-T2 去地图上定位: the click places the point (no snapping), then its card opens.
  const placing = Au.useAuthoring(s => s.placing);
  const placeHere = async (c: { x: number; y: number }) => {
    const id = await Au.placeAt(c);
    if (!id) return;
    await ws.getState().refresh();
    const pt = ws.getState().model?.pointById.get(id);
    // Open after the placed marker has rendered so the card anchors to it like any other point card.
    await new Promise<void>(r => requestAnimationFrame(() => requestAnimationFrame(() => r())));
    openPointCard(id, pt && !pt.asLand.length && pt.asStand.length ? 'stand' : 'land');
  };
  // Placement mode ends on map switch and when the workspace unmounts (leaving to the library page).
  useEffect(() => () => Au.cancelPlacing(), [mapId]);
  // P3-T2: a click while picking — hit-test the markers ourselves (no snapping), else a new point at the spot.
  const pickAt = (coord: { x: number; y: number }, e: { clientX: number; clientY: number }) => {
    const api = mapApi.current, el = mapAreaRef.current;
    if (!api || !el) return;
    const r = el.getBoundingClientRect();
    const x = e.clientX - r.left, y = e.clientY - r.top;
    const hit = api.hitAt(x, y);
    if (hit) { Ed.pick({ type: 'hit', pointId: hit.pointId }); return; }
    Ed.pick({ type: 'blank', x: coord.x, y: coord.y }, nearbyMiss(api.hitItems(), x, y)?.pointId ?? null);
  };
  // N = new lineup; Esc cancels picking.
  useEffect(() => {
    if (mobile) return;
    const key = (e: KeyboardEvent) => {
      if (Ed.editorStore.getState().pick && e.key === 'Escape') { e.preventDefault(); Ed.pick({ type: 'cancel' }); return; }
      // P5-T1: Enter on an open point card (present mode) starts the big view at its current row.
      const app = appStore.getState(), top = Cards.current(app.cards);
      if (e.key === 'Enter' && app.mode === 'present' && !app.reading.presenting && top?.type === 'point' && !e.ctrlKey && !e.metaKey
        && !isEditableTarget(e.target) && !document.querySelector('.dialog-backdrop') && app.task.kind === 'none') { e.preventDefault(); e.stopPropagation(); presentPoint(top.pointId, top.role); return; }
      if ((e.key === 'n' || e.key === 'N') && !e.ctrlKey && !e.metaKey && !e.altKey && !isEditableTarget(e.target) && !document.querySelector('.dialog-backdrop')
        && appStore.getState().mode === 'author' && !Ed.hasDraft()) { e.preventDefault(); newLineup(); }
    };
    document.addEventListener('keydown', key, true);
    return () => document.removeEventListener('keydown', key, true);
  });

  const openSearch = (o: SearchOpen) => {
    if (!model) return;
    if (o.type === 'lineup') { const l = model.lineupById.get(o.id); if (l) openLineupCard(l); setTab('lineups'); return; }
    if (o.type === 'group') { openGroupCard(o.id); return; }
    const pt = model.pointById.get(o.id);
    if (!pt) return;
    openPointCard(pt.id, pt.asLand.length ? 'land' : pt.asStand.length ? 'stand' : 'land');
    if (pt.coordinate) setCenterRequest(c => ({ x: pt.coordinate!.x, y: pt.coordinate!.y, nonce: (c?.nonce ?? 0) + 1 }));
  };
  // P6-T2: back from the library's points table — open that point's card once its map is loaded.
  useEffect(() => {
    const f = peekPendingFocus();
    if (!f || status !== 'ready' || !model || mapId !== f.mapId) return;
    takePendingFocus();
    if (f.locate) { guarded('ctrlClickOther', () => { Au.startPlacing(f.pointId); }); return; }
    openSearch({ type: 'point', id: f.pointId });
  }); // eslint-disable-line react-hooks/exhaustive-deps

  // P2-T7: optimistic status cycle through the write lock; one automatic re-read + retry on CONFLICT.
  // Shared by the list dot (cycle) and the lineup card footer (pick one).
  const setStatus = async (l: LineupVM, next: Status) => {
    if (!kernel) return;
    if (isWriteLocked() || busy.has(l.id)) { toast(w.statusBusy, 'info'); return; }
    setOverrides(o => overrideSet(o, l.id, next));
    setBusy(b => new Set(b).add(l.id));
    appStore.getState().setWrite('writing');
    const outcome = await writeStatus({
      edit: (id, status, rev) => runWrite(() => kernel.editRecipe({
        expectedRevision: rev, recipeId: id, patch: { status: { op: 'set', value: status } },
        locations: { stand: { mode: 'keep' }, land: { mode: 'keep' } }, updatedAt: Date.now(),
      })).then(r => r.revision),
      reread: async () => { await ws.getState().refresh(); return ws.getState().revision; },
    }, l.id, next, ws.getState().revision);
    if (outcome.ok) {
      appStore.getState().setWrite('committedAwaitingRefresh');
      await ws.getState().refresh(outcome.revision);
    } else {
      toast(w.statusFailed, 'error');
    }
    appStore.getState().setWrite('ready');
    setOverrides(o => overrideClear(o, l.id));
    setBusy(b => { const n = new Set(b); n.delete(l.id); return n; });
  };

  // P2-T5 part 8: links open with the start-time parameter (P3-T10); local files through the kernel.
  const openVideo = (l: LineupVM) => {
    const v = l.video;
    if (!v) return;
    if (v.kind === 'local') {
      const rev = ws.getState().revision;
      if (!kernel || rev < 0) return;
      kernel.openRecipeVideo(l.mapId, l.id, rev).catch(() => toast(zh.lineup.videoFailed, 'error'));
    } else if (v.url && kernel) kernel.openExternalUrl(withStart(v.url, v.start)).catch(() => toast(zh.lineup.videoFailed, 'error'));
  };

  const applyView = (v: SavedView) => {
    if (!model) return;
    const { filter: f, missing } = fromSavedFilter(v.filter, model);
    const next = { ...f, q: filter.q };
    setFilter(next);
    setActiveView({ id: v.id, base: next });
    if (missing.length) toast(zh.filter.viewMissing(missing.length), 'info');
  };
  const saveView = async (name: string) => {
    if (!mapId) return;
    const id = crypto.randomUUID();
    const view: SavedView = { id, name, filter: toSavedFilter(filter, mapId) };
    if (await saveLibPrefs(p => ({ ...p, savedViews: [...p.savedViews, view] }))) { setActiveView({ id, base: filter }); toast(zh.filter.viewSaved); }
  };
  const updateView = async () => {
    if (!mapId || !activeView) return;
    const id = activeView.id, saved = toSavedFilter(filter, mapId);
    if (await saveLibPrefs(p => ({ ...p, savedViews: p.savedViews.map(v => (v.id === id ? { ...v, filter: saved } : v)) }))) { setActiveView({ id, base: filter }); toast(zh.filter.viewUpdated); }
  };

  const loadBackground = useMemo(() => {
    const bg = map?.background;
    return bg ? () => imageCache().full(bg).promise.catch(() => null) : undefined;
  }, [map?.background?.hash, map?.background?.ext, map?.background?.w, map?.background?.h, map?.background?.bytes]);
  const initialCenter = useMemo(() => (mapId && libKey ? devicePrefs.viewport(libKey, mapId) : null), [mapId, libKey]);
  const onCenterChange = useCallback((c: { cx: number; cy: number; scale: number }) => { if (mapId && libKey) devicePrefs.setViewport(libKey, mapId, c); }, [mapId, libKey]);

  // P4-T1: one group-view entry per group card in the stack; re-validated when the model changes.
  useEffect(() => { if (kernel) configureGroups({ kernel, ws }); }, [kernel, ws]);
  const stackGroupKey = cards.stack.flatMap(r => (r.type === 'group' ? [r.groupId] : [])).join('|');
  useEffect(() => { if (model) syncGroups(model, stackGroupKey ? stackGroupKey.split('|') : []); }, [model, stackGroupKey]);
  const openGroupId = Cards.current(cards)?.type === 'group' ? (Cards.current(cards) as { groupId: string }).groupId : null;
  const groupPresentation = useGroupPresentation(model ?? null, openGroupId);
  const rowHover = useGroups(s => s.hoverLineupIds);
  useEffect(() => { if (!openGroupId) setRowHover([]); }, [openGroupId]);
  // P2-T1: after a data refresh, drop stack layers whose object is gone.
  useEffect(() => { if (model) appStore.getState().updateCards(c => Cards.refresh(c, refExists(model))); }, [model]);
  // P5-T2: lineups deleted elsewhere leave the playlist; the current one gone -> next; empty -> exit.
  useEffect(() => {
    const p = appStore.getState().reading.presenting;
    if (model && p) appStore.getState().setPresenting(prunePresenting(p, id => model.lineupById.has(id)));
  }, [model]);
  // P2-T4 rule 8: the hint line counts views of point cards; hidden after 5.
  const pointCardKey = topCard?.type === 'point' ? `${topCard.pointId}:${topCard.role}:${cards.stack.length}` : null;
  const [showHint, setShowHint] = useState(false);
  useEffect(() => {
    if (!pointCardKey) return;
    if (mobile) return;
    setShowHint(hintViews < 5);
    if (hintViews < 5) { const n = hintViews + 1; setHintViews(n); devicePrefs.setCardHintViews(n); }
  }, [pointCardKey]); // eslint-disable-line react-hooks/exhaustive-deps
  // P5-T3 rules 4/5: cards take over the sheet; lineup/group cards open it fully; closing restores the list's snap.
  const cardOpen = !!topCard;
  const stepBack = () => appStore.getState().updateCards(Cards.back);
  useMobileBack('presentation', mobile && !!presenting, () => appStore.getState().stopPresenting());
  useMobileBack('workspace', mobile && (cardOpen || (narrow && snap !== 'collapsed')), () => {
    if (cardOpen) stepBack();
    else setSnap(snap === 'full' ? 'half' : 'collapsed');
  });
  const listSnap = useRef<SheetSnap | null>(null);
  useLayoutEffect(() => {
    if (!narrow) return;
    if (topCard) {
      if (listSnap.current === null) listSnap.current = snap;
      const want: SheetSnap = topCard.type === 'point' || (mobile && width >= 650 && height >= 650) ? 'half' : 'full';
      if (snap !== want && (mobile || topCard.type !== 'point' || snap === 'collapsed')) setSnap(want);
    } else if (listSnap.current !== null) { setSnap(listSnap.current); listSnap.current = null; }
  }, [narrow, topCard?.type, cardOpen, mobile, width >= 650, height >= 650]); // eslint-disable-line react-hooks/exhaustive-deps

  // ---- render -----------------------------------------------------------------
  if (boot.s === 'error') return <div className="ws" data-layout={layout}><ErrorState error={boot.error} onRetry={() => setBootNonce(n => n + 1)} /><ToastProvider /></div>;

  if (mobile && boot.s === 'ready' && status === 'ready' && !maps.length && emptyLibrary) return emptyLibrary;

  const ready = model && counts && boot.s === 'ready';
  const listLoading = !ready && (showSkeleton || boot.s === 'booting');
  const effects = model ? cardEffects(cards, model, sort, groupPresentation) : NO_CARD;
  const cardFocus: FocusTarget | null = effects.cardFocus;
  const listSelected = topCard?.type === 'lineup' ? topCard.lineupId : selection.lineupId;
  // P2-T2: a docked card leaving < 420px of map first collapses the list temporarily (not saved as a preference).
  const WS_PAD = 16 * 2 + 12, LIST_W = 360, STRIP_W = 44;
  const tempCollapsed = !mobile && !narrow && !collapsed && !!topCard && topCard.type !== 'point'
    && dockDecision(width - WS_PAD - LIST_W, width - WS_PAD - STRIP_W, dockWidth(topCard.type)) !== 'fits';
  const ghosts = model ? ghostMarkers(cards, model) : [];
  const listHover: FocusTarget | null = hover.source === 'list' && hover.lineupId ? { type: 'lineup', lineupId: hover.lineupId } : null;
  const empty = model && passing.length === 0 ? { kind: emptyKind(model, filter), q: filter.q.trim() } : null;

  const tray = ready ? (
    <FilterTray mobile={mobile} layout={layout} filter={filter} counts={counts} kinds={kinds} chips={chips} prefill={prefill} onFilter={setFilter}
      onNew={newLineup}
      renderPanel={() => (
        <FilterPanel model={model} filter={filter} counts={counts} onFilter={setFilter} views={views} activeView={viewState}
          onApplyView={applyView} onSaveView={n => void saveView(n)} onUpdateView={() => void updateView()} onManageTags={() => guarded('openLibrary', () => openLibraryPage('tags'))} />
      )} />
  ) : <div className="ws-tray-skeleton"><Skeleton width={narrow ? '100%' : 520} height={44} /></div>;

  const search = ready
    ? <SearchBox model={model} filter={filter} onQuery={q => setFilter({ ...appStore.getState().filter, q })} onOpen={openSearch} iconMode={mobile ? width < 650 || (width >= 1024 && width < 1200 && !narrow) : searchAsIcon(width)} narrow={narrow} />
    : null;

  const list = (variant: 'panel' | 'sheet') => (
    <ListPanel variant={variant} scrollMemory={listPosition} columns={mobile ? 1 : sheetColumns(width)} tab={tab} onTab={setTab} rows={rows} lineupCount={passing.length} groups={groups}
      sort={sort} onSort={s => { setSort(s); devicePrefs.setListSort(s); }}
      collapsed={collapsed || tempCollapsed} onCollapse={c => { if (tempCollapsed && !c) { appStore.getState().updateCards(Cards.close); return; } setCollapsed(c); devicePrefs.setListCollapsed(c); }}
      resultNote={layout === 'compact' && counts ? zh.filter.result(counts.result, counts.total) : null}
      loading={listLoading} empty={empty} selectedId={listSelected} followCard={topCard?.type === 'lineup'} busyIds={busy}
      onOpen={openFromList} onSelect={selectLineup}
      onHover={l => (l ? appStore.getState().setHover({ lineupId: l.id, pointId: null, source: 'list' }) : appStore.getState().clearHover('list'))}
      onCycleStatus={mobile ? undefined : l => void setStatus(l, nextStatus(l.status))}
      emptyMapActionLabel={mobile ? "导入备份" : undefined}
      onEmptyAction={k => (k === 'map' ? (mobile ? openLibrary() : newLineup()) : k === 'search' ? setFilter({ ...filter, q: '' }) : setFilter(clearConditions(filter)))}
      onOpenGroup={openGroupCard} onNewGroup={mode === 'author' && ready ? k => newGroup(k) : undefined} />
  );

  const renderCardHost = (variant: 'float' | 'sheet') => model && (
    <CardHost mobile={mobile} onPresentLineup={mobile ? presentList : undefined} model={model} cards={cards} variant={variant} sort={sort} author={mode === 'author'} showHint={showHint}
      mapApi={mapApi} mapArea={getMapArea} manualRef={manualMove} handle={cardHost}
      mapCovered={mobile && variant === 'sheet' && snap === 'full'} sheetInsets={variant === 'sheet' ? visibleInsets : undefined}
      onBackToList={variant === 'sheet' ? mobile ? stepBack : () => appStore.getState().updateCards(Cards.close) : undefined}
      busyIds={busy} onStatus={(l, st) => void setStatus(l, st)} onVideo={openVideo}
      onEditLineup={editLineup} onNewFromPoint={newFromPoint}
      onPresentPoint={presentPoint} onPresentGroup={presentGroupPlan}
      onCopy={copyLineup} onDelete={l => Au.openDeleteLineup(l.id)} onEditPoint={editPoint} onDeletePoint={id => Au.openDeletePoint(id)} onFilterGroup={filterGroup} onEditGroup={editGroup} />
  );

  const cardHostFor = (variant: 'float' | 'sheet') => {
    if (!mobile) return renderCardHost(variant);
    const id = !topCard ? '' : topCard.type === 'point' ? pointCardKey : topCard.type === 'lineup' ? topCard.lineupId : topCard.groupId;
    return <MobileDetail identity={(topCard?.type ?? 'list') + ':' + id} onBack={stepBack}>{renderCardHost(variant)}</MobileDetail>;
  };

  let mapArea;
  if (status === 'error' && wsError) mapArea = <ErrorState error={wsError} onRetry={() => void ws.getState().refresh()} />;
  else if (ready && map) {
    mapArea = (
      <MapView key={map.id} className="ws-map-view" lineups={passing} points={model.points} hasFilter={hasConditions(filter) || filter.q.trim() !== ''}
        referenceWidth={map.referenceWidth} referenceHeight={map.referenceHeight} loadBackground={loadBackground}
        noBackgroundAction={<Button size="sm" variant="primary" onClick={libraryTodo}>{mobile ? "导入备份" : zh.map.importBackground}</Button>}
        selectedMarker={effects.selectedMarker} selectedLineupId={effects.selectedLineupId ?? (topCard ? null : selection.lineupId)} cardFocus={cardFocus} ghostMarkers={ghosts}
        apiRef={mapApi} onLiveView={() => { cardHost.current?.reposition(); if (Ed.editorStore.getState().draft || Au.authoringStore.getState().pointEdit) setViewTick(n => n + 1); }}
        picking={!!pick || !!placing} pickHover={pickHover} editingLineupId={draftEnds?.origin.kind === 'edit' ? draftEnds.origin.lineupId : null} onUserMove={() => { manualMove.current = true; }}
        onMarkerCycle={(m, lineupId) => {
          const top = Cards.current(appStore.getState().cards);
          if (top?.type !== 'point' || top.pointId !== m.pointId) return;
          const i = pointRows(model, top.pointId, top.role, sort).findIndex(l => l.id === lineupId);
          if (i >= 0) appStore.getState().updateCards(c => Cards.setCursor(c, Cards.cursorKey(top.pointId, top.role), i));
        }} listHover={listHover} showAllTraces={allTraces}
        orderBadges={groupPresentation?.orderBadges} questionPointIds={groupPresentation?.questionPointIds} thickLineupIds={openGroupId ? rowHover : undefined}
        dragEnabled={mode === 'author' && !pick && !editing && !pointEditing && !groupEditing && writeState === 'ready' && !refreshFailed}
        onPointDrop={(id, c) => Au.movePoint(id, c, effects.selectedLineupId ?? selection.lineupId)}
        onAimDrop={(id, c) => Au.moveAim(id, c)}
        initialCenter={initialCenter} visibleInsets={visibleInsets} onCenterChange={onCenterChange} centerRequest={centerRequest}
        onMarkerClick={(pointId, role, e) => {
          if (Ed.editorStore.getState().pick || Au.authoringStore.getState().placing) return;
          // P3-T14: Ctrl + click a marker = the small point editor (author mode).
          // P5-T1: Ctrl edits work in present mode too, without leaving it.
          if (!mobile && (e.ctrlKey || e.metaKey)) { editPoint(pointId); return; }
          const r = roleFromMarker(role, model, pointId), top = Cards.current(appStore.getState().cards);
          // P5-T1: a second click on the marker whose point card is open starts the big view.
          if (mode === 'present' && top?.type === 'point' && top.pointId === pointId) { presentPoint(pointId, top.role); return; }
          openPointCard(pointId, r);
        }}
        onBackgroundClick={(c, e) => {
          if (Ed.editorStore.getState().pick) { pickAt(c, e as { clientX: number; clientY: number }); return; }
          if (Au.authoringStore.getState().placing) { void placeHere(c); return; }
          if (e.ctrlKey || e.metaKey) {
            if (c.x >= 0 && c.x <= 1 && c.y >= 0 && c.y <= 1) guarded('ctrlClickOther', () => { toAuthorForNew(); startNew({ kind: 'mapBlank', x: c.x, y: c.y }); });
            return;
          }
          if (Ed.hasDraft() || groupEditing) return;
          if (appStore.getState().cards.pinned) return;
          appStore.getState().clearSelection(); appStore.getState().updateCards(Cards.close);
        }} />
    );
  } else if (ready && maps.length === 0) mapArea = <div className="ws-empty">{w.noMaps}</div>;
  else mapArea = showSkeleton || boot.s === 'booting' ? <div className="ws-map-skeleton" aria-busy="true" /> : null;

  return (
    <div className="ws" data-layout={layout} data-sheet-cover={mobile && narrow && !presenting && snap === 'full' || undefined} data-presenting={!!presenting || undefined} data-ctrl={!mobile && ctrlHeld || undefined}>
      <TopBar mobile={mobile} layout={layout} tight={width < 700} maps={maps} mapId={mapId} onSwitchMap={switchMap} onManageMaps={libraryTodo}
        tray={tray} search={search} mode={mode} onMode={changeMode} allTraces={allTraces} onAllTraces={setAllTraces}
        onLibrary={openLibrary} dark={dark} onTheme={toggleTheme} />
      <main className="ws-body" inert={switchingMap} aria-busy={switchingMap || undefined}>
        <div className="ws-map" ref={mapAreaRef}>
          {mapArea}
          {mobile && ready && map && <div className="mobile-map-tools"><IconButton icon="layers" label="显示轨迹" pressed={allTraces} onClick={() => setAllTraces(!allTraces)} /></div>}
          {ready && map && <PlaceBar />}
          {!narrow && ready && map && !editing && !pointEditing && !groupEditing && cardHostFor('float')}
          {pointEditing && model && kernel && <PointEditCard model={model} kernel={kernel} locations={ws.getState().view?.locations ?? []} mapApi={mapApi} area={() => mapAreaRef.current} viewTick={viewTick} />}
          {ready && map && <Marquee enabled={mode === 'author' && !pick} model={model} lineups={passing} mapApi={mapApi} area={() => mapAreaRef.current}
            beforeStart={() => { if (!anyDraft()) return true; guarded('ctrlClickOther', () => {}); return false; }}
            onMake={(k, ls) => newGroup(k, ls)} />}
          {editing && draftEnds && model && kernel && (
            <PickLayer pick={pick} stand={draftEnds.stand} land={draftEnds.land} locations={ws.getState().view?.locations ?? []} mapApi={mapApi} area={() => mapAreaRef.current} viewTick={viewTick}
              onHover={setPickHover} onSkip={() => Ed.pick({ type: 'skip' })} onCancel={() => Ed.pick({ type: 'cancel' })} />
          )}
        </div>
        {!narrow && list('panel')}
        {!narrow && editing && model && kernel && <Suspense fallback={null}><EditorCard model={model} kernel={kernel} narrow={false} /></Suspense>}
        {!narrow && groupEditing && model && <GroupEditCard model={model} narrow={false} />}
        {presenting && model && map && (<Suspense fallback={null}>
          <BigView mobile={mobile} model={model} presenting={presenting} mapName={map.name} referenceWidth={map.referenceWidth ?? null} referenceHeight={map.referenceHeight ?? null}
            background={map.background ?? null} onExit={() => appStore.getState().stopPresenting()} onLocate={locateLineup}
            onStatus={(l, st) => void setStatus(l, st)} onVideo={openVideo} />
        </Suspense>)}
      </main>
      {narrow && editing && model && kernel && <Suspense fallback={null}><EditorCard model={model} kernel={kernel} narrow /></Suspense>}
      {narrow && groupEditing && model && <GroupEditCard model={model} narrow />}
      {refreshFailed && (
        <div className="ws-refresh-banner" role="alert">
          <span>{zh.editor['conflict.savedNotRefreshed']}</span>
          <Button size="sm" variant="primary" onClick={() => void Ed.reloadAfterCommit()}>{zh.editor.reload}</Button>
        </div>
      )}
      {narrow && !editing && !groupEditing && !presenting && (
        <Sheet tapToExpand={mobile} halfRatio={halfRatio} snap={snap} onSnapChange={next => { if (mobile && cardOpen && next === 'collapsed') stepBack(); else setSnap(next); }} title={mobile ? null : topCard ? null : zh.list.sheetTitle(passing.length, groups.length)}>
          {topCard && ready && !editing ? cardHostFor('sheet') : list('sheet')}
        </Sheet>
      )}
      {model && <AuthoringDialogs model={model} />}
      <ImageViewer />
      <ToastProvider />
    </div>
  );
}
