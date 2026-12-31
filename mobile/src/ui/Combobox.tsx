import { useEffect, useLayoutEffect, useRef, useState, type Ref } from 'react';
import { createPortal } from 'react-dom';
import { comboInit, comboReduce, comboVisible, type ComboCommit, type ComboEvent, type ComboResult, type ComboState } from './comboboxLogic';
import { Icon } from './Icon';
import { zh } from '../text/zh';
import './Combobox.css';

export interface ComboboxProps {
  options: readonly string[];
  value: string;
  /** The only outward channel (P0-T5): nothing is emitted while typing. */
  onCommit: (value: string, info: { advance: boolean }) => void;
  strict?: boolean | undefined;
  placeholder?: string | undefined;
  clearable?: boolean | undefined;
  /** Reset to empty after each commit (used by ComboboxList). */
  clearOnCommit?: boolean | undefined;
  disabled?: boolean | undefined;
  ariaLabel?: string | undefined;
  inputRef?: Ref<HTMLInputElement> | undefined;
  noMatchText?: string | undefined;
}

const ROW = 28, MAX_ROWS = 8, MIN_W = 200, FLIP = 160;

interface Box { left: number; top: number; width: number; above: boolean; bottom: number }

export function Combobox({ options, value, onCommit, strict = false, placeholder, clearable = false, clearOnCommit = false, disabled, ariaLabel, inputRef, noMatchText }: ComboboxProps) {
  // State lives in a ref so each event's effects (commit, preventDefault) come from the same reduction that produced the state.
  const stateRef = useRef<ComboState | null>(null);
  if (stateRef.current === null) stateRef.current = comboInit(options, strict, value);
  const [state, setState] = useState<ComboState>(stateRef.current);
  const run = (e: ComboEvent): ComboResult => {
    const r = comboReduce(stateRef.current ?? state, e);
    stateRef.current = r.state;
    setState(r.state);
    return r;
  };
  const dispatch = (e: ComboEvent) => { run(e); };
  const input = useRef<HTMLInputElement | null>(null);
  const list = useRef<HTMLUListElement>(null);
  const toList = useRef(false);
  const [box, setBox] = useState<Box | null>(null);
  const listId = useRef(`combo-${Math.random().toString(36).slice(2)}`).current;

  // Keyed by content: callers often pass a fresh array every render.
  useEffect(() => { dispatch({ type: 'setOptions', options, strict }); }, [options.join('\u0000'), strict]);
  useEffect(() => { dispatch({ type: 'sync', text: value }); }, [value]);

  const send = (e: ComboEvent, ev?: { preventDefault(): void; stopPropagation(): void }) => {
    const r = run(e);
    if (r.handled && ev) { ev.preventDefault(); ev.stopPropagation(); }
    if (r.commit) emit(r.commit);
    if (r.keepFocus) input.current?.focus();
    if (r.scrollToActive) requestAnimationFrame(() => list.current?.querySelector('[data-active]')?.scrollIntoView({ block: 'nearest' }));
  };
  const emit = (c: ComboCommit) => {
    onCommit(c.value, { advance: c.advance });
    if (clearOnCommit) dispatch({ type: 'sync', text: '' });
  };

  // Resize or any ancestor scroll closes the list.
  useEffect(() => {
    if (!state.open) return;
    const close = (e: Event) => { if (e.target instanceof Node && list.current?.contains(e.target)) return; dispatch({ type: 'dismiss' }); };
    window.addEventListener('resize', close);
    window.addEventListener('scroll', close, true);
    return () => { window.removeEventListener('resize', close); window.removeEventListener('scroll', close, true); };
  }, [state.open]);

  const visible = comboVisible(state);
  useLayoutEffect(() => {
    if (!state.open || !input.current) { setBox(null); return; }
    const r = (input.current.parentElement ?? input.current).getBoundingClientRect();
    const below = window.innerHeight - r.bottom;
    setBox({ left: r.left, top: r.bottom + 4, width: Math.max(MIN_W, r.width), above: below < FLIP, bottom: window.innerHeight - r.top + 4 });
  }, [state.open, visible.length]);

  const setInput = (el: HTMLInputElement | null) => {
    input.current = el;
    if (typeof inputRef === 'function') inputRef(el);
    else if (inputRef) (inputRef as { current: HTMLInputElement | null }).current = el;
  };

  const emptyText = noMatchText ?? (strict ? zh.ui.comboNoMatchStrict : zh.ui.comboNoMatch);
  return (
    <div className="combobox" data-open={state.open || undefined} data-disabled={disabled || undefined}>
      <input
        ref={setInput}
        className="combobox-input"
        role="combobox"
        aria-label={ariaLabel}
        aria-expanded={state.open}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={state.activeIndex >= 0 ? `${listId}-${state.activeIndex}` : undefined}
        placeholder={placeholder}
        disabled={disabled}
        value={state.inputText}
        onFocus={() => send({ type: 'focus' })}
        onChange={e => send({ type: 'input', text: e.currentTarget.value })}
        onCompositionStart={() => send({ type: 'compositionStart' })}
        onCompositionEnd={e => send({ type: 'compositionEnd', text: e.currentTarget.value })}
        onBlur={() => { const t = toList.current; toList.current = false; send({ type: 'blur', toList: t }); }}
        onKeyDown={e => {
          if (e.nativeEvent.isComposing || state.composing) return;
          if (e.key === 'ArrowDown') send({ type: 'arrow', dir: 'down' }, e);
          else if (e.key === 'ArrowUp') send({ type: 'arrow', dir: 'up' }, e);
          else if (e.key === 'Enter') send({ type: 'enter' }, e);
          else if (e.key === 'Escape') send({ type: 'escape' }, e);
          else if (e.key === 'Tab') send({ type: 'tab' });
        }}
      />
      {clearable && state.inputText !== '' && !disabled && (
        <button type="button" className="combobox-clear" aria-label={zh.ui.clear} tabIndex={-1}
          onMouseDown={e => e.preventDefault()} onClick={() => send({ type: 'clear' })}>
          <Icon name="close" size={14} />
        </button>
      )}
      <Icon name="chevronDown" size={14} className="combobox-caret" />
      {state.open && box && createPortal(
        <ul
          ref={list}
          id={listId}
          role="listbox"
          className="combobox-list"
          data-floating=""
          style={{ left: box.left, width: box.width, maxHeight: ROW * MAX_ROWS + 8, ...(box.above ? { bottom: box.bottom } : { top: box.top }) }}
          onMouseDown={e => { e.preventDefault(); toList.current = true; }}
          onMouseUp={() => { toList.current = false; }}
          onMouseLeave={() => send({ type: 'hover', index: -1 })}
        >
          {visible.length === 0
            ? <li className="combobox-empty" aria-disabled="true">{emptyText}</li>
            : visible.map((o, i) => (
              <li key={o} id={`${listId}-${i}`} role="option" aria-selected={i === state.activeIndex} className="combobox-option"
                data-active={i === state.activeIndex || undefined} data-hover={i === state.hoverIndex || undefined}
                onMouseEnter={() => send({ type: 'hover', index: i })} onClick={() => send({ type: 'click', index: i })}>{o}</li>
            ))}
        </ul>,
        document.body,
      )}
    </div>
  );
}
