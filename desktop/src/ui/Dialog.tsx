import { useEffect, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Button } from './Button';
import { IconButton } from './IconButton';
import { zhCards2 } from '../text/zhCards2';
import './Dialog.css';

export interface DialogAction { label: string; onClick: () => void; danger?: boolean | undefined }

export interface DialogProps {
  open: boolean;
  title: string;
  children?: ReactNode;
  /** Esc and the cancel button both call this. */
  onCancel: () => void;
  cancelLabel: string;
  primary?: DialogAction | undefined;
  secondary?: DialogAction | undefined;
}

const FOCUSABLE = 'button:not(:disabled), [href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])';

export function Dialog({ open, title, children, onCancel, cancelLabel, primary, secondary }: DialogProps) {
  const box = useRef<HTMLDivElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const secondaryRef = useRef<HTMLButtonElement>(null);
  const onCancelRef = useRef(onCancel);
  onCancelRef.current = onCancel;

  useEffect(() => {
    if (!open) return;
    const prev = document.activeElement as HTMLElement | null;
    // Default focus on the least dangerous button: cancel, always present.
    cancelRef.current?.focus();
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onCancelRef.current(); return; }
      if (e.key !== 'Tab' || !box.current) return;
      const items = Array.from(box.current.querySelectorAll<HTMLElement>(FOCUSABLE));
      const first = items[0], last = items[items.length - 1];
      if (!first || !last) return;
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    };
    document.addEventListener('keydown', key, true);
    return () => { document.removeEventListener('keydown', key, true); prev?.focus?.(); };
  }, [open]);

  if (!open) return null;
  return createPortal(
    <div className="dialog-backdrop" onPointerDown={e => { if (e.target === e.currentTarget) e.preventDefault(); }}>
      <div ref={box} className="dialog" role="alertdialog" aria-modal="true" aria-labelledby="dialog-title">
        {/* Top-right × = cancel, so the habitual corner close never commits anything. */}
        <span className="dialog-close"><IconButton icon="close" size="sm" label={zhCards2.close} onClick={onCancel} /></span>
        <h2 id="dialog-title" className="dialog-title">{title}</h2>
        {children !== undefined && <div className="dialog-body">{children}</div>}
        {/* Left to right: cancel, secondary, primary (= right to left: primary, secondary, cancel). */}
        <div className="dialog-actions">
          <Button ref={cancelRef} onClick={onCancel}>{cancelLabel}</Button>
          {secondary && <Button ref={secondaryRef} variant={secondary.danger ? 'danger' : 'default'} onClick={secondary.onClick}>{secondary.label}</Button>}
          {primary && <Button variant="primary" data-danger={primary.danger || undefined} onClick={primary.onClick}>{primary.label}</Button>}
        </div>
      </div>
    </div>,
    document.body,
  );
}
