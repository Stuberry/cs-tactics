// P1-T7 filter panel: saved views, per-dimension chips with counts, technique search, group combobox.
import { useMemo, useRef, useState, type ReactNode } from 'react';
import type { Status } from '../../../src-tauri/bindings/Status';
import type { SavedView } from '../../../src-tauri/bindings/SavedView';
import type { TagVM, WorkspaceModel } from '../../model/types';
import { Button, Combobox, Popover, Tag, TextInput } from '../../ui';
import { zh } from '../../text/zh';
import { ALL_STATUSES, type Filter, type OptionCounts } from '../filter/logic';
import './FilterPanel.css';

const t = zh.filter;
const TOP_TECHNIQUES = 8;

export interface ActiveView { readonly id: string; readonly modified: boolean }

export interface FilterPanelProps {
  model: WorkspaceModel;
  filter: Filter;
  counts: OptionCounts;
  onFilter: (f: Filter) => void;
  views: readonly SavedView[];
  activeView: ActiveView | null;
  onApplyView: (v: SavedView) => void;
  onSaveView: (name: string) => void;
  onUpdateView: () => void;
  onManageTags: () => void;
}

interface Opt { readonly id: string; readonly name: string; readonly count: number; readonly on: boolean }

/** Zero-count options go last but stay clickable (P1-T7). */
const zeroLast = (a: Opt, b: Opt) => Number(a.count === 0 && !a.on) - Number(b.count === 0 && !b.on);

function OptChips({ opts, onToggle }: { opts: readonly Opt[]; onToggle: (id: string) => void }) {
  return (
    <div className="fp-chips">
      {opts.map(o => (
        <button key={o.id} type="button" className="fp-chip" data-on={o.on || undefined} data-zero={(o.count === 0 && !o.on) || undefined}
          aria-pressed={o.on} onClick={() => onToggle(o.id)}>
          <span>{o.name}</span><span className="fp-chip-count">{o.count}</span>
        </button>
      ))}
    </div>
  );
}

function Section({ title, onClear, children }: { title: string; onClear: (() => void) | null; children: ReactNode }) {
  return (
    <section className="fp-section">
      <div className="fp-section-head">
        <h3 className="fp-section-title">{title}</h3>
        {onClear && <button type="button" className="fp-clear" onClick={onClear}>{t.clear}</button>}
      </div>
      {children}
    </section>
  );
}

const toggle = <T extends string>(list: readonly T[], v: T): T[] => (list.includes(v) ? list.filter(x => x !== v) : [...list, v]);
const byOrder = (a: TagVM, b: TagVM) => (a.order ?? Infinity) - (b.order ?? Infinity) || a.name.localeCompare(b.name, 'zh');

