// 03 P3-T15 inline edit: wraps one editable text on a card. Ctrl held -> dashed outline (CSS on `.ws[data-ctrl]`);
// Ctrl + click -> an input in place, same size, all selected. Enter / Ctrl+Enter / click outside commit; Esc cancels.
import { useEffect, useLayoutEffect, useRef, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react';
import { zh } from '../../text/zh';
import { useApp } from '../app';
import { inlineKey, isMultiline, sharedOthers, type InlineRef } from './logic';
import { authoringStore, cancelInline, currentView, commitInline, inlineAllowed, resolveInlineConflict, setInline, startInline, useAuthoring } from './store';
import './Inline.css';

const t = zh.authoring;

export interface InlineProps {
  r: InlineRef;
  children: ReactNode;
  /** Wrapper display; block for whole-row fields. */
  block?: boolean | undefined;
  className?: string | undefined;
}

/** Ctrl + click handler for any element: starts inline edit of `r` (returns true when it took the click). */
export function inlineClick(e: MouseEvent, r: InlineRef): boolean {
  if (!(e.ctrlKey || e.metaKey) || !inlineAllowed()) return false;
  e.preventDefault(); e.stopPropagation();
  void startInline(r);
  return true;
}

export function Inline({ r, children, block, className }: InlineProps) {
  const key = inlineKey(r);
  const active = useAuthoring(s => (s.inline?.key === key ? s.inline : null));
  const draft = useApp(s => s.task.kind === 'editingLineup' || s.task.kind === 'picking' || s.task.kind === 'editingPoint');
  if (active) return <InlineInput r={r} block={block} />;
  return (
    <span className={`inl${className ? ` ${className}` : ''}`} data-inline={draft ? undefined : r.field} data-block={block || undefined}
      onClickCapture={e => { inlineClick(e, r); }}>
      {children}
    </span>
  );
}

function InlineInput({ r, block }: { r: InlineRef; block?: boolean | undefined }) {
  const s = useAuthoring(x => x.inline)!;
  const ref = useRef<HTMLInputElement & HTMLTextAreaElement>(null);
  const multi = isMultiline(r);
  useLayoutEffect(() => { const el = ref.current; if (el) { el.focus({ preventScroll: true }); el.select(); } }, []);
  // Multi-line grows with its content.
  useEffect(() => { const el = ref.current; if (multi && el) { el.style.height = 'auto'; el.style.height = `${el.scrollHeight}px`; } }, [s.value, multi]);
  const others = r.type === 'point' ? sharedOthersNow(r) : 0;
  const onKey = (e: KeyboardEvent) => {
    e.stopPropagation();
    if (e.key === 'Escape') { e.preventDefault(); cancelInline(); return; }
    if (e.key !== 'Enter' || e.nativeEvent.isComposing) return;
    if (multi) { if (e.ctrlKey || e.metaKey) { e.preventDefault(); void commitInline(); } return; }
    e.preventDefault();
    // "怎么扔": Shift + Enter saves this line and opens a new step after it.
    if (e.shiftKey && r.type === 'lineup' && r.field.startsWith('step:')) {
      const i = Number(r.field.slice(5));
      void commitInline({ then: { type: 'lineup', id: r.id, field: `stepInsert:${i + 1}` } });
      return;
    }
    void commitInline();
  };
  const busy = s.status === 'saving';
  const common = {
    ref, className: 'inl-input', value: s.value, readOnly: busy, 'aria-invalid': s.status === 'failed' || undefined,
    onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setInline({ value: e.target.value }),
    onKeyDown: onKey, onBlur: () => { if (authoringStore.getState().inline?.status === 'editing') void commitInline(); },
    onClick: (e: MouseEvent) => e.stopPropagation(),
  };
  // Clicks on the helper row must not blur the input (that would commit).
  const keep = (e: React.MouseEvent) => e.preventDefault();
  return (
    <span className="inl-edit" data-block={block || multi || undefined} data-state={s.status} onClickCapture={e => e.stopPropagation()}>
      <span className="inl-box">
        {multi ? <textarea {...common} rows={1} /> : <input {...common} type="text" />}
        {busy && <span className="inl-spin" aria-label={t.saving} />}
      </span>
      {others >= 1 && (
        <span className="inl-shared" onMouseDown={keep}>
          {t.inlineShared(others)}
          {r.type === 'point' && r.from && (
            <label className="inl-solo"><input type="checkbox" checked={s.independent} disabled={busy} onChange={e => setInline({ independent: e.target.checked })} />{t.inlineSolo}</label>
          )}
        </span>
      )}
      {s.status === 'conflict' && s.theirs !== null && (
        <span className="inl-conflict" onMouseDown={keep}>
          {t.inlineTheirs(s.theirs)}
          <button type="button" onClick={() => resolveInlineConflict(true)}>{t.useMine}</button>
          <button type="button" onClick={() => resolveInlineConflict(false)}>{t.useTheirs}</button>
        </span>
      )}
      {s.error && <span className="inl-error" role="alert">{s.error}</span>}
    </span>
  );
}

function sharedOthersNow(r: Extract<InlineRef, { type: 'point' }>) {
  const v = currentView();
  return v ? sharedOthers(v, r.id, r.from) : 0;
}
