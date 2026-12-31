// P0-T11 hotkey registry + scope stack + DOM listener. Matching lives in hotkeys.logic.ts.
import { findHotkey, type Hotkey, type HotkeyScope, type KeyEventLike } from './hotkeys.logic';

export * from './hotkeys.logic';

export function createHotkeyRegistry(opts: { isMac?: boolean } = {}) {
  const isMac = opts.isMac ?? detectMac();
  let hotkeys: Hotkey[] = [];
  const stack: { id: number; scope: HotkeyScope }[] = [];
  let nextId = 0;
  const listeners = new Set<() => void>();
  const emit = () => listeners.forEach(l => l());
  return {
    isMac,
    register(h: Hotkey): () => void {
      hotkeys = [...hotkeys.filter(x => x.id !== h.id), h]; emit();
      return () => { hotkeys = hotkeys.filter(x => x !== h); emit(); };
    },
    /** Push a scope; the returned function removes exactly that entry. */
    pushScope(scope: HotkeyScope): () => void {
      const id = ++nextId; stack.push({ id, scope });
      return () => { const i = stack.findIndex(s => s.id === id); if (i >= 0) stack.splice(i, 1); };
    },
    scopes: (): HotkeyScope[] => stack.map(s => s.scope),
    /** Data source for the shortcut panel. */
    list: (): readonly Hotkey[] => hotkeys,
    subscribe(fn: () => void) { listeners.add(fn); return () => { listeners.delete(fn); }; },
    /** Returns the hotkey that ran, if any. */
    handle(e: KeyEventLike): Hotkey | null {
      const h = findHotkey(hotkeys, stack.map(s => s.scope), e, isMac);
      if (h) h.run();
      return h;
    },
  };
}
export type HotkeyRegistry = ReturnType<typeof createHotkeyRegistry>;

function detectMac(): boolean {
  try { return typeof navigator !== 'undefined' && /mac|iphone|ipad/i.test(navigator.platform || navigator.userAgent); } catch { return false; }
}

export function isEditableTarget(t: EventTarget | null): boolean {
  if (typeof Element === 'undefined' || !(t instanceof Element)) return false;
  const el = t as HTMLElement;
  return el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable || !!el.closest('[contenteditable=""],[contenteditable="true"]');
}

/** Attach to window (or another target); returns a detach function. */
export function attachHotkeys(registry: HotkeyRegistry, target: Pick<Window, 'addEventListener' | 'removeEventListener'> = window): () => void {
  const onKey = (ev: KeyboardEvent) => {
    const hit = registry.handle({ key: ev.key, ctrlKey: ev.ctrlKey, metaKey: ev.metaKey, altKey: ev.altKey, shiftKey: ev.shiftKey, isComposing: ev.isComposing, keyCode: ev.keyCode, inEditable: isEditableTarget(ev.target) });
    if (hit) ev.preventDefault();
  };
  target.addEventListener('keydown', onKey as EventListener);
  return () => target.removeEventListener('keydown', onKey as EventListener);
}
