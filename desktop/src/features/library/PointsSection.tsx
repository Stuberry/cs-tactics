// P6-T2 点位: table for one map; sort by name / count; filters; delete points without lineups; row → workspace focused on it.
import { useMemo, useState } from 'react';
import { Button, Dialog, IconButton } from '../../ui';
import { zh } from '../../text/zh';
import { DEFAULT_POINT_SORT, filterPoints, sortPoints, toggleSort, type PointFilter, type PointRow, type PointSort } from './logic';
import { backToWorkspace } from './state';
import { useSettingsPoints, type LibraryApi, type LibraryData } from './useLibraryData';
import './Library.css';

const t = zh.library.points;
const PAGE_SIZE = 16;
const EMPTY: PointRow[] = [];

export function PointsSection({ data, api, initialMapId }: { data: LibraryData; api: LibraryApi; initialMapId: string | null }) {
  const [mapId, setMapId] = useState(() => (initialMapId && data.maps.some(m => m.id === initialMapId) ? initialMapId : data.maps[0]?.id ?? null));
  const [filter, setFilter] = useState<PointFilter>({ noLineups: false, noCoord: false });
  const [sort, setSort] = useState<PointSort>(DEFAULT_POINT_SORT);
  const [removing, setRemoving] = useState<PointRow | null>(null);
  const [page, setPage] = useState(0);
  const { state, reload } = useSettingsPoints(data.kernel, mapId);
  const all = state.s === 'ready' ? state.data : EMPTY;
  const rows = useMemo(() => {
    const filtered = filter.noLineups || filter.noCoord ? filterPoints(all, filter) : all;
    return sort.key === 'name' && sort.dir === 'asc' ? filtered : sortPoints(filtered, sort);
  }, [all, filter, sort]);
  const pages = Math.max(1, Math.ceil(rows.length / PAGE_SIZE));
  const current = Math.min(page, pages - 1);
  const head = (key: PointSort['key'], label: string) => (
    <button type="button" className="lib-sort" data-active={sort.key === key || undefined} aria-label={t.sortBy(label)} onClick={() => { setSort(s => toggleSort(s, key)); setPage(0); }}>
      {label}{sort.key === key ? (sort.dir === 'asc' ? ' ↑' : ' ↓') : ''}
    </button>
  );
  const remove = () => {
    const r = removing; setRemoving(null);
    if (!r) return;
    void api.write(t.remove, x => x.kernel.deleteLocationUnreferenced({ expectedRevision: x.revision, locationId: r.id }), t.removed);
  };
  return (
    <div className="lib-section">
      <h1 className="lib-h1">{zh.library.section.points}</h1>
      <div className="lib-row">
        <label className="lib-check">{t.map}
          <select className="lib-select" value={mapId ?? ''} onChange={e => { setMapId(e.target.value); setPage(0); }}>
            {data.maps.map(m => <option key={m.id} value={m.id}>{m.name}</option>)}
          </select>
        </label>
        <label className="lib-check"><input type="checkbox" checked={filter.noLineups} onChange={e => { setFilter(f => ({ ...f, noLineups: e.target.checked })); setPage(0); }} />{t.filterNoLineups}</label>
        <label className="lib-check"><input type="checkbox" checked={filter.noCoord} onChange={e => { setFilter(f => ({ ...f, noCoord: e.target.checked })); setPage(0); }} />{t.filterNoCoord}</label>
        {state.s === 'ready' && <span className="lib-muted lib-row-grow lib-end">{t.total(rows.length, all.length)}</span>}
      </div>
      <div className="lib-panel">
        {state.s === 'loading' && <p className="lib-hint" role="status">{zh.library.loading}</p>}
        {state.s === 'error' && <div className="lib-row" role="alert">
          <span>{zh.workspace.errorKind[state.error.kind]}</span>
          <Button onClick={() => void reload().catch(() => {})}>{zh.library.retry}</Button>
        </div>}
        {state.s === 'ready' && (rows.length === 0 ? <p className="lib-hint">{t.empty}</p> : (
          <table className="lib-table">
            <thead><tr><th>{head('name', t.name)}</th><th className="lib-num">{head('count', t.count)}</th><th>{t.coord}</th><th aria-label={t.remove} /></tr></thead>
            <tbody>
              {rows.slice(current * PAGE_SIZE, (current + 1) * PAGE_SIZE).map(r => (
                <tr key={r.id} data-point-id={r.id} tabIndex={0} aria-label={`${t.open} ${r.name}`}
                  onClick={() => mapId && backToWorkspace({ mapId, pointId: r.id })}
                  onKeyDown={e => { if (e.key === 'Enter' && mapId) backToWorkspace({ mapId, pointId: r.id }); }}>
                  <td>{r.name}</td>
                  <td className="lib-num">{r.count}</td>
                  <td className="lib-muted">{r.hasCoord ? t.hasCoord : t.noCoord}</td>
                  <td className="lib-num" onClick={e => e.stopPropagation()} onKeyDown={e => e.stopPropagation()}>
                    {!r.hasCoord && <IconButton icon="locate" size="sm" label={`${t.locate} ${r.name}`} onClick={() => mapId && backToWorkspace({ mapId, pointId: r.id, locate: true })} />}
                    {r.count === 0 && <IconButton icon="trash" size="sm" label={`${t.remove} ${r.name}`} onClick={() => setRemoving(r)} />}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ))}
        {pages > 1 && <div className="lib-row">
          <Button size="sm" disabled={current === 0} onClick={() => setPage(current - 1)}>{t.previousPage}</Button>
          <span className="lib-muted">{t.page(current + 1, pages)}</span>
          <Button size="sm" disabled={current + 1 === pages} onClick={() => setPage(current + 1)}>{t.nextPage}</Button>
        </div>}
      </div>
      <Dialog open={!!removing} title={removing ? t.removeTitle(removing.name) : ''} onCancel={() => setRemoving(null)} cancelLabel={zh.library.cancel}
        primary={{ label: t.remove, danger: true, onClick: remove }}>
        <p className="lib-hint">{t.removeBody}</p>
      </Dialog>
    </div>
  );
}
