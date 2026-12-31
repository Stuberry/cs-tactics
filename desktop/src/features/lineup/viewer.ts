// P2-T6 viewer state: one full-window viewer at a time, opened from any card.
import { createStore } from 'zustand/vanilla';
import type { Kind, MediaRef } from '../../model';

export interface ViewerImage { readonly media: MediaRef; readonly name: string }
export type ViewerState =
  | { readonly open: false }
  | { readonly open: true; readonly images: readonly ViewerImage[]; readonly index: number; readonly kind: Kind; readonly onClose?: ((index: number) => void) | undefined };

export const viewerStore = createStore<ViewerState>()(() => ({ open: false }));

export function openViewer(images: readonly ViewerImage[], index: number, kind: Kind, onClose?: (index: number) => void) {
  if (!images.length) return;
  viewerStore.setState({ open: true, images, index: Math.min(Math.max(0, index), images.length - 1), kind, onClose }, true);
}
export function closeViewer(index: number) {
  const s = viewerStore.getState();
  viewerStore.setState({ open: false }, true);
  if (s.open) s.onClose?.(index);
}
