// P6-T1: library page navigation is app state (no router). The screen switch itself lives in the app store.
import { createStore } from 'zustand/vanilla';
import { useStore } from 'zustand';
import { appStore } from '../app';
import type { LibrarySection } from './logic';

/** P6-T2 points: a row click returns to the workspace focused on that point. */
/** `locate`: the point has no coordinates and the workspace should open its location editing for it (P6-T2 "去地图上定位"). */
export type PendingFocus = { mapId: string; pointId: string; locate?: boolean };
interface LibraryNav { section: LibrarySection; pendingFocus: PendingFocus | null }

export const libraryNav = createStore<LibraryNav>()(() => ({ section: 'library', pendingFocus: null }));
export const useLibraryNav = <T,>(sel: (s: LibraryNav) => T) => useStore(libraryNav, sel);

export function openLibraryPage(section?: LibrarySection): void {
  if (section) libraryNav.setState({ section });
  appStore.getState().setScreen('library');
}
export const setLibrarySection = (section: LibrarySection) => libraryNav.setState({ section });
export function backToWorkspace(focus: PendingFocus | null = null): void {
  libraryNav.setState({ pendingFocus: focus });
  appStore.getState().setScreen('workspace');
}
/** Read once by the workspace after it boots. */
export function takePendingFocus(): PendingFocus | null {
  const f = libraryNav.getState().pendingFocus;
  if (f) libraryNav.setState({ pendingFocus: null });
  return f;
}
export const peekPendingFocus = () => libraryNav.getState().pendingFocus;
