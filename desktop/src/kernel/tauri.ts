// P0-T6 / G-14: the only new-code file that may import @tauri-apps/*.
// Delegates to the legacy commands module so both UIs share one invoke layer (incl. preview cache and import lock).
import { convertFileSrc, invoke } from '@tauri-apps/api/core';
import { open, save } from '@tauri-apps/plugin-dialog';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { getVersion } from '@tauri-apps/api/app';
import { listen } from '@tauri-apps/api/event';
import type { UpdateCheck } from '../../src-tauri/bindings/UpdateCheck';
import type { UpdateProgress } from '../../src-tauri/bindings/UpdateProgress';
import * as commands from '../commands';
import type { CreateRecipesInput } from '../../src-tauri/bindings/CreateRecipesInput';
import type { MutationResult } from '../../src-tauri/bindings/MutationResult';
import type { DeleteTagInput } from '../../src-tauri/bindings/DeleteTagInput';
import type { PreviewDeleteTagInput } from '../../src-tauri/bindings/PreviewDeleteTagInput';
import type { DeleteTagPreview } from '../../src-tauri/bindings/DeleteTagPreview';
import type { Kernel } from './client';

export const tauriKernel: Kernel = {
  ...commands,
  readImage: async ({ hash, ext, w, h, bytes }) =>
    convertFileSrc([hash, ext, w, h, bytes].join('.'), 'cs2image'),
  mapTools: mapId => invoke('map_tools', { mapId }),
  saveMapTools: input => invoke('save_map_tools', { input }),
  openMapNoteVideo: (mapId, noteId, expectedRevision) => invoke('open_map_note_video', { mapId, noteId, expectedRevision }),
  previewDeleteTag: (input: PreviewDeleteTagInput) => invoke<DeleteTagPreview>('preview_delete_tag', { input }),
  deleteTag: (input: DeleteTagInput) => invoke<MutationResult>('delete_tag', { input }),
  createRecipes: (input: CreateRecipesInput) => invoke<MutationResult>('create_recipes', { input }),
  chooseFiles: async (kind, multiple) => {
    const filters = kind === 'image'
      ? [{ name: '图片', extensions: ['png', 'jpg', 'jpeg', 'webp'] }]
      : kind === 'backup' ? [{ name: '备份', extensions: ['cs2backup', 'cs2', 'json'] }]
      : [{ name: '视频', extensions: ['mp4', 'm4v', 'mov', 'mkv', 'webm', 'avi', 'mpeg', 'mpg'] }];
    const picked = await open({ multiple, filters });
    return Array.isArray(picked) ? picked : picked ? [picked] : [];
  },
  chooseFolder: async () => {
    const picked = await open({ directory: true, multiple: false });
    return typeof picked === 'string' ? picked : '';
  },
  chooseSaveFile: async defaultName => (await save({ defaultPath: defaultName, filters: [{ name: '备份', extensions: ['cs2backup'] }] })) ?? '',
  createStartupLibrary: input => invoke('create_startup_library', { input }),
  restoreStartupLibrary: input => invoke('restore_startup_library', { input }),
  openExternalUrl: (url: string) => invoke<void>('open_external_url', { url }),
  appVersion: () => getVersion(),
  checkUpdate: token => invoke<UpdateCheck>('update_check', { token: token || null }),
  installUpdate: (version, token) => invoke<void>('update_install', { input: { version }, token: token || null }),
  onUpdateProgress: cb => {
    let off: (() => void) | null = null, gone = false;
    void listen<UpdateProgress>('update-progress', event => cb(event.payload)).then(un => { if (gone) un(); else off = un; });
    return () => { gone = true; off?.(); };
  },
  // H-2: needs core:window:allow-destroy (and the close-requested event) in the host capabilities.
  onCloseRequested: handler => {
    const win = getCurrentWindow();
    let off: (() => void) | null = null, gone = false;
    void win.onCloseRequested(async event => {
      event.preventDefault();
      let ok = true;
      try { ok = await handler(); } catch { ok = true; }
      if (ok) await win.destroy();
    }).then(un => { if (gone) un(); else off = un; });
    return () => { gone = true; off?.(); };
  },
};
