import type { ButtonHTMLAttributes, ReactNode, Ref } from 'react';
import { Icon, type IconName } from './Icon';
import { Kbd } from './Kbd';
import './Button.css';

export type ButtonVariant = 'primary' | 'default' | 'ghost' | 'danger';
export type ButtonSize = 'sm' | 'md' | 'lg';

export interface ButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children'> {
  variant?: ButtonVariant | undefined;
  size?: ButtonSize | undefined;
  icon?: IconName | undefined;
  shortcut?: ReactNode | undefined;
  loading?: boolean | undefined;
  children?: ReactNode;
  ref?: Ref<HTMLButtonElement> | undefined;
}

export function Button({ variant = 'default', size = 'md', icon, shortcut, loading = false, disabled, children, onClick, type = 'button', ...rest }: ButtonProps) {
  return (
    <button
      {...rest}
      type={type}
      className={['button', rest.className].filter(Boolean).join(' ')}
      data-variant={variant}
      data-size={size}
      data-loading={loading || undefined}
      disabled={disabled}
      aria-busy={loading || undefined}
      onClick={loading ? e => e.preventDefault() : onClick}
    >
      {loading ? <Icon name="spinner" size={14} className="button-spinner" /> : icon ? <Icon name={icon} size={size === 'sm' ? 14 : 16} /> : null}
      {children !== undefined && <span className="button-label">{children}</span>}
      {shortcut !== undefined && <Kbd>{shortcut}</Kbd>}
    </button>
  );
}
