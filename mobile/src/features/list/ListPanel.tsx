// P1-T10 list panel (wide) and its sheet body (narrow, P5-T3 rule 3).
import { memo, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from 'react';
import type { Status } from '../../../src-tauri/bindings/Status';
import type { LineupVM } from '../../model/types';
import { Button, Icon, IconButton, KindIcon, Popover, Skeleton, Tag, Thumb, Tooltip, VirtualList, type VirtualListHandle } from '../../ui';
import { zh } from '../../text/zh';
import { LIST_SORTS, type ListSort } from './logic';
import { lineupMeta, type EmptyKind, type GroupRow, type ListRow } from '../workspace/logic';
import { thumbLoader } from './thumbs';
import './ListPanel.css';

const t = zh.list;
const ROW_H = 68;
const PLAIN_LIMIT = 22;
const SCROLL_TOP_GAP = 80;

export type ListTab = 'lineups' | 'groups';

export interface ListPanelProps {
  scrollMemory?: { current: number } | undefined;
  /** Follow a map-opened card once its entry animation has settled. */
  followCard?: boolean | undefined;
  variant: 'panel' | 'sheet';
  /** Sheet only: two-column cards or single-column rows. */
  columns?: 1 | 2 | undefined;
  tab: ListTab;
  onTab: (t: ListTab) => void;
  rows: readonly ListRow[];
  lineupCount: number;
  groups: readonly GroupRow[];
  sort: ListSort;
  onSort: (s: ListSort) => void;
  collapsed?: boolean | undefined;
  onCollapse?: ((c: boolean) => void) | undefined;
  /** "93 / 187" shown by the title when the tray hides it (compact). */
  resultNote?: string | null | undefined;
  loading: boolean;
  empty: { kind: EmptyKind; q: string } | null;
  selectedId: string | null;
  busyIds: ReadonlySet<string>;
  /** `edit` = Ctrl/⌘ + click or Ctrl + Enter (README 4.4). */
  onOpen: (l: LineupVM, edit?: boolean) => void;
  /** Keyboard row move (selection only, no card); falls back to `onOpen`. */
  onSelect?: ((l: LineupVM) => void) | undefined;
  onHover: (l: LineupVM | null) => void;
  onCycleStatus?: ((l: LineupVM) => void) | undefined;
  emptyMapActionLabel?: string | undefined;
  onEmptyAction: (kind: EmptyKind) => void;
  onOpenGroup: (groupId: string) => void;
  /** P4-T4 entry 1 (author mode): the 合组 tab's plus -> pick 变体 / 组合 first. */
  onNewGroup?: ((kind: 'variant' | 'combo') => void) | undefined;
}

const sideTag = (side: LineupVM['side']) =>
  side === 'T' ? <Tag tone="t">T</Tag> : side === 'CT' ? <Tag tone="ct">CT</Tag> : <Tag tone="neutral">{zh.filter.sideBoth}</Tag>;

function StatusDot({ status, busy, onClick }: { status: Status; busy: boolean; onClick: () => void }) {
  const name = zh.filter.status[status];
  return (
    <Tooltip text={t.statusTip(name)}>
      <button type="button" className="lp-status" data-status={status} aria-label={t.statusTip(name)} disabled={busy} tabIndex={-1}
        onClick={e => { e.stopPropagation(); onClick(); }}>
        <span className="lp-status-dot" />
      </button>
    </Tooltip>
  );
}

function LineupBody({ l }: { l: LineupVM }) {
  const meta = lineupMeta(l);
  return (
    <>
      <span className="lp-title" title={l.title}>{l.title}</span>
      <span className="lp-meta">
        <span className="lp-kind" style={{ color: `var(--kind-${l.kind})` }}><KindIcon kind={l.kind} size={13} /></span>
        {sideTag(l.side)}
        {meta && <span className="lp-meta-text">{meta}</span>}
        {(!l.stand || !l.land) && <span className="lp-unlocated">{t.unlocated}</span>}
      </span>
    </>
  );
}

// Scrolling or changing the open card should only update rows whose data,
// selection or pending status changed. Event handlers use the latest callbacks.
const LineupRow = memo(function LineupRow({ l, cards, selected, busy, actions, editable }: {
  l: LineupVM; cards: boolean; selected: boolean; busy: boolean; actions: RefObject<ListPanelProps>; editable: boolean;
}) {
  return (
    <div className={cards ? 'lp-card' : 'lp-row'} role="option" aria-selected={selected} data-row-id={l.id}
      data-selected={selected || undefined}
      onClick={e => actions.current.onOpen(l, e.ctrlKey || e.metaKey)} onMouseEnter={() => actions.current.onHover(l)} onMouseLeave={() => actions.current.onHover(null)}>
      <span className="lp-thumb"><Thumb load={thumbLoader(l.thumb)} width={cards ? 240 : 72} height={cards ? 120 : 48} kind={l.kind} alt="" /></span>
      <span className="lp-text"><LineupBody l={l} /></span>
      {editable
        ? <StatusDot status={l.status} busy={busy} onClick={() => actions.current.onCycleStatus?.(l)} />
        : <span className="lp-status" data-status={l.status} aria-label={zh.filter.status[l.status]} role="img"><span className="lp-status-dot" /></span>}
    </div>
  );
});

export function ListPanel(p: ListPanelProps) {
  const actions = useRef(p);
  useLayoutEffect(() => { actions.current = p; });
  const listRef = useRef<HTMLDivElement>(null);
  const vlist = useRef<VirtualListHandle>(null);
  const sortBtn = useRef<HTMLButtonElement>(null);
  const newBtn = useRef<HTMLSpanElement>(null);
  const [newOpen, setNewOpen] = useState(false);
  const [sortOpen, setSortOpen] = useState(false);
  const getLineups = () => p.rows.filter((r): r is Extract<ListRow, { type: 'lineup' }> => r.type === 'lineup');
  const virtual = p.rows.length > PLAIN_LIMIT && (p.variant === 'panel' || p.columns !== 2);
  const cards = p.variant === 'sheet' && p.columns === 2;

  // Keep the selected row visible: 80px from the top when it was out of view.
  useEffect(() => {
    if (!p.selectedId || p.tab !== 'lineups') return;
    if (virtual) {
      const i = p.rows.findIndex(r => r.key === p.selectedId);
      if (i < 0) return;
      const follow = () => vlist.current?.scrollToIndex(i, 'nearest');
      if (!p.followCard) { follow(); return; }
      // Wait until the 220 ms map move has settled before decoding a new window of rows.
      const id = window.setTimeout(follow, 240);
      return () => window.clearTimeout(id);
    }
    const box = listRef.current, el = box?.querySelector<HTMLElement>(`[data-row-id="${CSS.escape(p.selectedId)}"]`);
    if (!box || !el) return;
    const top = el.offsetTop - box.offsetTop, bottom = top + el.offsetHeight;
    if (top < box.scrollTop || bottom > box.scrollTop + box.clientHeight) box.scrollTop = Math.max(0, top - SCROLL_TOP_GAP);
  }, [p.selectedId, p.tab, virtual, p.followCard, p.rows]); // eslint-disable-line react-hooks/exhaustive-deps

  const onKey = (e: KeyboardEvent) => {
    if (p.tab !== 'lineups') return;
    const lineupRows = getLineups();
    if (lineupRows.length === 0) return;
    const i = lineupRows.findIndex(r => r.key === p.selectedId);
    let next = -1;
    if (e.key === 'ArrowDown') next = i < 0 ? 0 : Math.min(lineupRows.length - 1, i + 1);
    else if (e.key === 'ArrowUp') next = i < 0 ? 0 : Math.max(0, i - 1);
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = lineupRows.length - 1;
    else if (e.key === 'Enter' && i >= 0) { e.preventDefault(); p.onOpen(lineupRows[i]!.lineup, e.ctrlKey || e.metaKey); return; }
    else if (e.key === ' ' && i >= 0 && p.onCycleStatus) { e.preventDefault(); p.onCycleStatus(lineupRows[i]!.lineup); return; }
    else return;
    e.preventDefault();
    if (p.onSelect) p.onSelect(lineupRows[next]!.lineup); else p.onOpen(lineupRows[next]!.lineup);
  };

  const renderRow = (r: ListRow): ReactNode => {
    if (r.type === 'header') return <div className="lp-header" role="presentation">{r.label}</div>;
    const l = r.lineup;
    return <LineupRow l={l} cards={cards} selected={p.selectedId === l.id} busy={p.busyIds.has(l.id)}
      actions={actions} editable={!!p.onCycleStatus} />;
  };

  if (p.variant === 'panel' && p.collapsed) {
    return (
      <aside className="lp" data-collapsed aria-label={t.panel}>
        <IconButton icon="chevronLeft" label={t.expand} onClick={() => p.onCollapse?.(false)} />
        <span className="lp-strip-text">{t.stripLabel(p.lineupCount)}</span>
      </aside>
    );
  }

  const emptyText = p.empty?.kind === 'map' ? t.emptyMap : p.empty?.kind === 'search' ? t.emptySearch(p.empty.q) : t.emptyFilter;
  const emptyAction = p.empty?.kind === 'map' ? t.emptyMapAction : p.empty?.kind === 'search' ? t.emptySearchAction : t.emptyFilterAction;

  let body: ReactNode;
  if (p.loading) {
    body = <div className="lp-skeleton">{Array.from({ length: 6 }, (_, i) => (
      <div key={i} className="lp-row" aria-hidden="true"><Skeleton width={72} height={48} /><span className="lp-text"><Skeleton width="70%" height={14} /><Skeleton width="45%" height={12} /></span></div>
    ))}</div>;
  } else if (p.tab === 'groups') {
    body = p.groups.length === 0 ? <div className="lp-empty">{p.onNewGroup ? t.emptyGroupsAuthor : t.emptyGroups}</div> : (
      <div className="lp-scroll" role="listbox" aria-label={t.tabGroups}>
        {p.groups.map(g => (
          <div key={g.group.id} className="lp-group" role="option" aria-selected={false} onClick={() => p.onOpenGroup(g.group.id)}>
            <Tag tone={g.group.kind}>{zh.filter.groupKind[g.group.kind]}</Tag>
            <span className="lp-text">
              <span className="lp-title">{g.group.name}</span>
              <span className="lp-meta">
                {g.kinds.map(k => <span key={k} className="lp-kind" style={{ color: `var(--kind-${k})` }}><KindIcon kind={k} size={13} /></span>)}
                <span className="lp-meta-text">{t.groupMeta(g.group.side === 'both' ? zh.filter.sideBoth : g.group.side, g.group.kind === 'combo' ? t.groupTogether : t.groupPick(g.group.members.length))}</span>
              </span>
            </span>
            <span className="lp-group-count">{g.pass !== g.total ? t.passCount(g.pass, g.total) : g.total}</span>
          </div>
        ))}
      </div>
    );
  } else if (p.empty) {
    body = (
      <div className="lp-empty">
        <p>{emptyText}</p>
        <Button size="sm" variant={p.empty.kind === 'map' ? 'primary' : 'default'} onClick={() => p.onEmptyAction(p.empty!.kind)}>{p.empty.kind === 'map' ? p.emptyMapActionLabel ?? emptyAction : emptyAction}</Button>
      </div>
    );
  } else if (virtual) {
    body = (
      <div className="lp-scroll lp-vscroll" tabIndex={0} onKeyDown={onKey} role="presentation">
        <VirtualList ref={vlist} role="listbox" scrollMemory={p.scrollMemory} rowKey={i => p.rows[i]!.key} count={p.rows.length} rowHeight={ROW_H} height="100%" label={t.tabLineups} renderRow={i => renderRow(p.rows[i]!)} />
      </div>
    );
  } else {
    body = (
      <div ref={listRef} className="lp-scroll" data-cards={cards || undefined} tabIndex={0} role="listbox" aria-label={t.tabLineups} onKeyDown={onKey}>
        {p.rows.map(r => <div key={r.key} className="lp-slot" data-type={r.type}>{renderRow(r)}</div>)}
      </div>
    );
  }

  return (
    <aside className="lp" data-variant={p.variant} aria-label={t.panel}>
      <div className="lp-head">
        <div className="lp-tabs" role="tablist">
          <button type="button" role="tab" className="lp-tab" aria-selected={p.tab === 'lineups'} onClick={() => p.onTab('lineups')}>
            {t.tabLineups}<span className="lp-tab-count">{p.lineupCount}</span>
          </button>
          <button type="button" role="tab" className="lp-tab" aria-selected={p.tab === 'groups'} onClick={() => p.onTab('groups')}>
            {t.tabGroups}<span className="lp-tab-count">{p.groups.length}</span>
          </button>
        </div>
        {p.resultNote && <span className="lp-result">{p.resultNote}</span>}
        {p.tab === 'groups' && p.onNewGroup && <>
          <span ref={newBtn}><IconButton icon="plus" size="sm" label={t.newGroup} aria-haspopup="menu" aria-expanded={newOpen} onClick={() => setNewOpen(o => !o)} /></span>
          <Popover open={newOpen} onClose={() => setNewOpen(false)} anchorRef={newBtn} tail={false} label={t.newGroup}>
            <div className="lp-menu" role="menu">
              {(['variant', 'combo'] as const).map(k => (
                <button key={k} type="button" role="menuitem" className="lp-menu-item" data-new-group={k} onClick={() => { setNewOpen(false); p.onNewGroup?.(k); }}>{zh.filter.groupKind[k]}</button>
              ))}
            </div>
          </Popover>
        </>}
        <button ref={sortBtn} type="button" className="lp-sort" aria-haspopup="menu" aria-expanded={sortOpen} aria-label={t.sort} onClick={() => setSortOpen(o => !o)}>
          {t.sorts[p.sort]}<Icon name="chevronDown" size={13} />
        </button>
        <Popover open={sortOpen} onClose={() => setSortOpen(false)} anchorRef={sortBtn} tail={false} label={t.sort}>
          <div className="lp-menu" role="menu">
            {LIST_SORTS.map(s => (
              <button key={s} type="button" role="menuitemradio" aria-checked={s === p.sort} className="lp-menu-item" data-selected={s === p.sort || undefined}
                onClick={() => { setSortOpen(false); p.onSort(s); }}>{t.sorts[s]}</button>
            ))}
          </div>
        </Popover>
        {p.variant === 'panel' && <IconButton icon="chevronRight" size="sm" label={t.collapse} onClick={() => p.onCollapse?.(true)} />}
      </div>
      {body}
    </aside>
  );
}
