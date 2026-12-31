import { useRef } from 'react';
import { Chip } from './Chip';
import { Combobox } from './Combobox';
import { zh } from '../text/zh';
import './ComboboxList.css';

export interface ComboboxListProps {
  options: readonly string[];
  values: readonly string[];
  onChange: (values: string[]) => void;
  strict?: boolean | undefined;
  placeholder?: string | undefined;
  ariaLabel?: string | undefined;
}

// Multi-select: chips for picked values, always one empty Combobox at the end.
export function ComboboxList({ options, values, onChange, strict, placeholder, ariaLabel }: ComboboxListProps) {
  const tail = useRef<HTMLInputElement>(null);
  const remaining = options.filter(o => !values.includes(o));
  return (
    <div className="combobox-list-multi" role="group" aria-label={ariaLabel}>
      {values.map(v => (
        <Chip key={v} variant="on" clearLabel={zh.ui.clear} onClear={() => { onChange(values.filter(x => x !== v)); tail.current?.focus(); }}>{v}</Chip>
      ))}
      <Combobox
        options={remaining}
        value=""
        clearOnCommit
        strict={strict}
        placeholder={placeholder}
        ariaLabel={ariaLabel}
        inputRef={tail}
        onCommit={(v, { advance }) => {
          if (v !== '' && !values.includes(v)) onChange([...values, v]);
          if (advance) requestAnimationFrame(() => tail.current?.focus());
        }}
      />
    </div>
  );
}
