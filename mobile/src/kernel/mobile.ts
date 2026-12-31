// Keep the Android bridge behind the kernel boundary and out of web startup.
import type { ImportProgress } from './tauri';
export type { ImportProgress };

export async function importMobileBackup(onProgress: (value: ImportProgress) => void) {
  return (await import('./tauri')).importMobileBackup(onProgress);
}

export async function cancelMobileImport() {
  return (await import('./tauri')).cancelMobileImport();
}
