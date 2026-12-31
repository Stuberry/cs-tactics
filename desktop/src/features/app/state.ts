// P0-T10 app state store: one zustand store, sliced; slices never subscribe to each other.
import { createStore, type StoreApi } from 'zustand/vanilla';
import { useStore } from 'zustand';
import * as L from './state.logic';

export * from './state.logic';

export interface AppActions {
  setScreen(screen: L.Screen): void;
  setMode(mode: L.Mode): void;
  setTask(task: L.Task): void;
  endTask(): void;
  startPresenting(playlist: readonly string[], index?: number, imageIndex?: number, source?: L.PresentSource): void;
  setPresenting(p: L.Presenting | null): void;
  presentGo(index: number, imageIndex?: number): void;
  presentImage(imageIndex: number): void;
  stopPresenting(): void;
  setFilter(filter: L.FilterState): void;
  select(patch: Partial<L.Selection>): void;
  clearSelection(): void;
  setCards(cards: L.CardsState): void;
  /** Apply a pure stack transition from features/cards/stack. */
  updateCards(fn: (c: L.CardsState) => L.CardsState): void;
  setHover(hover: L.Hover): void;
  clearHover(source: L.HoverSource): void;
  setWrite(write: L.WriteState): void;
  resetForMapSwitch(): void;
  /** Leave the current task via `next` after the draft check; no-op if the user keeps editing. */
  requestLeave(next: () => void, guard: L.LeaveGuard): Promise<boolean>;
}

export type AppStore = StoreApi<L.AppState & AppActions>;

export function createAppStore(init: Partial<L.AppState> = {}): AppStore {
  return createStore<L.AppState & AppActions>()((set, get) => {
    const apply = (fn: (s: L.AppState) => L.AppState) => set(s => fn(s));
    return {
      ...L.initialAppState(), ...init,
      setScreen: screen => set({ screen }),
      setMode: mode => set({ mode }),
      setTask: task => apply(s => L.setTask(s, task)),
      endTask: () => apply(L.endTask),
      startPresenting: (p, i, img, src) => apply(s => L.startPresenting(s, p, i, img, src)),
      setPresenting: p => apply(s => L.setPresenting(s, p)),
      presentGo: (i, img) => apply(s => L.presentGo(s, i, img)),
      presentImage: img => apply(s => L.presentImage(s, img)),
      stopPresenting: () => apply(L.stopPresenting),
      setFilter: filter => set({ filter }),
      select: patch => apply(s => L.select(s, patch)),
      clearSelection: () => set({ selection: L.EMPTY_SELECTION }),
      setCards: cards => set({ cards }),
      updateCards: fn => set(s => { const cards = fn(s.cards); return cards === s.cards ? s : { cards }; }),
      setHover: hover => apply(s => L.setHover(s, hover)),
      clearHover: source => apply(s => L.clearHover(s, source)),
      setWrite: write => set({ write }),
      resetForMapSwitch: () => apply(L.resetForMapSwitch),
      requestLeave: (next, guard) => (get().task.kind === 'none' ? (next(), Promise.resolve(true)) : L.requestLeave(next, guard)),
    };
  });
}

export const appStore: AppStore = createAppStore();
export function useApp<T>(selector: (s: L.AppState & AppActions) => T, store: AppStore = appStore): T {
  return useStore(store, selector);
}
