// P0-T5 Combobox state machine (first-version rules D1–D8). Pure: no React, runnable in Node.

export interface ComboState {
  open: boolean;
  inputText: string;
  /** Text the list is narrowed by; frozen during IME composition so filtering is not a side effect of composing. */
  query: string;
  activeIndex: number;
  hoverIndex: number;
  composing: boolean;
  options: readonly string[];
  strict: boolean;
}

export type ComboEvent =
  | { type: 'focus' }
  | { type: 'input'; text: string }
  | { type: 'compositionStart' }
  | { type: 'compositionEnd'; text: string }
  | { type: 'arrow'; dir: 'down' | 'up' }
  | { type: 'enter' }
  | { type: 'hover'; index: number }
  | { type: 'click'; index: number }
  | { type: 'tab' }
  | { type: 'blur'; toList: boolean }
  | { type: 'escape' }
  | { type: 'clear' }
  | { type: 'dismiss' }
  | { type: 'sync'; text: string }
  | { type: 'setOptions'; options: readonly string[]; strict?: boolean };

export interface ComboCommit { value: string; advance: boolean }

export interface ComboResult {
  state: ComboState;
  commit: ComboCommit | null;
  /** True when the component must preventDefault + stopPropagation (e.g. Esc closing the list). */
  handled: boolean;
  /** Keep focus in the input after the event (clear button). */
  keepFocus: boolean;
  /** The active item changed and should be scrolled into view. */
  scrollToActive: boolean;
}

export function comboInit(options: readonly string[] = [], strict = false, inputText = ''): ComboState {
  return { open: false, inputText, query: inputText, activeIndex: -1, hoverIndex: -1, composing: false, options, strict };
}

const norm = (s: string) => s.trim().toLowerCase();

export function comboFilter(options: readonly string[], query: string): string[] {
  const q = norm(query);
  return q === '' ? [...options] : options.filter(o => o.toLowerCase().includes(q));
}

export function comboVisible(state: ComboState): string[] {
  return comboFilter(state.options, state.query);
}

const result = (state: ComboState, extra: Partial<Omit<ComboResult, 'state'>> = {}): ComboResult =>
  ({ state, commit: null, handled: false, keepFocus: false, scrollToActive: false, ...extra });

function closed(s: ComboState, inputText: string): ComboState {
  return { ...s, open: false, inputText, query: inputText, activeIndex: -1, hoverIndex: -1 };
}

/** Commit the typed text. Strict mode only accepts an existing option (case-insensitive exact match); empty means clear. */
function commitTyped(s: ComboState, advance: boolean): ComboResult {
  const text = s.inputText.trim();
  if (s.strict && text !== '') {
    const match = s.options.find(o => norm(o) === norm(text));
    if (match === undefined) return result(closed(s, s.inputText), advance ? { handled: true } : {});
    return result(closed(s, match), { commit: { value: match, advance }, handled: advance });
  }
  return result(closed(s, text), { commit: { value: text, advance }, handled: advance });
}

export function comboReduce(s: ComboState, e: ComboEvent): ComboResult {
  switch (e.type) {
    case 'focus':
      return result({ ...s, open: true, activeIndex: -1 });
    case 'input':
      if (s.composing) return result({ ...s, inputText: e.text });
      return result({ ...s, inputText: e.text, query: e.text, open: true, activeIndex: -1 });
    case 'compositionStart':
      return result({ ...s, composing: true });
    case 'compositionEnd':
      return result({ ...s, composing: false, inputText: e.text, query: e.text, open: true, activeIndex: -1 });
    case 'arrow': {
      if (s.composing) return result(s);
      const n = comboVisible(s).length;
      if (n === 0) return result({ ...s, open: true, activeIndex: -1 }, { handled: true });
      const cur = s.activeIndex;
      const next = e.dir === 'down' ? (cur < 0 || cur >= n - 1 ? 0 : cur + 1) : (cur <= 0 ? n - 1 : cur - 1);
      return result({ ...s, open: true, activeIndex: next }, { handled: true, scrollToActive: true });
    }
    case 'enter': {
      if (s.composing) return result(s);
      const list = comboVisible(s);
      const picked = s.open && s.activeIndex >= 0 ? list[s.activeIndex] : undefined;
      if (picked !== undefined) return result(closed(s, picked), { commit: { value: picked, advance: true }, handled: true });
      return commitTyped(s, true);
    }
    case 'hover':
      return result({ ...s, hoverIndex: e.index });
    case 'click': {
      const picked = comboVisible(s)[e.index];
      if (picked === undefined) return result(s);
      return result(closed(s, picked), { commit: { value: picked, advance: true } });
    }
    case 'tab':
      return commitTyped(s, false);
    case 'blur':
      if (e.toList) return result(s);
      return commitTyped({ ...s, composing: false }, false);
    case 'escape':
      if (s.composing) return result(s);
      if (!s.open) return result(s);
      return result({ ...s, open: false, activeIndex: -1, hoverIndex: -1 }, { handled: true });
    case 'clear':
      return result({ ...closed(s, ''), open: false }, { commit: { value: '', advance: false }, keepFocus: true });
    case 'dismiss':
      return s.open ? result({ ...s, open: false, activeIndex: -1, hoverIndex: -1 }) : result(s);
    case 'sync':
      return result({ ...s, inputText: e.text, query: e.text, activeIndex: -1, hoverIndex: -1 });
    case 'setOptions':
      return result({ ...s, options: e.options, strict: e.strict ?? s.strict, activeIndex: -1, hoverIndex: -1 });
  }
}
