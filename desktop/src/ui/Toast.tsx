import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Icon } from './Icon';
import { TOAST_SUCCESS_MS, toastPush, type ToastAction, type ToastItem, type ToastKind } from './toastLogic';
import { zh } from '../text/zh';
import './Toast.css';

// Module-level queue so toast() can be called from anywhere without context plumbing.
let items: ToastItem[] = [];
let nextId = 1;
const shown = new Map<string, number>();
const listeners = new Set<(l: ToastItem[]) => void>();
const publish = () => listeners.forEach(f => f(items));

/** `action`: one button in the toast (e.g. "删除这个点位", 03 P3-T14); `ms` overrides the auto-dismiss time. */
export function toast(text: string, kind: ToastKind = 'success', opts: { action?: ToastAction; ms?: number } = {}): void {
  items = toastPush(items, { id: nextId++, kind, text, at: Date.now(), action: opts.action, ms: opts.ms }, shown);
  publish();
}
export function dismissToast(id: number): void { items = items.filter(t => t.id !== id); publish(); }

function ToastRow({ item }: { item: ToastItem }) {
  const remaining = useRef(item.ms ?? TOAST_SUCCESS_MS);
  const started = useRef(0);
  const timer = useRef<number | undefined>(undefined);
  const auto = item.kind !== 'error';
  const start = () => { if (!auto) return; started.current = Date.now(); timer.current = window.setTimeout(() => dismissToast(item.id), remaining.current); };
  const pause = () => { if (!auto) return; window.clearTimeout(timer.current); remaining.current -= Date.now() - started.current; };
  // Timer starts once per toast; pause/resume handle hover.
  useEffect(() => { start(); return () => window.clearTimeout(timer.current); }, []);
  return (
    <div className="toast" data-kind={item.kind} role={item.kind === 'error' ? 'alert' : 'status'} onMouseEnter={pause} onMouseLeave={start}>
      <Icon name={item.kind === 'error' ? 'alert' : item.kind === 'info' ? 'info' : 'success'} size={16} className="toast-icon" />
      <span className="toast-text">{item.text}</span>
      {item.action && <button type="button" className="toast-action" onClick={() => { dismissToast(item.id); item.action!.run(); }}>{item.action.label}</button>}
      {!auto && <button type="button" className="toast-close" aria-label={zh.ui.dismiss} onClick={() => dismissToast(item.id)}><Icon name="close" size={14} /></button>}
    </div>
  );
}

export function ToastProvider() {
  const [list, setList] = useState(items);
  useEffect(() => { listeners.add(setList); return () => { listeners.delete(setList); }; }, []);
  return createPortal(<div className="toast-stack" aria-live="polite">{list.map(t => <ToastRow key={t.id} item={t} />)}</div>, document.body);
}
