import { useState } from 'react';
import type { Coordinate } from '../../../src-tauri/bindings/Coordinate';
import type { Kind } from '../../../src-tauri/bindings/Kind';
import { KindIcon } from '../../ui';
import { zh } from '../../text/zh';
import { zhDrawing as labels } from '../../text/zhDrawing';
import { nearestLineups, searchLineups, type LineupIndex, type LineupRefInfo } from './lineupRefs';

export interface LineupGroupOption { readonly id: string; readonly name: string; readonly lineupIds: readonly string[] }

const KINDS: readonly Kind[] = ['smoke', 'flash', 'molotov', 'he'];
const percent = (distance: number) => (distance * 100).toFixed(1);
const sideText = (side: LineupRefInfo['side']) => (side === 'both' ? zh.filter.sideBoth : side);

function Row({ info, extra, checked, onHover, onClick, disabled }: {
  info: LineupRefInfo; extra?: string | undefined; checked?: boolean | undefined; disabled?: boolean | undefined;
  onHover(id: string | null): void; onClick(): void;
}) {
  return (
    <li>
      <button type="button" role={checked === undefined ? undefined : 'checkbox'} aria-checked={checked} disabled={disabled}
        onPointerEnter={() => onHover(info.id)} onPointerLeave={() => onHover(null)} onFocus={() => onHover(info.id)} onBlur={() => onHover(null)} onClick={onClick}>
        {checked !== undefined && <span className="map-lineup-check" aria-hidden="true">{checked ? '☑' : '☐'}</span>}
        <span className="map-lineup-kind" style={{ color: `var(--kind-${info.kind})` }}><KindIcon kind={info.kind} size={15} /></span>
        <span className="map-lineup-title">{info.title}</span>
        <small>{sideText(info.side)}{extra ? ` · ${extra}` : ''}</small>
      </button>
    </li>
  );
}

interface NearestProps {
  index: LineupIndex;
  kind: Kind;
  throwAt: Coordinate | null;
  effectAt: Coordinate | null;
  onCanvas: ReadonlySet<string>;
  /** Names of existing points the new lineup would reuse, if any. */
  reuse: { stand: string | null; land: string | null };
  onHover(id: string | null): void;
  onPick(id: string): void;
  onCreate(): void;
  onClear(): void;
}

/** Default mode: pick throw and effect positions, confirm, then choose the nearest lineup or create one. */
export function NearestPanel(p: NearestProps) {
  const [confirmed, setConfirmed] = useState<string | null>(null);
  const key = JSON.stringify([p.kind, p.throwAt, p.effectAt]);
  const shown = confirmed === key;
  const ranked = shown ? nearestLineups(p.index, p.kind, p.throwAt, p.effectAt) : [];
  const fmt = (c: Coordinate | null) => (c ? `${(c.x * 100).toFixed(1)}%, ${(c.y * 100).toFixed(1)}%` : labels.unset);
  const reused = [p.reuse.stand, p.reuse.land].filter((name): name is string => !!name);
  return (
    <section className="map-lineup-panel" aria-label={labels.lineupKind(zh.kinds[p.kind].name)}
      onKeyDown={event => { if (event.key === 'Enter' && !shown && (p.throwAt || p.effectAt)) { event.preventDefault(); setConfirmed(key); } }}>
      <header><KindIcon kind={p.kind} size={16} /><span>{labels.aimHint}</span></header>
      <dl>
        <div><dt>{labels.throwAt}</dt><dd>{fmt(p.throwAt)}</dd></div>
        <div><dt>{labels.effectAt}</dt><dd>{fmt(p.effectAt)}</dd></div>
      </dl>
      {!shown ? (
        <div className="map-lineup-actions">
          <button type="button" onClick={p.onClear} disabled={!p.throwAt && !p.effectAt}>{labels.clearAim}</button>
          <button type="button" className="map-lineup-primary" disabled={!p.throwAt && !p.effectAt} onClick={() => setConfirmed(key)}>{labels.confirm}</button>
        </div>
      ) : <>
        <h3>{labels.nearest(zh.kinds[p.kind].name)}</h3>
        <ul className="map-lineup-list">
          {ranked.map(({ info, distance }) => <Row key={info.id} info={info} extra={p.onCanvas.has(info.id) ? labels.alreadyIn : labels.distance(percent(distance))}
            onHover={p.onHover} onClick={() => p.onPick(info.id)} />)}
          {ranked.length === 0 && <li className="map-lineup-empty">{labels.noNearest}</li>}
          <li>
            <button type="button" className="map-lineup-create" onClick={p.onCreate}>
              <span aria-hidden="true">＋</span><span className="map-lineup-title">{labels.createAndRef}</span>
              {reused.length > 0 && <small>{reused.map(labels.reusePoint).join('，')}</small>}
            </button>
          </li>
        </ul>
        <div className="map-lineup-actions"><button type="button" onClick={p.onClear}>{labels.clearAim}</button></div>
      </>}
    </section>
  );
}

