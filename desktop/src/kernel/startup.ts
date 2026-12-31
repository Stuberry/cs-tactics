import { getKernel, type Kernel } from './index';

// One-shot, page-local reads. Start the bridge and SQLite alongside the UI
// bundle. A retry after consumption always reads the current library.
let status: ReturnType<Kernel['startupStatus']> | undefined;
let maps: ReturnType<Kernel['libraryState']> | undefined;

export function warmStartup() {
  if (!window.__TAURI_INTERNALS__ || status) return;
  const pending = getKernel().then(k => k.startupStatus().then(s => {
    if (s.ready) {
      maps = k.libraryState(null, null);
      void maps.catch(() => {}); // The workspace handles the error on consumption.
    }
    return s;
  }));
  status = pending;
  void pending.catch(() => { if (status === pending) status = undefined; });
}

export function startupStatus(kernel: Kernel) {
  const current = status;
  status = undefined;
  return current ?? kernel.startupStatus();
}

export function startupMaps(kernel: Kernel) {
  const current = maps;
  maps = undefined;
  return current ?? kernel.libraryState(null, null);
}
