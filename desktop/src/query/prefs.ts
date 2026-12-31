// P0-T8 preferences: device-level (localStorage, `cs2tb:` prefix) and library-level (kernel, versioned).
import type { Kernel } from '../kernel/client';
import type { LibraryPreferences } from '../../src-tauri/bindings/LibraryPreferences';
import type { VersionedPreferences } from '../../src-tauri/bindings/VersionedPreferences';

export const PREFIX = 'cs2tb:';
export interface StorageLike { getItem(k: string): string | null; setItem(k: string, v: string): void; removeItem(k: string): void }

export type Theme = 'light' | 'dark' | 'system';
export type AppModePref = 'author' | 'present';
export interface Viewport { cx: number; cy: number; scale: number }
/** Map notes: which canvas layers this machine shows, which one is being drawn on, and folded rows. */
export interface LayerView { hidden: string[]; active: string | null; collapsed: string[] }
/** Id used in `LayerView.hidden` for the map's base canvas. */
export const BASE_LAYER = '';

const defaultStorage = (): StorageLike | null => { try { return globalThis.localStorage ?? null; } catch { return null; } };

/** Stable short hash of a library path; device keys tied to content must carry it. */
export function libraryKey(path: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < path.length; i++) { h ^= path.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return (h >>> 0).toString(16).padStart(8, '0');
}

const isFiniteNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

export function createDevicePrefs(storage: StorageLike | null = defaultStorage()) {
  const read = <T>(key: string, check: (v: unknown) => v is T): T | null => {
    try {
      const raw = storage?.getItem(PREFIX + key);
      if (raw == null) return null;
      const v: unknown = JSON.parse(raw);
      return check(v) ? v : null;
    } catch { return null; }
  };
  const write = (key: string, value: unknown): boolean => {
    try { if (!storage) return false; if (value === null) storage.removeItem(PREFIX + key); else storage.setItem(PREFIX + key, JSON.stringify(value)); return true; } catch { return false; }
  };
  const oneOf = <T extends string>(...xs: T[]) => (v: unknown): v is T => typeof v === 'string' && (xs as string[]).includes(v);
  const isString = (v: unknown): v is string => typeof v === 'string';
  const isBool = (v: unknown): v is boolean => typeof v === 'boolean';
  const isViewport = (v: unknown): v is Viewport => typeof v === 'object' && v !== null
    && isFiniteNum((v as Viewport).cx) && isFiniteNum((v as Viewport).cy) && isFiniteNum((v as Viewport).scale) && (v as Viewport).scale > 0;
  const vpKey = (lib: string, mapId: string) => `viewport:${lib}:${mapId}`;
  const strings = (v: unknown): v is string[] => Array.isArray(v) && v.every(isString) && v.length <= 1024;
  const isLayerView = (v: unknown): v is LayerView => typeof v === 'object' && v !== null
    && strings((v as LayerView).hidden) && strings((v as LayerView).collapsed) && ((v as LayerView).active === null || isString((v as LayerView).active));
  return {
    theme: () => read('theme', oneOf<Theme>('light', 'dark', 'system')),
    setTheme: (v: Theme | null) => write('theme', v),
    listCollapsed: () => read('listCollapsed', isBool),
    setListCollapsed: (v: boolean | null) => write('listCollapsed', v),
    toolRailCollapsed: () => read('toolRailCollapsed', isBool),
    setToolRailCollapsed: (v: boolean | null) => write('toolRailCollapsed', v),
    /** Map notes: how the canvas inserts lineup references. */
    lineupRefMode: () => read('lineupRefMode', oneOf<'nearest' | 'library'>('nearest', 'library')),
    setLineupRefMode: (v: 'nearest' | 'library' | null) => write('lineupRefMode', v),
    listSort: () => read('listSort', isString),
    setListSort: (v: string | null) => write('listSort', v),
    mode: () => read('mode', oneOf<AppModePref>('author', 'present')),
    setMode: (v: AppModePref | null) => write('mode', v),
    /** P2-T4 rule 8: how many times the point-card hint line has been shown. */
    cardHintViews: () => read('cardHintViews', isFiniteNum) ?? 0,
    setCardHintViews: (n: number) => write('cardHintViews', n),
    viewport: (lib: string, mapId: string) => read(vpKey(lib, mapId), isViewport),
    layerView: (lib: string, mapId: string) => read(`layers:${lib}:${mapId}`, isLayerView),
    setLayerView: (lib: string, mapId: string, v: LayerView | null) => write(`layers:${lib}:${mapId}`, v),
    setViewport: (lib: string, mapId: string, v: Viewport | null) => write(vpKey(lib, mapId), v),
  };
}
export type DevicePrefs = ReturnType<typeof createDevicePrefs>;

export const groupCollapsedKey = (groupId: string) => `desktop:group:${groupId}`;

export function setGroupCollapsed(p: LibraryPreferences, groupId: string, collapsed: boolean): LibraryPreferences {
  const key = groupCollapsedKey(groupId);
  const rest = p.collapsed.filter(k => k !== key);
  return { ...p, collapsed: collapsed ? [...rest, key] : rest };
}

const isConflict = (e: unknown) => typeof e === 'object' && e !== null && (e as { code?: unknown }).code === 'CONFLICT';

export type SavePrefsOutcome = { ok: true; value: VersionedPreferences } | { ok: false; reason: 'conflict' | 'error'; error: unknown };

/** Read, apply `change`, save; on CONFLICT re-read and re-apply once. A second conflict gives up. */
export async function updateLibraryPreferences(
  kernel: Pick<Kernel, 'libraryPreferences' | 'saveLibraryPreferences'>,
  change: (p: LibraryPreferences) => LibraryPreferences,
  known?: VersionedPreferences,
): Promise<SavePrefsOutcome> {
  try {
    let base = known ?? await kernel.libraryPreferences();
    for (let attempt = 0; ; attempt++) {
      try {
        return { ok: true, value: await kernel.saveLibraryPreferences({ expectedRevision: base.revision, preferences: change(base.preferences) }) };
      } catch (e) {
        if (!isConflict(e)) return { ok: false, reason: 'error', error: e };
        if (attempt >= 1) return { ok: false, reason: 'conflict', error: e };
        base = await kernel.libraryPreferences();
      }
    }
  } catch (e) {
    return { ok: false, reason: isConflict(e) ? 'conflict' : 'error', error: e };
  }
}