interface LibraryProps {
  index: LineupIndex;
  groups: readonly LineupGroupOption[];
  recent: readonly string[];
  selected: readonly string[];
  onCanvas: ReadonlySet<string>;
  onSelected(ids: string[]): void;
  onHover(id: string | null): void;
  onInsert(ids: string[]): void;
  onClose(): void;
}

/** Optional mode: search the lineup library (or click ghosts on the map), tick several and insert them. */
export function LibraryPanel(p: LibraryProps) {
  const [query, setQuery] = useState('');
  const [kind, setKind] = useState<Kind | null>(null);
  const results = searchLineups(p.index, query, kind).slice(0, 60);
  const words = query.trim().toLowerCase();
  const groups = p.groups.filter(g => !words || g.name.toLowerCase().includes(words)).slice(0, 8);
  const recent = p.recent.map(id => p.index.get(id)).filter((info): info is LineupRefInfo => !!info).slice(0, 4);
  const toggle = (id: string) => p.onSelected(p.selected.includes(id) ? p.selected.filter(x => x !== id) : [...p.selected, id]);
  const insert = p.selected.filter(id => !p.onCanvas.has(id));
  return (
    <section className="map-lineup-panel" aria-label={labels.lineupLibrary}>
      <header><span>{labels.pickOnMap}</span></header>
      <input type="search" aria-label={labels.search} placeholder={labels.search} value={query} onChange={event => setQuery(event.target.value)} />
      <div className="map-lineup-kinds" role="group" aria-label={zh.filter.kinds}>
        <button type="button" aria-pressed={kind === null} onClick={() => setKind(null)}>{labels.allKinds}</button>
        {KINDS.map(k => <button key={k} type="button" aria-pressed={kind === k} aria-label={zh.kinds[k].name} title={zh.kinds[k].name} onClick={() => setKind(kind === k ? null : k)}>
          <KindIcon kind={k} size={14} /></button>)}
      </div>
      <ul className="map-lineup-list">
        {!words && !kind && recent.length > 0 && <li className="map-lineup-sub">{labels.recent}</li>}
        {!words && !kind && recent.map(info => <Row key={`r:${info.id}`} info={info} checked={p.selected.includes(info.id)} disabled={p.onCanvas.has(info.id)}
          extra={p.onCanvas.has(info.id) ? labels.alreadyIn : undefined} onHover={p.onHover} onClick={() => toggle(info.id)} />)}
        {!words && !kind && recent.length > 0 && <li className="map-lineup-sub" />}
        {results.map(info => <Row key={info.id} info={info} checked={p.selected.includes(info.id)} disabled={p.onCanvas.has(info.id)}
          extra={p.onCanvas.has(info.id) ? labels.alreadyIn : undefined} onHover={p.onHover} onClick={() => toggle(info.id)} />)}
        {!kind && groups.length > 0 && <li className="map-lineup-sub">{labels.groups}</li>}
        {!kind && groups.map(g => {
          const ids = g.lineupIds.filter(id => p.index.has(id));
          const all = ids.length > 0 && ids.every(id => p.selected.includes(id) || p.onCanvas.has(id));
          return <li key={`g:${g.id}`}><button type="button" role="checkbox" aria-checked={all} disabled={ids.length === 0}
            onClick={() => p.onSelected(all ? p.selected.filter(id => !ids.includes(id)) : [...new Set([...p.selected, ...ids])])}>
            <span className="map-lineup-check" aria-hidden="true">{all ? '☑' : '☐'}</span>
            <span className="map-lineup-title">{g.name}</span><small>{labels.groupCount(ids.length)}</small>
          </button></li>;
        })}
      </ul>
      <div className="map-lineup-actions">
        <button type="button" onClick={p.onClose}>{labels.closePanel}</button>
        <button type="button" className="map-lineup-primary" disabled={insert.length === 0} onClick={() => p.onInsert(insert)}>{labels.insertN(insert.length)}</button>
      </div>
    </section>
  );
}
