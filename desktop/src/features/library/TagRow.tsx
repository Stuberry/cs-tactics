// P6-T2: one tag row — colour dot, name (click to rename; Enter/blur saves, Esc cancels), uses, drag handle.
import { useState } from 'react';
import type { Tag } from '../../../src-tauri/bindings/Tag';
import { Icon, IconButton, TextInput } from '../../ui';
import { zh } from '../../text/zh';
import { TAG_COLORS } from './logic';
import './Library.css';

const t = zh.library.tags;
interface Props {
  tag: Tag; uses: number; dragging: boolean; dropHere: boolean; first: boolean; last: boolean;
  /** Resolves null when saved (or nothing to save), '' on a write failure, or an error message to show. */
  onRename: (name: string) => Promise<string | null>;
  onColor: (c: string | null) => void; onRemove: () => void; onMove: (delta: -1 | 1) => void;
  onDragStart: () => void; onDragEnter: () => void; onDragEnd: () => void; onDrop: () => void;
}

export function TagRow(p: Props) {
  const [editing, setEditing] = useState<string | null>(null);
  const [error, setError] = useState<string | undefined>();
  const [palette, setPalette] = useState(false);
  const [saving, setSaving] = useState(false);
  const commit = async () => {
    if (editing === null || saving) return;
    setSaving(true);
    const r = await p.onRename(editing);
    setSaving(false);
    if (r === null) { setEditing(null); setError(undefined); } else if (r) setError(r);
  };
  const swatch = (c: string | null) => (
    <button key={c ?? 'none'} type="button" className={`lib-swatch${c ? '' : ' lib-swatch-none'}`} data-selected={(p.tag.color ?? null) === c || undefined}
      aria-label={c ?? t.noColor} style={c ? { background: c } : undefined} onClick={() => { setPalette(false); if ((p.tag.color ?? null) !== c) p.onColor(c); }} />
  );
  return (
    <li className="lib-item" data-dragging={p.dragging || undefined} data-drop={p.dropHere || undefined} data-tag-id={p.tag.id}
      onDragEnter={p.onDragEnter} onDragOver={e => e.preventDefault()} onDrop={e => { e.preventDefault(); p.onDrop(); }}>
      <button type="button" className="lib-dot" aria-label={t.color} aria-expanded={palette} style={p.tag.color ? { background: p.tag.color } : undefined} onClick={() => setPalette(o => !o)} />
      {palette ? <div className="lib-swatches lib-row-grow">{[null, ...TAG_COLORS].map(swatch)}</div>
        : editing !== null ? (
          <div className="lib-row-grow">
            <TextInput value={editing} autoFocus maxLength={40} aria-label={t.rename} error={error} disabled={saving}
              onChange={v => { setEditing(v); setError(undefined); }} onBlur={() => void commit()}
              onKeyDown={e => {
                if (e.key === 'Enter') { e.preventDefault(); void commit(); }
                else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setEditing(null); setError(undefined); }
              }} />
          </div>
        ) : <button type="button" className="lib-name-btn" aria-label={`${t.rename} ${p.tag.name}`} onClick={() => setEditing(p.tag.name)}>{p.tag.name}</button>}
      <span className="lib-count">{t.uses(p.uses)}</span>
      <IconButton icon="trash" size="sm" label={t.remove} onClick={p.onRemove} />
      <span className="lib-grip" draggable aria-label={t.drag} role="button" tabIndex={0}
        onDragStart={e => { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', p.tag.id); p.onDragStart(); }} onDragEnd={p.onDragEnd}
        onKeyDown={e => {
          // Keyboard reorder (definition of done 4): arrow keys on the handle.
          if (e.key === 'ArrowUp' && !p.first) { e.preventDefault(); p.onMove(-1); }
          else if (e.key === 'ArrowDown' && !p.last) { e.preventDefault(); p.onMove(1); }
        }}>
        <Icon name="grip" />
      </span>
    </li>
  );
}
