// P1-T9 search box + instant results (three groups, 5 each). `/` focuses; Esc clears, then blurs.
import { useMobileBack } from '../../platform/mobileBack';
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import type { WorkspaceModel } from '../../model/types';
import { Icon, IconButton, KindIcon, Thumb } from '../../ui';
import { zh } from '../../text/zh';
import { searchAll, type Snippet } from '../filter/search';
import type { Filter } from '../filter/logic';
import { isEditableTarget } from '../app/hotkeys';
import { thumbLoader } from '../list/thumbs';
import './SearchBox.css';

const t = zh.search;
const DEBOUNCE_MS = 150;

export type SearchOpen =
  | { readonly type: 'lineup'; readonly id: string }
  | { readonly type: 'point'; readonly id: string }
  | { readonly type: 'group'; readonly id: string };

export interface SearchBoxProps {
  model: WorkspaceModel;
  filter: Filter;
  onQuery: (q: string) => void;
  onOpen: (target: SearchOpen) => void;
  /** Below 1400px: an icon that expands leftwards into a 320px floating input. */
  iconMode: boolean;
  narrow: boolean;
}

function Snip({ s }: { s: Snippet }) {
  const parts: ReactNode[] = [];
  let at = 0;
  s.ranges.forEach(([a, b], i) => {
    if (a > at) parts.push(s.text.slice(at, a));
    parts.push(<b key={i}>{s.text.slice(a, b)}</b>);
    at = b;
  });
  parts.push(s.text.slice(at));
  return <span className="search-snip">{s.clippedStart && '…'}{parts}{s.clippedEnd && '…'}</span>;
}

