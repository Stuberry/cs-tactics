import { useLayoutEffect, useRef, type KeyboardEvent, type ReactNode } from 'react';
import './Segmented.css';

export interface SegmentedOption { value: string; label: ReactNode; ariaLabel?: string | undefined }

interface Common { options: readonly SegmentedOption[]; label?: string | undefined; size?: 'sm' | 'md' | undefined; disabled?: boolean | undefined }
export type SegmentedProps =
  | (Common & { mode?: 'single'; value: string; onChange: (v: string) => void })
  | (Common & { mode: 'multi'; value: readonly string[]; onChange: (v: string[]) => void });

export function Segmented(props: SegmentedProps) {
  const { options, label, size = 'md', disabled } = props;
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const isOn = (v: string) => props.mode === 'multi' ? props.value.includes(v) : props.value === v;
  const toggle = (v: string) => {
    if (props.mode === 'multi') props.onChange(props.value.includes(v) ? props.value.filter(x => x !== v) : [...props.value, v]);
    else props.onChange(v);
  };
  const onKey = (e: KeyboardEvent, i: number) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault();
    const n = options.length, next = (i + (e.key === 'ArrowRight' ? 1 : -1) + n) % n;
    refs.current[next]?.focus();
  };
  const multi = props.mode === 'multi';
  const active = multi ? -1 : options.findIndex(o => o.value === props.value);
  const indicator = useRef<HTMLSpanElement | null>(null);
  const slide = useRef<Animation | null>(null);
  useLayoutEffect(() => {
    const previous = indicator.current;
    const next = active < 0 ? null : refs.current[active]?.querySelector<HTMLSpanElement>('.segmented-indicator') ?? null;
    indicator.current = next;
    if (previous === next) return;
    if (!previous?.isConnected || !next?.animate || document.documentElement.dataset.motion === 'off'
        || matchMedia('(prefers-reduced-motion: reduce)').matches) {
      slide.current?.cancel();
      return;
    }
    // Take the displayed position before cancelling an interrupted selection.
    const from = previous.getBoundingClientRect();
    slide.current?.cancel();
    const to = next.getBoundingClientRect();
    if (!from.width || !to.width) return;
    const x = from.left - to.left + (from.width - to.width) / 2;
    slide.current = next.animate([
      { transform: `translateX(${x}px) scaleX(${from.width / to.width})` },
      { transform: 'none' },
    ], { duration: 155, easing: 'cubic-bezier(.2,.8,.22,1)' });
  }, [active, multi]);
  return (
    <div className="segmented" role={multi ? 'group' : 'radiogroup'} aria-label={label} data-size={size}>
      {options.map((o, i) => (
        <button
          key={o.value}
          ref={el => { refs.current[i] = el; }}
          type="button"
          className="segmented-item"
          role={multi ? undefined : 'radio'}
          aria-checked={multi ? undefined : isOn(o.value)}
          aria-pressed={multi ? isOn(o.value) : undefined}
          aria-label={o.ariaLabel}
          data-selected={isOn(o.value) || undefined}
          disabled={disabled}
          tabIndex={multi || isOn(o.value) || (i === 0 && !options.some(x => isOn(x.value))) ? 0 : -1}
          onClick={() => toggle(o.value)}
          onKeyDown={e => onKey(e, i)}
        >
          {!multi && <span aria-hidden="true" className="segmented-indicator" />}
          {o.label}
        </button>
      ))}
    </div>
  );
}
