// 03 P3-T4 point block: one end of the lineup (stand / land) — name cascade, effect, status line, scope choice.
import { useState } from 'react';
import type { Location } from '../../../src-tauri/bindings/Location';
import type { PointDraft } from './draft';
import { NameCascade } from './NameCascade';
import { sameNameHint } from './naming';
import { pointField, setPointField } from './ui';
import { Button, Icon, RecentMenu, TextInput } from '../../ui';
import { recentFor, type Fallbacks } from '../recent/recent';
import { manualPoint, parsePercent } from './ui';
import { zh } from '../../text/zh';

const t = zh.editor;

export interface PointBlockProps {
  role: 'stand' | 'land';
  point: PointDraft;
  locations: readonly Location[];
  names: readonly string[];
  mapId: string;
  /** Other lineups using this point (local count, or the kernel's when known). */
  shared: number;
  picking: boolean;
  nearby: Location | null;
  disabled: boolean;
  onChange(p: PointDraft): void;
  onRepick(): void;
  onClear(): void;
  onReuse(pointId: string): void;
  fallbacks: Fallbacks;
}

export function PointBlock(p: PointBlockProps) {
  const pt = p.point;
  const loc = pt.mode === 'existing' ? p.locations.find(l => l.id === pt.pointId) ?? null : null;
  const name = pointField(pt, loc, 'name');
  const label = p.role === 'stand' ? t.stand : t.land;
  const renaming = pt.mode === 'new' || (pt.mode === 'existing' && pt.edits?.name !== undefined);
  const at = pt.mode === 'new' && pt.x !== null && pt.y !== null ? { x: pt.x, y: pt.y } : loc?.coordinate ?? null;
  const same = renaming ? sameNameHint(name, at, p.locations, loc?.id ?? null, p.mapId) : null;
  const edited = pt.mode === 'existing' && !!pt.edits;
  // A-3-12: keyboard alternative to clicking the map ("重取" › 更多 › 手动输入坐标).
  const [menu, setMenu] = useState(false);
  const [coord, setCoord] = useState<{ x: string; y: string; bad: boolean } | null>(null);
  const openCoord = () => { setMenu(false); setCoord({ x: at ? String(Math.round(at.x * 1000) / 10) : '', y: at ? String(Math.round(at.y * 1000) / 10) : '', bad: false }); };
  const applyCoord = () => {
    if (!coord) return;
    const x = parsePercent(coord.x), y = parsePercent(coord.y);
    if (x === null || y === null) { setCoord({ ...coord, bad: true }); return; }
    p.onChange(manualPoint(pt, { x, y }));
    setCoord(null);
  };
  return (
    <section className="ed-point" data-picking={p.picking || undefined} data-role={p.role} aria-label={label}>
      <header className="ed-point-head">
        <span className="ed-point-glyph" data-role={p.role} aria-hidden="true" />
        <span className="ed-point-title">{label}</span>
        <span className="ed-point-actions">
          <button type="button" className="ed-link" onClick={p.onRepick} disabled={p.disabled || p.picking}>
            <Icon name="locate" size={13} />{p.picking ? t.picking : t.repick}
          </button>
          {pt.mode !== 'none' && <button type="button" className="ed-link" onClick={p.onClear} disabled={p.disabled}>{t.clearPoint}</button>}
          <span className="ed-pmore">
            <button type="button" className="ed-link" aria-label={`${label}${t.moreMenu}`} aria-haspopup="menu" aria-expanded={menu} disabled={p.disabled || p.picking}
              onClick={() => setMenu(m => !m)}>···</button>
            {menu && (
              <span className="ed-pmore-menu" role="menu" onKeyDown={e => { if (e.key === 'Escape') { e.stopPropagation(); setMenu(false); } }}>
                <button type="button" role="menuitem" autoFocus onClick={openCoord}>{t.manualCoord}</button>
              </span>
            )}
          </span>
        </span>
      </header>
      {coord && (
        <div className="ed-coord" role="group" aria-label={t.manualCoord}
          onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); applyCoord(); } else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setCoord(null); } }}>
          <TextInput value={coord.x} autoFocus aria-label={`${label}${t.coordX}`} placeholder={t.coordX} inputMode="decimal" onChange={v => setCoord({ ...coord, x: v, bad: false })} />
          <TextInput value={coord.y} aria-label={`${label}${t.coordY}`} placeholder={t.coordY} inputMode="decimal" onChange={v => setCoord({ ...coord, y: v, bad: false })} />
          <Button size="sm" variant="primary" onClick={applyCoord}>{t.coordOk}</Button>
          {coord.bad && <p className="ed-point-warn">{t.coordBad}</p>}
        </div>
      )}
      {pt.mode === 'none' ? <p className="ed-point-status">{p.picking ? t.pickHint : t.statusNone}</p> : (
        <div className="ed-point-detail">
          <NameCascade value={name} names={p.names} label={`${label}${t.pointName}`} disabled={p.disabled}
            recent={() => recentFor('pointName', { exclude: name, fallback: p.fallbacks.pointName })}
            onChange={v => p.onChange(setPointField(pt, loc, 'name', v))} />
          {name && <p className="ed-point-full">{t.fullName(name)}</p>}
          {same && (
            <p className="ed-point-warn">
              {same.far ? t.sameNameFar : t.sameName(same.distance === null ? '—' : `${Math.round(same.distance * 1000) / 10}%`)}
              <button type="button" className="ed-link" onClick={() => p.onReuse(same.pointId)}>{t.reuseIt}</button>
            </p>
          )}
          <RecentMenu disabled={p.disabled} items={() => recentFor('pointEffect', { exclude: pointField(pt, loc, 'effect'), fallback: p.fallbacks.pointEffect })}
            onPick={v => p.onChange(setPointField(pt, loc, 'effect', v))}>
            <TextInput className="ed-point-effect" value={pointField(pt, loc, 'effect')} maxLength={200} placeholder={t.pointEffectPh} aria-label={`${label}${t.pointEffect}`}
              disabled={p.disabled} onChange={v => p.onChange(setPointField(pt, loc, 'effect', v))} />
          </RecentMenu>
          {p.nearby && pt.mode === 'new' && (
            <p className="ed-point-warn">{t.nearby(p.nearby.name)}<button type="button" className="ed-link" onClick={() => p.onReuse(p.nearby!.id)}>{t.reuse}</button></p>
          )}
          <p className="ed-point-status">
            {pt.mode === 'new' ? t.statusNew : !edited || p.shared === 0 ? t.statusReuse(p.shared) : null}
          </p>
          {pt.mode === 'existing' && edited && p.shared >= 1 && (
            <div className="ed-scope" role="radiogroup" aria-label={`${label}范围`}>
              {(['shared', 'independent'] as const).map(sc => (
                <label key={sc} className="ed-radio">
                  <input type="radio" name={`scope-${p.role}`} checked={pt.scope === sc} disabled={p.disabled} onChange={() => p.onChange({ ...pt, scope: sc })} />
                  {sc === 'shared' ? t.scopeShared(p.shared) : t.scopeIndependent}
                </label>
              ))}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
