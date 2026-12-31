import { useCallback, useEffect, useSyncExternalStore } from 'react';
import type { Kernel } from '../../kernel/client';
import { toKernelError, type KernelError } from '../../kernel/errors';
import { runWrite } from '../../kernel/writeLock';
import { workspaceStore } from '../../query';
import { toast } from '../../ui';
import { zh } from '../../text/zh';
import type { LibraryInfo } from '../../../src-tauri/bindings/LibraryInfo';
import type { SettingsCatalog } from '../../../src-tauri/bindings/SettingsCatalog';
import type { SettingsPoint } from '../../../src-tauri/bindings/SettingsPoint';
import type { VersionedPreferences } from '../../../src-tauri/bindings/VersionedPreferences';
import { DEFAULT_POINT_SORT, sortPoints, type LibrarySection } from './logic';

type ReadState<T> = { s: 'loading' } | { s: 'error'; error: KernelError } | { s: 'ready'; data: T };

function query<T>() {
  const listeners = new Set<() => void>();
  let state: ReadState<T> = { s: 'loading' };
  let pending: Promise<T> | null = null;
  let generation = 0;
  const set = (next: ReadState<T>) => {
    state = next;
    for (const listener of listeners) listener();
  };
  return {
    state: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    invalidate() {
      ++generation;
      pending = null;
      set({ s: 'loading' });
    },
    seed(data: T) {
      if (!pending && state.s === 'loading') set({ s: 'ready', data });
    },
    update(update: (data: T) => T) {
      if (state.s === 'ready') set({ s: 'ready', data: update(state.data) });
    },
    load(read: () => Promise<T>, refresh = false): Promise<T> {
      if (!refresh && state.s === 'ready') return Promise.resolve(state.data);
      if (!refresh && pending) return pending;
      const token = ++generation;
      pending = read().then(data => {
        if (token === generation) set({ s: 'ready', data });
        return data;
      }, error => {
        if (token === generation && state.s !== 'ready') set({ s: 'error', error: toKernelError(error) });
        throw error;
      }).finally(() => {
        if (token === generation) pending = null;
      });
      return pending;
    },
  };
}

type Header = { info: LibraryInfo | null; prefs: VersionedPreferences | null; appVersion: string };
const header = query<Header>();
const catalog = query<SettingsCatalog>();
const points = new Map<string, ReturnType<typeof query<SettingsPoint[]>>>();
const emptyPoints = query<SettingsPoint[]>();
emptyPoints.seed([]);
let workspaceRevision = -1;

function pointQuery(mapId: string) {
  let result = points.get(mapId);
  if (!result) {
    result = query<SettingsPoint[]>();
    points.set(mapId, result);
  }
  return result;
}

export function loadLibraryHeader(kernel: Kernel, refresh = false) {
  return header.load(async () => {
    const [info, prefs, appVersion] = await Promise.all([
      kernel.libraryInfo().catch(() => null),
      kernel.libraryPreferences().catch(() => null),
      kernel.appVersion().catch(() => ''),
    ]);
    return { info, prefs, appVersion };
  }, refresh);
}

export function cacheLibraryPreferences(prefs: VersionedPreferences) {
  header.update(current => !current.prefs || prefs.revision >= current.prefs.revision ? { ...current, prefs } : current);
}

export function warmLibraryCatalog(kernel: Kernel, revision: number, mapId: string | null, currentPoints: SettingsPoint[]) {
  if (revision !== workspaceRevision) {
    workspaceRevision = revision;
    for (const entry of points.values()) entry.invalidate();
    const current = catalog.state();
    if (current.s !== 'ready' || current.data.revision < revision) catalog.invalidate();
  }
  if (mapId) {
    const current = pointQuery(mapId);
    if (current.state().s === 'loading') current.seed(sortPoints(currentPoints, DEFAULT_POINT_SORT));
  }
  void catalog.load(() => kernel.settingsCatalog()).catch(() => {});
}

export function useSettingsPoints(kernel: Kernel, mapId: string | null) {
  const entry = mapId ? pointQuery(mapId) : emptyPoints;
  const state = useSyncExternalStore(entry.subscribe, entry.state);
  const reload = useCallback(() => mapId
    ? entry.load(async () => sortPoints(await kernel.settingsPoints(mapId), DEFAULT_POINT_SORT), entry.state().s === 'error')
    : Promise.resolve([]), [entry, kernel, mapId]);
  useEffect(() => {
    if (state.s === 'loading') void reload().catch(() => {});
  }, [state, reload]);
  return { state, reload };
}

const EMPTY_CATALOG: SettingsCatalog = { revision: -1, maps: [], tags: [], pointCounts: {}, framedPointCounts: {}, tagUsage: {} };
export type LibraryData = Header & SettingsCatalog & { kernel: Kernel };
export const errorText = (e: unknown) => zh.workspace.errorKind[toKernelError(e).kind];

export function useLibraryData(kernel: Kernel, section: LibrarySection) {
  const headerState = useSyncExternalStore(header.subscribe, header.state);
  const catalogState = useSyncExternalStore(catalog.subscribe, catalog.state);
  const needsCatalog = section === 'maps' || section === 'tags' || section === 'points';
  const reload = useCallback(async () => {
    try {
      if (needsCatalog) await catalog.load(() => kernel.settingsCatalog(), true);
      else await loadLibraryHeader(kernel, true);
      return true;
    } catch {
      return false;
    }
  }, [kernel, needsCatalog]);

  useEffect(() => {
    if (headerState.s === 'loading') void loadLibraryHeader(kernel);
    if (needsCatalog && catalogState.s === 'loading') void catalog.load(() => kernel.settingsCatalog()).catch(() => {});
  }, [kernel, needsCatalog, headerState, catalogState]);

  const required = needsCatalog ? catalogState : headerState;
  const state: ReadState<LibraryData> = required.s === 'ready' || section === 'appearance' || section === 'import'
    ? { s: 'ready', data: {
      kernel,
      ...(headerState.s === 'ready' ? headerState.data : { info: null, prefs: null, appVersion: '' }),
      ...(catalogState.s === 'ready' ? catalogState.data : EMPTY_CATALOG),
    } }
    : required.s === 'error' ? required : { s: 'loading' };

  const write = async (what: string, fn: (data: LibraryData) => Promise<unknown>, ok?: string): Promise<boolean> => {
    if (state.s !== 'ready') return false;
    const invalidate = () => {
      if (needsCatalog) {
        workspaceStore().setState({ status: 'idle' });
        for (const entry of points.values()) entry.invalidate();
      }
    };
    try {
      await runWrite(() => fn(state.data));
    } catch (e) {
      const error = toKernelError(e);
      if (error.code === 'CONFLICT' || error.code === 'STALE_PREVIEW') {
        invalidate();
        await reload();
        toast(zh.library.conflict, 'error');
      } else {
        toast(`${zh.library.failed(what)}：${errorText(e)}`, 'error');
      }
      return false;
    }
    invalidate();
    await reload();
    if (ok) toast(ok, 'success');
    return true;
  };
  return { state, reload, write };
}
export type LibraryApi = ReturnType<typeof useLibraryData>;