export function FilterPanel(p: FilterPanelProps) {
  const { model, filter, counts } = p;
  const [techQ, setTechQ] = useState('');
  const [allTech, setAllTech] = useState(false);
  const [naming, setNaming] = useState<string | null>(null);
  const [viewsOpen, setViewsOpen] = useState(false);
  const viewsBtn = useRef<HTMLButtonElement>(null);

  const usage = useMemo(() => {
    const m = new Map<string, number>();
    for (const l of model.lineups) for (const id of l.techniqueIds) m.set(id, (m.get(id) ?? 0) + 1);
    return m;
  }, [model]);

  const dim = (d: 'area' | 'nature') => model.tags.filter(x => x.dimension === d).sort(byOrder)
    .map(x => ({ id: x.id, name: x.name, count: filter.tagIds.includes(x.id) ? counts.result : counts.tags[x.id] ?? 0, on: filter.tagIds.includes(x.id) }))
    .sort(zeroLast);
  const areas = dim('area'), natures = dim('nature');
  const techAll = model.tags.filter(x => x.dimension === 'technique')
    .sort((a, b) => (usage.get(b.id) ?? 0) - (usage.get(a.id) ?? 0) || a.name.localeCompare(b.name, 'zh'));
  const q = techQ.trim().toLowerCase();
  const techMatched = q ? techAll.filter(x => x.name.toLowerCase().includes(q)) : techAll;
  const techShown = q || allTech ? techMatched : techMatched.filter((x, i) => i < TOP_TECHNIQUES || filter.techniqueIds.includes(x.id));
  const techOpts = techShown.map(x => ({ id: x.id, name: x.name, count: filter.techniqueIds.includes(x.id) ? counts.result : counts.techniques[x.id] ?? 0, on: filter.techniqueIds.includes(x.id) })).sort(zeroLast);
  const statusOpts: Opt[] = ALL_STATUSES.map(s => ({ id: s, name: t.status[s], count: counts.statuses[s], on: filter.statuses.includes(s) }));

  const groupNames = useMemo(() => model.groups.map(g => g.name), [model]);
  const group = filter.groupId ? model.groupById.get(filter.groupId) ?? null : null;
  const active = p.activeView ? p.views.find(v => v.id === p.activeView!.id) ?? null : null;
  const viewLabel = active ? (p.activeView!.modified ? t.viewModified(active.name) : active.name) : t.viewNone;

  return (
    <div className="fp" data-noselect>
      <div className="fp-views">
        <button ref={viewsBtn} type="button" className="fp-view-select" aria-haspopup="menu" aria-expanded={viewsOpen}
          disabled={p.views.length === 0} onClick={() => setViewsOpen(o => !o)}>
          <span className="fp-view-label">{t.views}</span><span className="fp-view-name">{viewLabel}</span>
        </button>
        <Popover open={viewsOpen} onClose={() => setViewsOpen(false)} anchorRef={viewsBtn} tail={false} label={t.views}>
          <div className="fp-menu" role="menu" data-floating="">
            {p.views.map(v => (
              <button key={v.id} type="button" role="menuitem" className="fp-menu-item" data-selected={v.id === active?.id || undefined}
                onClick={() => { setViewsOpen(false); p.onApplyView(v); }}>{v.name}</button>
            ))}
          </div>
        </Popover>
        {active && p.activeView?.modified && <Button size="sm" variant="ghost" onClick={p.onUpdateView}>{t.updateView}</Button>}
        {naming === null
          ? <Button size="sm" variant="ghost" onClick={() => setNaming('')}>{t.saveView}</Button>
          : (
            <form className="fp-name" onSubmit={e => { e.preventDefault(); const n = naming.trim(); if (n) { p.onSaveView(n); setNaming(null); } }}>
              <TextInput value={naming} onChange={setNaming} placeholder={t.viewName} aria-label={t.viewName} autoFocus
                onKeyDown={e => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setNaming(null); } }} />
              <Button size="sm" variant="primary" type="submit" disabled={!naming.trim()}>{t.viewSave}</Button>
            </form>
          )}
      </div>

      <Section title={t.areas} onClear={areas.some(o => o.on) ? () => p.onFilter({ ...filter, tagIds: filter.tagIds.filter(id => model.tagById.get(id)?.dimension !== 'area') }) : null}>
        <OptChips opts={areas} onToggle={id => p.onFilter({ ...filter, tagIds: toggle(filter.tagIds, id) })} />
      </Section>
      <Section title={t.natures} onClear={natures.some(o => o.on) ? () => p.onFilter({ ...filter, tagIds: filter.tagIds.filter(id => model.tagById.get(id)?.dimension !== 'nature') }) : null}>
        <OptChips opts={natures} onToggle={id => p.onFilter({ ...filter, tagIds: toggle(filter.tagIds, id) })} />
      </Section>
      <Section title={t.techniques} onClear={filter.techniqueIds.length ? () => p.onFilter({ ...filter, techniqueIds: [] }) : null}>
        <TextInput value={techQ} onChange={setTechQ} placeholder={t.techniqueSearch} aria-label={t.techniqueSearch} className="fp-tech-search" />
        <OptChips opts={techOpts} onToggle={id => p.onFilter({ ...filter, techniqueIds: toggle(filter.techniqueIds, id) })} />
        {!q && !allTech && techAll.length > TOP_TECHNIQUES && (
          <button type="button" className="fp-more" onClick={() => setAllTech(true)}>{t.showAll(techAll.length)}</button>
        )}
      </Section>
      <Section title={t.statuses} onClear={filter.statuses.length ? () => p.onFilter({ ...filter, statuses: [] }) : null}>
        <OptChips opts={statusOpts} onToggle={id => p.onFilter({ ...filter, statuses: toggle(filter.statuses, id as Status) })} />
      </Section>
      <Section title={t.group} onClear={filter.groupId ? () => p.onFilter({ ...filter, groupId: null }) : null}>
        <div className="fp-group">
          {group && <Tag tone={group.kind}>{t.groupKind[group.kind]}</Tag>}
          <Combobox key={filter.groupId ?? ''} strict clearable options={groupNames} value={group?.name ?? ''} placeholder={t.groupPlaceholder} ariaLabel={t.group}
            onCommit={v => { const g = model.groups.find(x => x.name === v); p.onFilter({ ...filter, groupId: g?.id ?? null }); }} />
        </div>
      </Section>
      <div className="fp-foot">
        <button type="button" className="fp-link" onClick={p.onManageTags}>{t.manageTags}</button>
      </div>
    </div>
  );
}
