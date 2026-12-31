import type { Kernel } from './client';
export type { Kernel } from './client';

declare global { interface Window { __TAURI_INTERNALS__?: unknown } }

let shared: Promise<Kernel> | null = null;
/** Share the native client across this page. */
export function getKernel(): Promise<Kernel> {
  if (!shared) {
    shared = createKernel();
    shared.catch(() => { shared = null; });
  }
  return shared;
}

async function createKernel(): Promise<Kernel> {
  if (typeof window !== 'undefined' && window.__TAURI_INTERNALS__) return (await import('./tauri')).tauriKernel;
  throw new Error('请在桌面应用中打开');
}
