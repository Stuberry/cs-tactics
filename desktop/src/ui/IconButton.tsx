import type { ButtonHTMLAttributes } from 'react';
import { Icon, type IconName } from './Icon';
import { Tooltip } from './Tooltip';
import './IconButton.css';

export interface IconButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children' | 'aria-label'> {
  icon: IconName;
  /** Required: used as aria-label and hover tooltip. */
  label: string;
  size?: 'sm' | 'md' | 'lg' | undefined;
  variant?: 'ghost' | 'default' | 'primary' | undefined;
  pressed?: boolean | undefined;
}

export function IconButton({ icon, label, size = 'md', variant = 'ghost', pressed, type = 'button', ...rest }: IconButtonProps) {
  return (
    <Tooltip text={label}>
      <button {...rest} type={type} className="icon-button" data-size={size} data-variant={variant} aria-label={label}
        aria-pressed={pressed} data-pressed={pressed || undefined}>
        <Icon name={icon} size={size === 'sm' ? 14 : 16} />
      </button>
    </Tooltip>
  );
}
