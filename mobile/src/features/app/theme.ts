// P0-T2 theme start-up: localStorage `cs2tb:theme` > system prefers-color-scheme > light.
// Applied as data-theme on <html>. Kind colours are fixed (soft palette, tokens.css).
import { createDevicePrefs, type Theme } from '../../query/prefs';

export type ResolvedTheme = 'light' | 'dark';

const prefs = () => createDevicePrefs();
const root = () => (typeof document !== 'undefined' ? document.documentElement : null);
const systemDark = (): boolean => {
  try { return typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-color-scheme: dark)').matches; } catch { return false; }
};

export function resolveTheme(stored: Theme | null, prefersDark: boolean): ResolvedTheme {
  if (stored === 'light' || stored === 'dark') return stored;
  return prefersDark ? 'dark' : 'light';
}

export function currentTheme(): ResolvedTheme { return resolveTheme(prefs().theme(), systemDark()); }

function apply(): void {
  const el = root();
  if (!el) return;
  el.dataset.theme = currentTheme();
}

let started = false;
/** Call once at start-up (new / gallery UIs). Follows system changes while no explicit theme is stored. */
export function initTheme(): void {
  apply();
  if (started) return;
  started = true;
  try { window.matchMedia?.('(prefers-color-scheme: dark)').addEventListener('change', apply); } catch { /* no matchMedia */ }
}

let switchTimer: ReturnType<typeof setTimeout> | null = null;
/** P5-T4: an explicit switch writes the device preference and gives the root a 200ms colour transition, removed afterwards. */
export function setTheme(theme: Theme): void {
  prefs().setTheme(theme);
  const el = root();
  if (el) {
    el.dataset.themeSwitching = '';
    if (switchTimer) clearTimeout(switchTimer);
    switchTimer = setTimeout(() => { delete el.dataset.themeSwitching; switchTimer = null; }, 200);
  }
  apply();
}
