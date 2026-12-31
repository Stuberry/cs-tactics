// 03 P3-T14 small point editor (360 wide, anchored next to its marker): name cascade, effect, note, stand image,
// suggested techniques; footer shows how many lineups the change reaches. Saves with edit_location.
import { useLayoutEffect, useRef, type MutableRefObject } from 'react';
import type { WorkspaceModel } from '../../model/types';
import type { Location } from '../../../src-tauri/bindings/Location';
import type { MapViewApi } from '../map/MapView';
import { place } from '../../ui/placement';
import { Button, IconButton, RecentMenu, TextInput, Thumb } from '../../ui';
import { fallbacks, recentFor } from '../recent/recent';
import { thumbLoader } from '../list/thumbs';
import { NameCascade } from '../editor/NameCascade';
import { pointNames } from '../editor/naming';
import { standImageOf } from '../editor/slots';
import { zh } from '../../text/zh';
import type { Kernel } from '../../kernel/client';
import { leavePointEdit, savePointEdit, setPointEdit, uploadStandImage, useAuthoring, type PointEditState } from './store';
import './PointEditCard.css';

const t = zh.authoring;
const W = 360, PAD = 12;

export interface PointEditCardProps {
  model: WorkspaceModel;
  locations: readonly Location[];
  kernel: Kernel;
  mapApi: MutableRefObject<MapViewApi | null>;
  area(): HTMLElement | null;
  reposition: MutableRefObject<(() => void) | null>;
}

export function PointEditCard(p: PointEditCardProps) {
  const s = useAuthoring(x => x.pointEdit);
  const box = useRef<HTMLDivElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => {
    const el = box.current, api = p.mapApi.current, host = p.area();
    if (!el || !api || !host || !s) return;
    const pt = p.model.pointById.get(s.pointId);
    const role = pt && pt.asLand.length ? 'effect' : pt && pt.asStand.length ? 'throw' : 'point';
    const reposition = () => {
      const m = api.getMarkerRect(s.pointId, role);
      const container = { left: PAD, top: PAD, width: host.clientWidth - PAD * 2, height: host.clientHeight - PAD * 2 };
      const anchor = m ?? { left: container.width / 2, top: container.top, width: 1, height: 1 };
      const pl = place(anchor, { width: W, height: el.offsetHeight }, container, [], { order: ['right', 'left', 'bottom', 'top'] });
      el.style.left = `${Math.max(PAD, Math.min(pl.x, container.left + container.width - W))}px`;
      el.style.top = `${Math.max(PAD, pl.y)}px`;
      el.style.maxHeight = `${pl.maxHeight ?? container.height}px`;
    };
    p.reposition.current = reposition;
    reposition();
    return () => { p.reposition.current = null; };
  });
  if (!s) return null;
  const loc = p.locations.find(l => l.id === s.pointId);
  if (!loc) return null;
  const pt = p.model.pointById.get(s.pointId);
  const users = new Set([...(pt?.asStand ?? []), ...(pt?.asLand ?? [])]).size;
  const val = <K extends 'name' | 'effect' | 'note'>(k: K) => s.edits[k] ?? (k === 'name' ? loc.name : loc[k] ?? '');
  const image = s.edits.standImage !== undefined ? s.edits.standImage : standImageOf(loc.attachments);
  const sug = s.suggested ?? loc.suggestedTechniqueTagIds ?? [];
  const techniques = p.model.tags.filter(x => x.dimension === 'technique');
  const busy = s.saving;
  const pick = async () => {
    const paths = await p.kernel.chooseFiles('image', false).catch(() => null);
    if (paths === null) { fileRef.current?.click(); return; }
    if (paths[0]) await use({ kind: 'path', path: paths[0] });
  };
  const use = async (src: Parameters<typeof uploadStandImage>[0]) => { const m = await uploadStandImage(src); if (m) setPointEdit({ edits: { standImage: m } }); };
  return (
    <div ref={box} className="pe card" role="dialog" aria-modal="false" aria-label={t.editPointTitle}
      onKeyDown={e => {
        if (e.key === 'Escape' && !(e.target as HTMLElement).closest('[aria-expanded="true"]')) { e.preventDefault(); e.stopPropagation(); void leavePointEdit(); }
        else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); void savePointEdit(); }
      }}>
      <header className="pe-head">
        <h2 className="pe-title">{t.editPointTitle}</h2>
        <IconButton icon="close" size="sm" label={zh.cards.close} onClick={() => void leavePointEdit()} />
      </header>
      <div className="pe-body">
        <label className="pe-label">{t.name}</label>
        <NameCascade value={val('name')} names={pointNames(p.locations, loc.mapId)} label={t.name} disabled={busy}
          recent={() => recentFor('pointName', { exclude: val('name'), fallback: fallbacks(p.model).pointName })} onChange={v => setPointEdit({ edits: { name: v } })} />
        <label className="pe-label">{t.effect}
          <RecentMenu disabled={busy} items={() => recentFor('pointEffect', { exclude: val('effect'), fallback: fallbacks(p.model).pointEffect })} onPick={v => setPointEdit({ edits: { effect: v } })}>
            <TextInput value={val('effect')} maxLength={200} disabled={busy} aria-label={t.effect} onChange={v => setPointEdit({ edits: { effect: v } })} />
          </RecentMenu>
        </label>
        <label className="pe-label">{t.note}
          <RecentMenu disabled={busy} items={() => recentFor('pointNote', { exclude: val('note'), fallback: fallbacks(p.model).pointNote })} onPick={v => setPointEdit({ edits: { note: v } })}>
            <TextInput value={val('note')} maxLength={200} disabled={busy} aria-label={t.note} onChange={v => setPointEdit({ edits: { note: v } })} />
          </RecentMenu>
        </label>
        <div className="pe-label">{t.standImage}
          <div className="pe-image">
            {image ? <Thumb load={thumbLoader(image)} width={120} height={68} kind="other" alt={t.standImage} /> : <span className="pe-noimg">{t.noStandImage}</span>}
            <span className="pe-image-actions">
              <Button size="sm" disabled={busy} onClick={() => void pick()}>{t.chooseImage}</Button>
              {image && <Button size="sm" disabled={busy} onClick={() => setPointEdit({ edits: { standImage: null } })}>{t.clearImage}</Button>}
            </span>
            <input ref={fileRef} type="file" accept="image/png,image/jpeg" hidden onChange={e => { const f = e.target.files?.[0]; if (f) void use({ kind: 'blob', blob: f }); e.target.value = ''; }} />
          </div>
        </div>
        {techniques.length > 0 && (
          <div className="pe-label">{t.suggested}
            <div className="pe-chips">
              {techniques.map(tg => (
                <button key={tg.id} type="button" className="pe-chip" aria-pressed={sug.includes(tg.id)} disabled={busy}
                  onClick={() => setPointEdit({ suggested: sug.includes(tg.id) ? sug.filter(x => x !== tg.id) : [...sug, tg.id] })}>{tg.name}</button>
              ))}
            </div>
          </div>
        )}
        {s.error && <p className="pe-error" role="alert">{s.error}</p>}
      </div>
      <footer className="pe-foot">
        <span className="pe-impact">{t.impact(users)}</span>
        <Button size="sm" onClick={() => void leavePointEdit()} disabled={busy}>{t.cancel}</Button>
        <Button size="sm" variant="primary" onClick={() => void savePointEdit()} disabled={busy}>{busy ? t.saving : t.save}</Button>
      </footer>
    </div>
  );
}
export type { PointEditState };
