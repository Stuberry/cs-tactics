// P0-T11 pure hotkey matching (no DOM) so Node can test it.
export type HotkeyScope = 'global' | 'map' | 'card' | 'editor' | 'present' | 'dialog';

export interface Hotkey {
  readonly id: string;
  /** e.g. "Ctrl+S", "Escape", "?", "Shift+ArrowLeft". Several entries = alternatives. */
  readonly keys: readonly string[];
  readonly scope: HotkeyScope;
  readonly when?: () => boolean;
  readonly run: () => void;
  /** Text key for the shortcut panel (G-22). */
  readonly label: string;
}

export interface KeyEventLike {
  readonly key: string;
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
  readonly altKey: boolean;
  readonly shiftKey: boolean;
  readonly isComposing?: boolean;
  readonly keyCode?: number;
  /** True when focus is in input / textarea / contenteditable. */
  readonly inEditable: boolean;
}

export interface Chord { readonly key: string; readonly ctrl: boolean; readonly alt: boolean; readonly shift: boolean }

const ALIASES: Record<string, string> = { esc: 'escape', del: 'delete', space: ' ', spacebar: ' ', left: 'arrowleft', right: 'arrowright', up: 'arrowup', down: 'arrowdown' };
const normKey = (k: string) => { const l = k.toLowerCase(); return ALIASES[l] ?? l; };

export function parseChord(spec: string): Chord {
  const parts = spec === '+' ? ['+'] : spec.split('+').map(p => p.trim()).filter(Boolean);
  let ctrl = false, alt = false, shift = false, key = '';
  for (const p of parts) {
    const l = p.toLowerCase();
    if (l === 'ctrl' || l === 'cmd' || l === 'mod' || l === 'meta' || l === 'control') ctrl = true;
    else if (l === 'alt' || l === 'option') alt = true;
    else if (l === 'shift') shift = true;
    else key = normKey(p);
  }
  return { key, ctrl, alt, shift };
}

/** Non-letter printable characters (like "?") already encode Shift, so Shift is not compared for them. */
const shiftImplicit = (key: string) => key.length === 1 && !/[a-z0-9]/.test(key);

export function matchChord(chord: Chord, e: KeyEventLike, isMac: boolean): boolean {
  const ctrl = e.ctrlKey || (isMac && e.metaKey);
  if (!isMac && e.metaKey) return false;
  if (ctrl !== chord.ctrl || e.altKey !== chord.alt) return false;
  if (!shiftImplicit(chord.key) && e.shiftKey !== chord.shift) return false;
  return normKey(e.key) === chord.key;
}

export const isComposing = (e: KeyEventLike) => e.isComposing === true || e.keyCode === 229;

/** In editable fields only Escape and Ctrl combos may fire. */
export function allowedInEditable(chord: Chord): boolean {
  return chord.key === 'escape' || chord.ctrl;
}

/** Scopes searched top-down; the topmost dialog masks everything below it. `global` is always at the bottom. */
export function activeScopes(stack: readonly HotkeyScope[]): HotkeyScope[] {
  const full: HotkeyScope[] = ['global', ...stack.filter(s => s !== 'global')];
  const top = full.lastIndexOf('dialog');
  return (top >= 0 ? full.slice(top) : full).reverse();
}

export function findHotkey(hotkeys: readonly Hotkey[], stack: readonly HotkeyScope[], e: KeyEventLike, isMac: boolean): Hotkey | null {
  if (isComposing(e)) return null;
  for (const scope of activeScopes(stack)) {
    for (const h of hotkeys) {
      if (h.scope !== scope) continue;
      const hit = h.keys.map(parseChord).find(c => matchChord(c, e, isMac) && (!e.inEditable || allowedInEditable(c)));
      if (hit && (!h.when || h.when())) return h;
    }
  }
  return null;
}
