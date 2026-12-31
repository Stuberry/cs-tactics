// P0-T8 workspace query store. Reads are not write-locked; stale responses are dropped (P0-T6).
import { createStore, type StoreApi } from 'zustand/vanilla';
import { useStore } from 'zustand';
import type { Kernel } from '../kernel/client';
import type { WorkspaceView } from '../../src-tauri/bindings/WorkspaceView';
import type { GameMap } from '../../src-tauri/bindings/GameMap';
import { toKernelError, type KernelError } from '../kernel/errors';
import { buildWorkspaceModel, type WorkspaceModel } from '../model';

export type WorkspaceStatus = 'idle' | 'loading' | 'ready' | 'error';

export interface WorkspaceState {
  readonly status: WorkspaceStatus;
  readonly mapId: string | null;
  readonly revision: number;
  readonly view: WorkspaceView | null;
  readonly model: WorkspaceModel | null;
  readonly maps: readonly GameMap[];
  readonly error: KernelError | null;
  /** True only once a load has been pending longer than the skeleton delay. */
  readonly showSkeleton: boolean;
}

export type LoadOutcome = 'accepted' | 'stale' | 'error';

export interface WorkspaceActions {
  load(mapId: string | null, initialIndex?: Awaited<ReturnType<Kernel['libraryState']>>): Promise<LoadOutcome>;
  /** Re-read the current map. With `minRevision`, a read-back older than it counts as a failed refresh. */
  refresh(minRevision?: number): Promise<LoadOutcome>;
  reset(): void;
}

export type WorkspaceStore = StoreApi<WorkspaceState & WorkspaceActions>;

export interface WorkspaceStoreOptions {
  skeletonDelayMs?: number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}

export const SKELETON_DELAY_MS = 150;

const initial: WorkspaceState = { status: 'idle', mapId: null, revision: -1, view: null, model: null, maps: [], error: null, showSkeleton: false };

/** Pure acceptance rule (P0-T6): latest request for that map, map still current, revision not older. */
export function acceptResponse(p: { token: number; latestForMap: number | undefined; requestMapId: string | null; currentMapId: string | null; revision: number; knownRevision: number }): boolean {
  return p.token === p.latestForMap && p.requestMapId === p.currentMapId && p.revision >= p.knownRevision;
}

export function createWorkspaceStore(kernel: Kernel | (() => Promise<Kernel>), opts: WorkspaceStoreOptions = {}): WorkspaceStore {
  const delay = opts.skeletonDelayMs ?? SKELETON_DELAY_MS;
  const setTimer = opts.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = opts.clearTimer ?? (h => clearTimeout(h as ReturnType<typeof setTimeout>));
  let seq = 0;
  const latest = new Map<string | null, number>();
  let timer: unknown = null;
  const stopTimer = () => { if (timer !== null) { clearTimer(timer); timer = null; } };

  return createStore<WorkspaceState & WorkspaceActions>()((set, get) => ({
    ...initial,
    async load(mapId, initialIndex) {
      const token = ++seq;
      latest.set(mapId, token);
      stopTimer();
      set({ status: 'loading', mapId, showSkeleton: false, error: null });
      timer = setTimer(() => { timer = null; if (latest.get(mapId) === token && get().mapId === mapId && get().status === 'loading') set({ showSkeleton: true }); }, delay);
      try {
        const k = typeof kernel === 'function' ? await kernel() : kernel;
        const state = mapId === null && initialIndex ? initialIndex : await k.libraryState(mapId, null);
        const s = get();
        if (!acceptResponse({ token, latestForMap: latest.get(mapId), requestMapId: mapId, currentMapId: s.mapId, revision: state.revision, knownRevision: s.revision })) return 'stale';
        stopTimer();
        const view = state.workspace;
        set({ status: 'ready', revision: state.revision, maps: state.maps, view, model: view ? buildWorkspaceModel(view, state.revision) : null, error: null, showSkeleton: false });
        return 'accepted';
      } catch (error) {
        const s = get();
        if (latest.get(mapId) !== token || s.mapId !== mapId) return 'stale';
        stopTimer();
        set({ status: 'error', error: toKernelError(error), showSkeleton: false });
        return 'error';
      }
    },
    async refresh(minRevision) {
      const outcome = await get().load(get().mapId);
      if (outcome === 'accepted' && minRevision !== undefined && get().revision < minRevision) {
        set({ status: 'error', error: toKernelError({ code: 'CONFLICT', message: 'refresh returned an older revision' }) });
        return 'error';
      }
      return outcome;
    },
    reset() { stopTimer(); latest.clear(); set({ ...initial }); },
  }));
}

let shared: WorkspaceStore | null = null;
/** App-wide store; created lazily so tests never touch getKernel. */
export function workspaceStore(): WorkspaceStore {
  if (!shared) shared = createWorkspaceStore(async () => (await import('../kernel')).getKernel());
  return shared;
}

export function useWorkspace<T>(selector: (s: WorkspaceState & WorkspaceActions) => T, store: WorkspaceStore = workspaceStore()): T {
  return useStore(store, selector);
}