export function SearchBox({ model, filter, onQuery, onOpen, iconMode, narrow }: SearchBoxProps) {
  const [text, setText] = useState(filter.q);
  const [focused, setFocused] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [active, setActive] = useState(-1);
  const input = useRef<HTMLInputElement>(null);
  const composing = useRef(false);
  const timer = useRef<number | undefined>(undefined);
  const lastSent = useRef(filter.q);

  // External changes (clear filter, map switch) win over the local draft.
  useEffect(() => { if (filter.q !== lastSent.current) { lastSent.current = filter.q; setText(filter.q); } }, [filter.q]);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  const send = (q: string, now = false) => {
    window.clearTimeout(timer.current);
    const go = () => { lastSent.current = q; onQuery(q); };
    if (now) go(); else timer.current = window.setTimeout(go, DEBOUNCE_MS);
  };
  const change = (v: string) => { setText(v); setActive(-1); if (!composing.current) send(v); };

  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key !== '/' || e.ctrlKey || e.metaKey || e.altKey || isEditableTarget(e.target)) return;
      e.preventDefault();
      setExpanded(true);
      requestAnimationFrame(() => input.current?.focus());
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const results = useMemo(() => searchAll(model, text, filter), [model, text, filter]);
  const flat: SearchOpen[] = [
    ...results.lineups.map(h => ({ type: 'lineup' as const, id: h.lineup.id })),
    ...results.points.map(h => ({ type: 'point' as const, id: h.point.id })),
    ...results.groups.map(h => ({ type: 'group' as const, id: h.group.id })),
  ];
  useMobileBack('search', focused || expanded, () => {
    input.current?.blur();
    setExpanded(false);
    if (text) { setText(''); send('', true); }
  });
  const showResults = focused && text.trim() !== '';
  const open = (target: SearchOpen | undefined) => { if (target) { send(text, true); onOpen(target); input.current?.blur(); } };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!flat.length) return;
      const d = e.key === 'ArrowDown' ? 1 : -1;
      setActive(a => (a < 0 ? (d > 0 ? 0 : flat.length - 1) : (a + d + flat.length) % flat.length));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      open(flat[active >= 0 ? active : 0]);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      if (text) { setText(''); send('', true); } else input.current?.blur();
    }
  };

  const idx = (type: SearchOpen['type'], id: string) => flat.findIndex(f => f.type === type && f.id === id);
  const row = (target: SearchOpen, body: ReactNode) => {
    const i = idx(target.type, target.id);
    return (
      <li key={`${target.type}:${target.id}`} role="option" id={`search-opt-${i}`} aria-selected={i === active} className="search-row"
        data-active={i === active || undefined} onMouseDown={e => e.preventDefault()} onMouseEnter={() => setActive(i)} onClick={() => open(target)}>
        {body}
      </li>
    );
  };

  const floating = iconMode && (expanded || focused || text !== '');
  if (iconMode && !floating) {
    return <IconButton icon="search" label={t.placeholder} onClick={() => { setExpanded(true); requestAnimationFrame(() => input.current?.focus()); }} />;
  }

  return (
    <div className="search" data-floating-input={floating || undefined} data-narrow={narrow || undefined}>
      <div className="search-box">
        <Icon name="search" size={15} />
        <input ref={input} className="search-input" value={text} placeholder={t.placeholder} aria-label={t.placeholder}
          role="combobox" aria-expanded={showResults} aria-controls="search-results" aria-activedescendant={active >= 0 ? `search-opt-${active}` : undefined}
          autoFocus={floating}
          onChange={e => change(e.target.value)}
          onCompositionStart={() => { composing.current = true; }}
          onCompositionEnd={e => { composing.current = false; change(e.currentTarget.value); }}
          onFocus={() => setFocused(true)} onBlur={() => { setFocused(false); setExpanded(false); }} onKeyDown={onKeyDown} />
        {text
          ? <button type="button" className="search-clear" aria-label={t.clear} onMouseDown={e => e.preventDefault()} onClick={() => { setText(''); send('', true); }}><Icon name="close" size={13} /></button>
          : !floating && <kbd className="search-kbd">/</kbd>}
      </div>
      {showResults && (
        <div className="search-results" id="search-results" role="listbox" aria-label={t.placeholder}>
          {flat.length === 0 && <div className="search-none">{t.none}</div>}
          {results.lineups.length > 0 && <div className="search-group-title">{t.lineups}</div>}
          <ul className="search-list">
            {results.lineups.map(h => row({ type: 'lineup', id: h.lineup.id }, (
              <>
                <Thumb load={thumbLoader(h.lineup.thumb)} width={48} height={32} kind={h.lineup.kind} />
                <span className="search-main"><span className="search-title">{h.lineup.title}</span>{!h.titleHit && <Snip s={h.snippet} />}</span>
              </>
            )))}
          </ul>
          {results.points.length > 0 && <div className="search-group-title">{t.points}</div>}
          <ul className="search-list">
            {results.points.map(h => row({ type: 'point', id: h.point.id }, (
              <>
                <span className="search-point" data-role={h.point.asLand.length ? 'effect' : 'throw'} aria-hidden="true" />
                <span className="search-main"><span className="search-title">{h.point.name}</span>{h.field !== 'name' && <Snip s={h.snippet} />}</span>
                <span className="search-meta">{t.lineupCount(h.lineupCount)}</span>
              </>
            )))}
          </ul>
          {results.groups.length > 0 && <div className="search-group-title">{t.groups}</div>}
          <ul className="search-list">
            {results.groups.map(h => row({ type: 'group', id: h.group.id }, (
              <>
                <span className="search-group-icon" data-kind={h.group.kind}><KindIcon kind={model.lineupById.get(h.group.lineupIdsDeep[0] ?? '')?.kind ?? 'other'} size={14} /></span>
                <span className="search-main"><span className="search-title">{h.group.name}</span>{h.field !== 'name' && <Snip s={h.snippet} />}</span>
                <span className="search-meta">{zh.filter.groupKind[h.group.kind]}</span>
              </>
            )))}
          </ul>
        </div>
      )}
    </div>
  );
}
