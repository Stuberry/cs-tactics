// Base-image choice for the maps section: host picker, else an <input type="file"> (browser preview). Original bytes / path go
// to the kernel unchanged (docs/kernel-image-import.md: never re-encode in a canvas).
import { useRef, useState, type ReactNode } from 'react';
import type { Kernel } from '../../kernel/client';
import type { MediaRef } from '../../../src-tauri/bindings/MediaRef';
import type { ImageSource } from '../attachmentSession';
import { runWrite } from '../../kernel/writeLock';
import { toast } from '../../ui';
import { zh } from '../../text/zh';
import { errorText } from './useLibraryData';

export function useImagePick(kernel: Kernel): { pick: () => Promise<MediaRef | null>; busy: boolean; input: ReactNode } {
  const ref = useRef<HTMLInputElement>(null);
  const waiting = useRef<((m: MediaRef | null) => void) | null>(null);
  const [busy, setBusy] = useState(false);
  const importOne = async (source: ImageSource): Promise<MediaRef | null> => {
    setBusy(true);
    try {
      const [r] = await runWrite(() => kernel.importImages([{ clientId: 'map-base', source }]));
      if (r?.media) return r.media;
      toast(`${zh.library.maps.imageFailed}：${r?.error ? errorText(r.error) : ''}`, 'error');
      return null;
    } catch (e) { toast(`${zh.library.maps.imageFailed}：${errorText(e)}`, 'error'); return null; }
    finally { setBusy(false); }
  };
  const pick = async () => {
    const paths = await kernel.chooseFiles('image', false).catch(() => null);
    if (paths === null) {
      return new Promise<MediaRef | null>(resolve => { waiting.current = resolve; ref.current?.click(); });
    }
    return paths[0] ? importOne({ kind: 'path', path: paths[0] }) : null;
  };
  const input = (
    <input ref={ref} type="file" accept="image/png,image/jpeg,image/webp" hidden data-testid="map-base-file"
      onChange={e => {
        const file = e.currentTarget.files?.[0]; e.currentTarget.value = '';
        const done = waiting.current; waiting.current = null;
        if (!file) { done?.(null); return; }
        void importOne({ kind: 'blob', blob: file }).then(m => done?.(m));
      }} />
  );
  return { pick, busy, input };
}
