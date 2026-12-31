// 03 P3-T15 "任意一张图片": Ctrl + click an image -> small menu 替换 / 粘贴 / 清除; while it is open Ctrl + V replaces.
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Icon, Popover } from '../../ui';
import { zh } from '../../text/zh';
import { useApp } from '../app';
import type { InlineImageRef } from './logic';
import { inlineAllowed, inlineImage } from './store';
import './Inline.css';

const t = zh.authoring;

export function InlineImage({ r, children, className }: { r: InlineImageRef; children: ReactNode; className?: string | undefined }) {
  const anchor = useRef<HTMLSpanElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const draft = useApp(s => s.task.kind === 'editingLineup' || s.task.kind === 'picking' || s.task.kind === 'editingPoint');
  const run = (file: File | null) => { setOpen(false); void inlineImage(r, file); };
  // Ctrl + V while the menu is open replaces the image.
  useEffect(() => {
    if (!open) return;
    const onPaste = (e: ClipboardEvent) => {
      const f = Array.from(e.clipboardData?.files ?? []).find(x => x.type.startsWith('image/'));
      e.preventDefault();
      if (f) run(f);
    };
    document.addEventListener('paste', onPaste);
    return () => document.removeEventListener('paste', onPaste);
  }); // eslint-disable-line react-hooks/exhaustive-deps
  const paste = async () => {
    try {
      for (const item of await navigator.clipboard.read()) {
        const type = item.types.find(x => x.startsWith('image/'));
        if (type) { const b = await item.getType(type); run(new File([b], 'clipboard', { type })); return; }
      }
    } catch { /* permission denied or unsupported: fall through */ }
    setOpen(false);
  };
  return (
    <span ref={anchor} className={`inl inl-img${className ? ` ${className}` : ''}`} data-inline={draft ? undefined : 'image'} data-block
      onClickCapture={e => {
        if (!(e.ctrlKey || e.metaKey) || !inlineAllowed()) return;
        e.preventDefault(); e.stopPropagation(); setOpen(true);
      }}>
      {children}
      <input ref={fileRef} type="file" accept="image/*" hidden onChange={e => { const f = e.target.files?.[0]; e.target.value = ''; if (f) run(f); }} />
      <Popover open={open} onClose={() => setOpen(false)} anchorRef={anchor} label={t.imageMenu} tail={false}>
        <div className="inl-img-menu" role="menu" aria-label={t.imageMenu}>
          <button type="button" role="menuitem" onClick={() => fileRef.current?.click()}><Icon name="image" size={14} />{t.imageReplace}</button>
          <button type="button" role="menuitem" onClick={() => void paste()}><Icon name="paste" size={14} />{t.imagePaste}</button>
          <button type="button" role="menuitem" data-danger onClick={() => run(null)}><Icon name="trash" size={14} />{t.imageClear}</button>
          <p className="inl-img-hint">{t.imageMenuHint}</p>
        </div>
      </Popover>
    </span>
  );
}
