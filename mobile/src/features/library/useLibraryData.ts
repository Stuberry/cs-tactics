import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { getKernel } from '../../kernel';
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
import { DEFAULT_POINT_SORT, pointRows, sortPoints, type LibrarySection } from './logic';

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
function createQueries() {
  const workspace = workspaceStore().getState();
  const points = new Map<string, ReturnType<typeof query<SettingsPoint[]>>>();
  const emptyPoints = query<SettingsPoint[]>();
  emptyPoints.seed([]);
  return {
    header: query<Header & { kernel: Kernel }>(),
    catalog: query<SettingsCatalog>(),
    points,
    point(mapId: string | null, revision: number) {
      if (!mapId) return emptyPoints;
      let entry = points.get(mapId);
      if (!entry) {
        entry = query<SettingsPoint[]>();
        if (workspace.status === 'ready' && workspace.revision === revision && workspace.view?.map.id === mapId) {
          entry.seed(sortPoints(pointRows(workspace.view), DEFAULT_POINT_SORT));
        }
        points.set(mapId, entry);
      }
      return entry;
    },
  };
}

export function useSettingsPoints(data: LibraryData, api: LibraryApi, mapId: string | null) {
  const { kernel, revision } = data;
  const entry = api.point(mapId, revision);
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

export function useLibraryData(section: LibrarySection) {
  const [{ header, catalog, points, point }] = useState(createQueries);
  const headerState = useSyncExternalStore(header.subscribe, header.state);
  const catalogState = useSyncExternalStore(catalog.subscribe, catalog.state);
  const needsCatalog = section === 'maps' || section === 'tags' || section === 'points';
  const loadHeader = useCallback((refresh = false) => header.load(async () => {
    const kernel = await getKernel();
    const [info, prefs, appVersion] = await Promise.all([
      kernel.libraryInfo().catch(() => null),
      kernel.libraryPreferences().catch(() => null),
      kernel.appVersion().catch(() => ''),
    ]);
    return { kernel, info, prefs, appVersion };
  }, refresh), [header]);
  const loadCatalog = useCallback((refresh = false) => catalog.load(async () => (await getKernel()).settingsCatalog(), refresh), [catalog]);
  const reload = useCallback(async () => {
    try {
      if (needsCatalog) await Promise.all([loadCatalog(true), loadHeader()]);
      else await loadHeader(true);
      return true;
    } catch {
      return false;
    }
  }, [loadCatalog, loadHeader, needsCatalog]);

  // Prepare only the lightweight settings summaries, once the settings screen mounts.
  useEffect(() => {
    void loadHeader().catch(() => {});
    void loadCatalog().catch(() => {});
  }, [loadHeader, loadCatalog]);

  const required = headerState.s === 'ready' && needsCatalog ? catalogState : headerState;
  const state: ReadState<LibraryData> = required.s === 'ready' && headerState.s === 'ready'
    ? { s: 'ready', data: {
      ...headerState.data,
      ...(catalogState.s === 'ready' ? catalogState.data : EMPTY_CATALOG),
    } }
    : required.s === 'error' ? required : { s: 'loading' };

  const write = async (what: string, fn: (data: LibraryData) => Promise<unknown>, ok?: string): Promise<boolean> => {
    if (state.s !== 'ready') return false;
    const invalidate = () => {
      if (needsCatalog) for (const entry of points.values()) entry.invalidate();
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
  return { state, reload, write, point };
}
export type LibraryApi = ReturnType<typeof useLibraryData>;
