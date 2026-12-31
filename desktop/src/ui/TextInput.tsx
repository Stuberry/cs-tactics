import { useId, type InputHTMLAttributes, type Ref } from 'react';
import { useComposingDraft } from './useComposingDraft';
import './TextInput.css';

export interface TextInputProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange'> {
  value: string;
  onChange: (value: string) => void;
  error?: string | undefined;
  ref?: Ref<HTMLInputElement> | undefined;
}

export function TextInput({ value, onChange, error, ref, className, ...rest }: TextInputProps) {
  const d = useComposingDraft(value, onChange);
  const errId = useId();
  return (
    <div className="text-input" data-error={error ? true : undefined}>
      <input
        {...rest}
        ref={ref}
        className="text-input-field"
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
