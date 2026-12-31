// 03 P3-T6 image slots: fixed-order grid, select / pick files / drop / reorder, upload progress per tile.
import { useRef, type DragEvent, type KeyboardEvent, type ReactNode } from 'react';
import type { MediaRef } from '../../../src-tauri/bindings/MediaRef';
import type { Attachment } from '../../../src-tauri/bindings/Attachment';
import type { Kind } from '../../../src-tauri/bindings/Kind';
import type { KindImages, SlotId, ListPurpose } from './slots';
import { moveImage } from './slots';
import type { Upload } from './ui';
import { uploadsFor } from './ui';
import type { SelectedSlot, ImageSourceIn } from './useEditor';
import { Icon, Thumb } from '../../ui';
import { thumbLoader } from '../list/thumbs';
import { zh } from '../../text/zh';

const t = zh.editor;
const REORDER = 'application/x-ed-slot';

export interface SlotGridProps {
  kind: Kind;
  images: KindImages;
  standImage: MediaRef | null;
  standEnabled: boolean;
  rest: readonly Attachment[];
  uploads: readonly Upload[];
  selected: SelectedSlot | null;
  disabled: boolean;
  onSelect(s: SelectedSlot | null): void;
  onAdd(files: ImageSourceIn[], target: SelectedSlot | null): void;
  onPick(target: SelectedSlot): void;
  onClear(slot: SlotId, index: number): void;
  onImages(images: KindImages): void;
  onRetry(id: string): void;
  onRemove(id: string): void;
}

const imageFiles = (e: DragEvent) => Array.from(e.dataTransfer.files).filter(f => f.type.startsWith('image/')).map(file => ({ kind: 'file' as const, file }));
const hasFiles = (e: DragEvent) => Array.from(e.dataTransfer.types).includes('Files');

