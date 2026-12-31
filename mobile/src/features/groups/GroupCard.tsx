// 03 P4-T1 group card (docked like the lineup card, width 366; narrow: inside the bottom sheet).
// Rows come from the model; "what is still open" and the map come from the kernel's group view (F-12, ./store).
import { useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode, type Ref } from 'react';
import type { GroupVM, MemberVM, WorkspaceModel } from '../../model/types';
import { Button, Icon, IconButton, KindIcon, Popover, Tag, Tooltip } from '../../ui';
import type { CardRef } from '../cards/stack';
import { Inline } from '../authoring/Inline';
import { zh } from '../../text/zh';
import { pathKey, type Path } from './selection';
import { chooseMember, setRowHover, toggleExpanded, useGroups, type GroupEntry } from './store';
import './GroupCard.css';

const t = zh.groupCard;
const MAX_NEST = 8;

export interface GroupCardProps {
  group: GroupVM;
  model: WorkspaceModel;
  variant: 'float' | 'sheet';
  author: boolean;
  pinned: boolean;
  /** Source tag (the card below in the stack); null hides it. */
  source: ReactNode;
  titleRef?: Ref<HTMLHeadingElement> | undefined;
  onPush(ref: CardRef): void;
  onPin(): void;
  onClose(): void;
  onEdit(): void;
  /** P4-T5: same as picking this group in the filter panel. */
  onFilterOnly(groupId: string): void;
  /** P5-T1: 演示这一组 — the plan's lineups in member order. */
  onPresent(groupId: string): void;
  onHeaderPointerDown?: ((e: PointerEvent<HTMLElement>) => void) | undefined;
}

export function GroupCard(p: GroupCardProps) {
  const g = p.group;
  const entry = useGroups(s => s.entries[g.id]);
  const moreRef = useRef<HTMLSpanElement>(null);
  const [menu, setMenu] = useState(false);
  const incomplete = entry?.view?.incomplete ?? [];
  const open = new Set(incomplete.filter(i => i.reason === 'choiceRequired').map(i => pathKey(i.path)));
  const empty = new Set(incomplete.filter(i => i.reason === 'emptyGroup').map(i => pathKey(i.path)));
  const pending = open.size;
  const canPresent = pending === 0 && entry?.status === 'ready' && (entry.view?.plan.some(o => o.target.type === 'recipe') ?? false);
  const presentTip = pending > 0 ? t.presentBlocked(pending) : null;

  return (
    <div className="gc" data-variant={p.variant} data-kind={g.kind} data-ready={entry && entry.status !== 'loading' ? true : undefined} onMouseLeave={() => setRowHover([])}>
      {p.source && <div className="gc-source">{p.source}</div>}
      <header className="gc-head" onPointerDown={p.onHeaderPointerDown}
        onClick={e => { if ((e.ctrlKey || e.metaKey) && e.target === e.currentTarget) p.onEdit(); }} data-pinned={p.pinned || undefined}>
        <Tag tone={g.kind}>{zh.filter.groupKind[g.kind]}</Tag>
        <h2 className="gc-title" tabIndex={-1} ref={p.titleRef}><Inline r={{ type: 'group', id: g.id, field: 'name' }}>{g.name}</Inline></h2>
        <span className="gc-actions" onPointerDown={e => e.stopPropagation()}>
          <span ref={moreRef}><IconButton icon="more" size="sm" label={t.more} aria-haspopup="menu" aria-expanded={menu} onClick={() => setMenu(o => !o)} /></span>
          {p.variant === 'float' && <IconButton icon="pin" size="sm" label={p.pinned ? zh.cards.unpin : zh.cards.pin} pressed={p.pinned} onClick={p.onPin} />}
          <IconButton icon="close" size="sm" label={zh.cards.close} onClick={p.onClose} />
        </span>
        <Popover open={menu} onClose={() => setMenu(false)} anchorRef={moreRef} label={t.more} tail={false}>
          <div className="gc-menu" role="menu">
            <button type="button" role="menuitem" className="gc-menu-item" onClick={() => { setMenu(false); p.onFilterOnly(g.id); }}>
              <Icon name="filter" size={14} />{t.filterOnly}
            </button>
          </div>
        </Popover>
      </header>
      {pending > 0 && <div className="gc-warn" role="status"><Icon name="alert" size={14} />{t.incomplete(pending)}</div>}
      {entry?.status === 'tooLarge' && <div className="gc-warn" role="status"><Icon name="alert" size={14} />{t.tooLarge}</div>}
      {entry?.status === 'error' && <div className="gc-warn" role="status"><Icon name="alert" size={14} />{t.loadFailed}</div>}
      <div className="gc-scroll">
        {g.brief && <p className="gc-brief"><Inline r={{ type: 'group', id: g.id, field: 'brief' }} block>{g.brief}</Inline></p>}
        <h3 className="gc-section" data-kind={g.kind}>{g.kind === 'combo' ? t.together(g.members.length) : t.pickOne(g.members.length)}</h3>
        {g.members.length === 0
          ? <p className="gc-empty">{t.emptyRoot}</p>
          : <Rows card={p} entry={entry} group={g} path={[]} trail={[g.id]} open={open} empty={empty} />}
      </div>
      <footer className="gc-foot">
        {presentTip ? (
          <Tooltip text={presentTip}>
            <Button variant="primary" size="sm" icon="play" disabled aria-label={t.present} title={presentTip}>{t.present}</Button>
          </Tooltip>
        ) : <Button variant="primary" size="sm" icon="play" disabled={!canPresent} onClick={() => p.onPresent(g.id)}>{t.present}</Button>}
        {p.author && <Button variant="ghost" size="sm" icon="edit" onClick={p.onEdit}>{t.edit}</Button>}
      </footer>
    </div>
  );
}

