import { useId, useLayoutEffect, useRef, type TextareaHTMLAttributes } from 'react';
import { useComposingDraft } from './useComposingDraft';
import './TextInput.css';
import './TextArea.css';

export interface TextAreaProps extends Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, 'value' | 'onChange' | 'rows'> {
  value: string;
  onChange: (value: string) => void;
  error?: string | undefined;
  minRows?: number | undefined;
  maxRows?: number | undefined;
}

export function TextArea({ value, onChange, error, minRows = 3, maxRows = 12, ...rest }: TextAreaProps) {
  const d = useComposingDraft(value, onChange);
  const ref = useRef<HTMLTextAreaElement>(null);
  const errId = useId();
  // Auto-grow between minRows and maxRows; past that the textarea scrolls.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const cs = getComputedStyle(el);
    const line = parseFloat(cs.lineHeight) || 20;
    const pad = parseFloat(cs.paddingTop) + parseFloat(cs.paddingBottom) + parseFloat(cs.borderTopWidth) + parseFloat(cs.borderBottomWidth);
    el.style.height = 'auto';
    const h = Math.min(Math.max(el.scrollHeight + parseFloat(cs.borderTopWidth) + parseFloat(cs.borderBottomWidth), minRows * line + pad), maxRows * line + pad);
    el.style.height = `${h}px`;
    el.style.overflowY = el.scrollHeight + pad > maxRows * line + pad + 1 ? 'auto' : 'hidden';
  }, [d.value, minRows, maxRows]);
  return (
    <div className="text-area" data-error={error ? true : undefined}>
      <textarea
        {...rest}
        ref={ref}
        className="text-area-field"
        value={d.value}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? errId : undefined}
        onChange={e => d.onChange(e.currentTarget.value, (e.nativeEvent as InputEvent).isComposing === true)}
        onCompositionStart={e => d.onCompositionStart(e.currentTarget.value)}
        onCompositionEnd={e => d.onCompositionEnd(e.currentTarget.value)}
      />
      {error && <p id={errId} className="text-input-error">{error}</p>}
    </div>
  );
}