export function SlotGrid(p: SlotGridProps) {
  const gridRef = useRef<HTMLDivElement>(null);
  const isSel = (slot: SlotId, index = 0) => p.selected?.slot === slot && p.selected.index === index;

  const dropOn = (target: SelectedSlot) => ({
    onDragOver: (e: DragEvent) => { if (hasFiles(e) || e.dataTransfer.types.includes(REORDER)) { e.preventDefault(); e.stopPropagation(); } },
    onDrop: (e: DragEvent) => {
      e.preventDefault(); e.stopPropagation();
      const moved = e.dataTransfer.getData(REORDER);
      if (moved) {
        const [slot, from] = moved.split(':');
        if (slot === target.slot && (slot === 'effect' || slot === 'extra')) p.onImages(moveImage(p.images, slot, Number(from), Math.min(target.index, p.images[slot].length - 1)));
        return;
      }
      if (p.disabled) return;
      const files = imageFiles(e);
      if (files.length) p.onAdd(files, files.length === 1 ? target : null);
    },
  });
  const onKey = (e: KeyboardEvent, slot: SlotId, index: number, filled: boolean) => {
    if (e.altKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight') && (slot === 'effect' || slot === 'extra')) {
      e.preventDefault();
      const to = index + (e.key === 'ArrowLeft' ? -1 : 1);
      if (to < 0 || to >= p.images[slot].length) return;
      p.onImages(moveImage(p.images, slot, index, to));
      p.onSelect({ slot, index: to });
      return;
    }
    if ((e.key === 'Enter' || e.key === ' ') && !filled) { e.preventDefault(); p.onPick({ slot, index }); }
    if ((e.key === 'Delete' || e.key === 'Backspace') && filled) { e.preventDefault(); p.onClear(slot, index); }
  };

  const tile = (key: string, slot: SlotId, index: number, label: string, media: MediaRef | null, opts: { disabled?: string; add?: boolean; up?: Upload | null; reorder?: ListPurpose } = {}): ReactNode => {
    const up = opts.up ?? null;
    const filled = !!media || !!up;
    const dis = !!opts.disabled || p.disabled;
    return (
      <div key={key} className="ed-slot" role="button" tabIndex={dis ? -1 : 0} aria-label={label} aria-pressed={isSel(slot, index)} aria-disabled={dis || undefined}
        data-filled={filled || undefined} data-selected={isSel(slot, index) || undefined} data-failed={up?.status === 'failed' || undefined} data-add={opts.add || undefined}
        data-slot={slot} title={opts.disabled}
        draggable={!!opts.reorder && !!media && !dis}
        onDragStart={e => { if (opts.reorder) e.dataTransfer.setData(REORDER, `${opts.reorder}:${index}`); }}
        onFocus={() => { if (!dis && !opts.add) p.onSelect({ slot, index }); }}
        onClick={() => { if (dis) return; if (!filled) p.onPick({ slot, index }); else p.onSelect({ slot, index }); }}
        onKeyDown={e => onKey(e, slot, index, filled)}
        {...(dis ? {} : dropOn({ slot, index }))}>
        {media && <span className="ed-slot-img"><Thumb load={thumbLoader(media)} width={200} height={90} kind={p.kind} alt={label} /></span>}
        {!media && up?.preview && <img className="ed-slot-preview" src={up.preview} alt="" />}
        {!filled && <span className="ed-slot-empty">{opts.add ? <Icon name="plus" size={18} /> : <Icon name="image" size={18} />}<span>{label}</span></span>}
        {filled && <span className="ed-slot-label">{label}</span>}
        {opts.disabled && <span className="ed-slot-note">{opts.disabled}</span>}
        {up?.status === 'uploading' && <span className="ed-slot-progress" aria-label={zh.ui.loading}><Icon name="spinner" size={18} /></span>}
        {up?.status === 'failed' && (
          <span className="ed-slot-failed" onClick={e => e.stopPropagation()}>
            <span>{up.error ?? t.uploadFailed}</span>
            <span className="ed-slot-failed-actions">
              <button type="button" className="ed-link" onClick={() => p.onRetry(up.id)}>{t.retry}</button>
              <button type="button" className="ed-link" onClick={() => p.onRemove(up.id)}>{t.remove}</button>
            </span>
          </span>
        )}
        {media && !dis && (
          <>
            <button type="button" className="ed-slot-act" data-pos="tr" onClick={e => { e.stopPropagation(); p.onClear(slot, index); }}>{t.clearImage}</button>
            <button type="button" className="ed-slot-act" data-pos="br" onClick={e => { e.stopPropagation(); p.onPick({ slot, index }); }}>{t.replace}</button>
          </>
        )}
      </div>
    );
  };

  const singles: ReactNode[] = [];
  const standUp = uploadsFor(p.uploads, p.kind, 'stand')[0] ?? null;
  singles.push(tile('stand', 'stand', 0, t.standSlot, p.standImage, { up: standUp, ...(p.standEnabled ? {} : { disabled: t.standDisabled }) }));
  for (const s of ['move', 'aim', 'detail', 'timing'] as const) singles.push(tile(s, s, 0, t.slot[s]!, p.images[s]?.media ?? null, { up: uploadsFor(p.uploads, p.kind, s)[0] ?? null }));
  const list = (slot: ListPurpose, addLabel: string) => {
    const out: ReactNode[] = p.images[slot].map((it, i) => tile(`${slot}${i}`, slot, i, `${t.slot[slot]} ${i + 1}`, it.media, { reorder: slot }));
    uploadsFor(p.uploads, p.kind, slot).forEach((u, j) => out.push(tile(`${slot}-up-${u.id}`, slot, p.images[slot].length + j, `${t.slot[slot]} ${p.images[slot].length + j + 1}`, null, { up: u })));
    out.push(tile(`${slot}-add`, slot, p.images[slot].length + uploadsFor(p.uploads, p.kind, slot).length, addLabel, null, { add: true }));
    return out;
  };
  return (
    <div ref={gridRef} className="ed-slots" {...dropOn({ slot: 'effect', index: Number.MAX_SAFE_INTEGER })}
      onDrop={e => { e.preventDefault(); if (e.dataTransfer.getData(REORDER) || p.disabled) return; const f = imageFiles(e); if (f.length) p.onAdd(f, null); }}>
      {singles}
      {list('effect', t.addEffect)}
      {list('extra', t.addExtra)}
      {p.rest.map((a, i) => (
        <div key={`rest${i}`} className="ed-slot" data-filled data-rest title={t.restImages}>
          <span className="ed-slot-img"><Thumb load={thumbLoader(a.media)} width={200} height={90} kind={p.kind} alt="" /></span>
          <span className="ed-slot-label">{a.label ?? zh.lineup.purpose[a.purpose] ?? a.purpose}</span>
        </div>
      ))}
    </div>
  );
}