interface RowsProps { card: GroupCardProps; entry: GroupEntry | undefined; group: GroupVM; path: Path; trail: readonly string[]; open: ReadonlySet<string>; empty: ReadonlySet<string> }

function Rows({ card, entry, group, path, trail, open, empty }: RowsProps) {
  const { model } = card;
  const rootId = trail[0]!;
  const chosen = group.kind === 'variant' ? entry?.selections.get(pathKey(path))?.memberIndex ?? null : null;
  const activate = (fn: () => void) => (e: KeyboardEvent) => {
    if (e.target !== e.currentTarget || (e.key !== 'Enter' && e.key !== ' ')) return;
    e.preventDefault(); fn();
  };
  const lead = (m: MemberVM, pos: number, name: string) => group.kind === 'variant'
    ? <button type="button" className="gc-radio" role="radio" aria-checked={chosen === m.index} aria-label={t.choose(name)} disabled={!entry || entry.status === 'tooLarge'}
        onClick={() => chooseMember(model, rootId, path, m.index)} />
    : <span className="gc-num" data-nested={path.length > 0 || undefined}>{pos + 1}</span>;
  const noteRef = (m: MemberVM) => ({ type: 'group' as const, id: group.id, field: `memberNote:${m.index}` as const });

  return (
    <ul className="gc-rows" data-nested={path.length > 0 || undefined} role={group.kind === 'variant' ? 'radiogroup' : undefined} aria-label={path.length ? group.name : t.members}>
      {group.members.map((m, pos) => {
        const rowPath = [...path, m.index], key = pathKey(rowPath);
        const selected = chosen === m.index;
        if (m.target.type === 'lineup') {
          const l = model.lineupById.get(m.target.id);
          if (!l) return <li key={key} className="gc-row" data-missing><span className="gc-row-main"><span className="gc-text"><span className="gc-line">{t.missing}</span></span></span></li>;
          const push = () => card.onPush({ type: 'lineup', lineupId: l.id });
          const fallback = [l.stand?.name, l.techniqueNames.join(zh.lineup.joiner)].filter(Boolean).join(t.joiner);
          return (
            <li key={key} className="gc-row" data-path={key} data-lineup-id={l.id} data-selected={selected || undefined} onMouseEnter={() => setRowHover([l.id])}>
              {lead(m, pos, l.title)}
              <div className="gc-row-main" role="button" tabIndex={0} onClick={push} onKeyDown={activate(push)}>
                <span className="gc-kind" style={{ ['--k' as string]: `var(--kind-${l.kind})` }}><KindIcon kind={l.kind} size={14} /></span>
                <span className="gc-text">
                  <span className="gc-name">{l.title}</span>
                  {(m.note || fallback) && <span className="gc-line"><Inline r={noteRef(m)}>{m.note || fallback}</Inline></span>}
                </span>
                <Icon name="chevronRight" size={14} className="gc-go" />
              </div>
            </li>
          );
        }
        const sub = model.groupById.get(m.target.id);
        if (!sub) return null;
        const canNest = trail.length < MAX_NEST && !trail.includes(sub.id);
        const expanded = canNest && !!entry?.expanded?.has(key);
        const needs = open.has(key);
        const pick = sub.kind === 'variant' ? entry?.selections.get(key) : undefined;
        const pickedMember = pick ? sub.members.find(x => x.index === pick.memberIndex) : undefined;
        const pickedName = pickedMember ? (pickedMember.target.type === 'lineup' ? model.lineupById.get(pickedMember.target.id)?.title : model.groupById.get(pickedMember.target.id)?.name) : undefined;
        const push = () => card.onPush({ type: 'group', groupId: sub.id });
        const line = m.note || (needs ? t.needChoice : pickedName) || '';
        return (
          <li key={key} className="gc-item">
            <div className="gc-row" data-path={key} data-group-id={sub.id} data-selected={selected || undefined} data-warn={needs || undefined} onMouseEnter={() => setRowHover(sub.lineupIdsDeep)}>
              {lead(m, pos, sub.name)}
              <button type="button" className="gc-expand" aria-expanded={expanded} disabled={!canNest || sub.members.length === 0}
                aria-label={expanded ? t.collapse(sub.name) : t.expand(sub.name)} onClick={() => toggleExpanded(rootId, key)}>
                <Icon name={expanded ? 'chevronDown' : 'chevronRight'} size={14} />
              </button>
              <div className="gc-row-main" role="button" tabIndex={0} onClick={push} onKeyDown={activate(push)}>
                <Tag tone={sub.kind}>{zh.filter.groupKind[sub.kind]}</Tag>
                <span className="gc-text">
                  <span className="gc-name">{sub.name}</span>
                  {line && <span className="gc-line" data-warn={(needs && !m.note) || undefined}><Inline r={noteRef(m)}>{line}</Inline></span>}
                </span>
                {empty.has(key) || sub.members.length === 0 ? <span className="gc-empty-tag">{t.empty}</span> : <span className="gc-count">{t.count(sub.lineupIdsDeep.length)}</span>}
                <Icon name="chevronRight" size={14} className="gc-go" />
              </div>
            </div>
            {expanded && <Rows card={card} entry={entry} group={sub} path={rowPath} trail={[...trail, sub.id]} open={open} empty={empty} />}
          </li>
        );
      })}
    </ul>
  );
}
