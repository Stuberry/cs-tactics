import type { ReactNode } from 'react';
import { Icon } from './Icon';
import './Chip.css';

export interface ChipProps {
  children: ReactNode;
  variant?: 'default' | 'outline' | 'on' | undefined;
  onClick?: (() => void) | undefined;
  onClear?: (() => void) | undefined;
  clearLabel?: string | undefined;
}

export function Chip({ children, variant = 'default', onClick, onClear, clearLabel }: ChipProps) {
  const body = onClick
    ? <button type="button" className="chip-body" onClick={onClick}>{children}</button>
    : <span className="chip-body">{children}</span>;
  return (
    <span className="chip" data-variant={variant} data-clearable={onClear ? true : undefined}>
      {body}
      {onClear && (
        <button type="button" className="chip-clear" aria-label={clearLabel} onClick={e => { e.stopPropagation(); onClear(); }}>
          <Icon name="close" size={12} />
        </button>
      )}
    </span>
  );
}
