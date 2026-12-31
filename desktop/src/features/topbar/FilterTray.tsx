// P1-T7: the filter tray, an inset box inside the top bar. Normal, compact (1100–1279) and narrow (P5-T3) variants.
import { useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { zhRail } from '../../text/zhRail';
import type { Kind } from '../../../src-tauri/bindings/Kind';
import { Chip, Icon, KindIcon, Popover, Segmented, Tooltip } from '../../ui';
import { zh } from '../../text/zh';
import { hasConditions, isTypeShownActive, MAIN_KINDS, typeClick, type Filter, type FilterSide, type OptionCounts } from '../filter/logic';
import { clearConditions, type ConditionChip, type Layout } from '../workspace/logic';
import './FilterTray.css';

const t = zh.filter;
const CHIPS_SHOWN = 2;

export interface FilterTrayProps {
  layout: Layout;
  filter: Filter;
  counts: OptionCounts;
  /** Kinds with a button: the four main kinds plus decoy / other when the map has them. */
  kinds: readonly Kind[];
  chips: readonly ConditionChip[];
  prefill: string | null;
  onFilter: (f: Filter) => void;
  onNew: () => void;
  renderPanel: () => ReactNode;
}

export function FilterTray(p: FilterTrayProps) {
  const { layout, filter, counts } = p;
  const panelAnchor = useRef<HTMLButtonElement>(null);
  const [panelOpen, setPanelOpen] = useState(false);
  const compact = layout !== 'wide';
  const chipsInline = compact ? [] : p.chips.slice(0, CHIPS_SHOWN);
  const folded = p.chips.length - chipsInline.length;
  const badge = compact ? p.chips.length : 0;
  const any = hasConditions(filter);

  const kindClick = (k: Kind, e: MouseEvent) => p.onFilter(typeClick(filter, k, { shift: e.shiftKey, availableKinds: p.kinds }));

  const scrolling = (
    <>
      <div className="tray-kinds" role="group" aria-label={t.kinds}>
        <button type="button" className="tray-all" data-on={filter.kinds.length === 0 || undefined} aria-pressed={filter.kinds.length === 0}
          aria-label={zhRail.allKinds} onClick={() => p.onFilter({ ...filter, kinds: [] })}>{zhRail.all}</button>
        {p.kinds.map(k => {
          const on = isTypeShownActive(filter, k);
          return (
            <button key={k} type="button" className="tray-kind" data-on={on || undefined} aria-pressed={on}
              aria-label={`${zh.kinds[k].name} ${counts.kinds[k]}`} title={zh.kinds[k].name} onClick={e => kindClick(k, e)}>
              <span className="tray-kind-icon" style={on ? { color: `var(--kind-${k})` } : undefined}><KindIcon kind={k} size={18} /></span>
              {!compact && <span className="tray-kind-count">{counts.kinds[k]}</span>}
            </button>
          );
        })}
      </div>
      {/* Keeps the kinds' "全部" apart from the side switch's own "全部". */}
      <span className="tray-sep" aria-hidden="true" />
      <Segmented label={t.side} value={filter.side} onChange={v => p.onFilter({ ...filter, side: v as FilterSide })}
        options={[{ value: 'all', label: t.sideAll }, { value: 'T', label: t.sideT }, { value: 'CT', label: t.sideCT }]} />
      <button ref={panelAnchor} type="button" className="tray-filter" aria-haspopup="dialog" aria-expanded={panelOpen}
        data-open={panelOpen || undefined} onClick={() => setPanelOpen(o => !o)}>
        <Icon name="filter" size={15} />
        <span>{t.button}</span>
        {badge > 0 && <span className="tray-badge">{badge}</span>}
      </button>
      {chipsInline.map(c => (
        <Chip key={c.key} variant="on" onClear={() => p.onFilter(c.without)} clearLabel={t.clearOne(c.label)}>{c.label}</Chip>
      ))}
      {folded > 0 && !compact && <Chip variant="outline" onClick={() => setPanelOpen(true)}>{t.more(folded)}</Chip>}
      {!compact && (
        any
          ? <Tooltip text={t.clearAll}><button type="button" className="tray-result" data-clickable onClick={() => p.onFilter(clearConditions(filter))}>{t.result(counts.result, counts.total)}</button></Tooltip>
          : <span className="tray-result">{t.result(counts.result, counts.total)}</span>
      )}
    </>
  );

  const showSub = !compact && p.prefill !== null;
  const newBtn = (
    <button type="button" className="tray-new" data-two-line={showSub || undefined} title={compact && p.prefill ? p.prefill : undefined} onClick={p.onNew}>
      <Icon name="plus" size={16} />
      <span className="tray-new-text">
        <span className="tray-new-title">{t.newLineup}</span>
        {showSub && <span className="tray-new-sub">{p.prefill}</span>}
      </span>
    </button>
  );

  return (
    <div className="tray" data-layout={layout} role="group" aria-label={zh.filter.tray}>
      <div className="tray-scroll">{scrolling}</div>
      <span className="tray-sep" aria-hidden="true" />
      {newBtn}
      <Popover open={panelOpen} onClose={() => setPanelOpen(false)} anchorRef={panelAnchor} label={t.panel} tail={false}>
        {p.renderPanel()}
      </Popover>
    </div>
  );
}
