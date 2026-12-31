// 02 P2-T4 point card (wide: anchored to its marker; narrow: inside the bottom sheet, P5-T3 rule 4).
import { useEffect, useRef, type KeyboardEvent, type MouseEvent, type Ref } from 'react';
import type { Kind, LineupVM, PointVM, WorkspaceModel } from '../../model';
import { Button, Icon, IconButton, Kbd, KindIcon, Segmented, Thumb } from '../../ui';
import { thumbLoader } from '../list/thumbs';
import { zh } from '../../text/zh';
import { zhPeek } from '../../text/zhPeek';
import type { PointRole } from './stack';
import { Inline } from '../authoring/Inline';
import './PointCard.css';

const t = zh.cards;

export interface PointCardProps {
  point: PointVM;
  role: PointRole;
  /** This point's lineups in that role, in list order. */
  rows: readonly LineupVM[];
  /** Lineup counts per role (dual-role switch shows when both > 0). */
  counts: { stand: number; land: number };
  model: WorkspaceModel;
  cursor: number;
  /** 'peek': the hover list next to a marker (no pin/close, always shows its hint). */
  variant: 'float' | 'sheet' | 'peek';
  author: boolean;
  pinned: boolean;
  showHint: boolean;
  titleRef?: Ref<HTMLHeadingElement> | undefined;
  onCursor(index: number): void;
  onOpenLineup(l: LineupVM): void;
  onPoint?: ((id: string, role: PointRole) => void) | undefined;
  onRole(role: PointRole): void;
  onPin(): void;
  onClose(): void;
  onTodo(text: string): void;
  /** Ctrl + click a row: edit that lineup (P3). */
  onEditLineup(l: LineupVM): void;
  /** "打到这里的新道具" / "从这里扔的新道具". */
  onNewHere(): void;
  onStandImage(): void;
  /** P3-T14: the small point editor / delete an unreferenced point. */
  onEditPoint(): void;
  onDeletePoint(): void;
  /** Pointer down on the header (drag a pinned card). */
  onHeaderPointerDown?: ((e: React.PointerEvent<HTMLElement>) => void) | undefined;
}

const kindVar = (k: Kind | 'mixed') => (k === 'mixed' ? 'var(--kind-map-other)' : `var(--kind-map-${k})`);

export function PointGlyph({ role, kinds, size = 22 }: { role: PointRole; kinds: readonly Kind[]; size?: number }) {
  const k: Kind | 'mixed' = kinds.length === 1 ? kinds[0]! : kinds.length ? 'mixed' : 'other';
  if (role === 'stand') return <span className="pc-glyph-ring" style={{ ['--c' as string]: kindVar(k), width: size, height: size }} aria-hidden="true"><span /></span>;
  return (
    <span className="pc-glyph-square" style={{ background: kindVar(k), width: size, height: size }} aria-hidden="true">
      <KindIcon kind={k === 'mixed' ? 'other' : k} size={Math.round(size * 0.62)} />
    </span>
  );
}

const sideText = (s: LineupVM['side']) => (s === 'T' ? 'T' : s === 'CT' ? 'CT' : zh.filter.sideBoth);

export function rowText(l: LineupVM, role: PointRole) {
  const other = role === 'land' ? l.stand : l.land;
  const name = other?.name ?? t.unset;
  const tail = role === 'land' ? l.techniqueNames.join('、') : zh.kinds[l.kind].name;
  const status = zh.filter.status[l.status];
  const second = role === 'land' ? `${t.fromPoint(name)} · ${sideText(l.side)} · ${status}` : `${sideText(l.side)} · ${status}${l.techniqueNames.length ? ` · ${l.techniqueNames.join('、')}` : ''}`;
  return { first: tail ? `${name} ${tail}` : name, second };
}

export function PointCard(p: PointCardProps) {
  const { point, role, rows, cursor } = p;
  const kinds = [...new Set(rows.map(l => l.kind))];

  const rowsRef = useRef<HTMLDivElement>(null);
  // Keep the selected row visible (wheel cycling on the marker moves it).
  useEffect(() => {
    const host = rowsRef.current, el = host?.querySelector<HTMLElement>(`[data-index="${cursor}"]`);
    if (!host || !el) return;
    if (p.variant === 'sheet') host.scrollTo({ left: el.offsetLeft - host.offsetLeft - 0, behavior: 'smooth' });
    else el.scrollIntoView({ block: 'nearest' });
  }, [cursor, p.variant]);

  const click = (l: LineupVM, e: MouseEvent) => {
    if (e.ctrlKey || e.metaKey) { p.onEditLineup(l); return; }
    p.onOpenLineup(l);
  };
  const onRowsKey = (e: KeyboardEvent) => {
    if (!rows.length) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowRight') { e.preventDefault(); p.onCursor((cursor + 1) % rows.length); }
    else if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') { e.preventDefault(); p.onCursor((cursor - 1 + rows.length) % rows.length); }
    else if (e.key === 'Home') { e.preventDefault(); p.onCursor(0); }
    else if (e.key === 'End') { e.preventDefault(); p.onCursor(rows.length - 1); }
    else if (e.key === 'Enter') { e.preventDefault(); const l = rows[cursor]; if (l) { if (e.ctrlKey || e.metaKey) p.onEditLineup(l); else p.onOpenLineup(l); } }
  };
  // Sheet: horizontal scroll settles on a card -> it becomes the selected one.
  const scrollTimer = useRef<number | null>(null);
  const onSheetScroll = () => {
    if (p.variant !== 'sheet') return;
    if (scrollTimer.current) window.clearTimeout(scrollTimer.current);
    scrollTimer.current = window.setTimeout(() => {
      const host = rowsRef.current;
      const first = host?.querySelector<HTMLElement>('[data-index="0"]');
      if (!host || !first) return;
      const step = first.offsetWidth + 8;
      const i = Math.min(rows.length - 1, Math.max(0, Math.round(host.scrollLeft / step)));
      if (i !== cursor) p.onCursor(i);
    }, 120);
  };
  useEffect(() => () => { if (scrollTimer.current) window.clearTimeout(scrollTimer.current); }, []);

  const empty = p.counts.stand + p.counts.land === 0;
  const dual = p.counts.stand > 0 && p.counts.land > 0;
  const sheet = p.variant === 'sheet';
  const peek = p.variant === 'peek';

  return (
    <div className="pc" data-variant={p.variant}>
      <header className="pc-head" onPointerDown={p.onHeaderPointerDown} data-pinned={p.pinned || undefined}>
        <PointGlyph role={role} kinds={kinds} />
        <h2 className="pc-name" tabIndex={-1} ref={p.titleRef}><Inline r={{ type: 'point', id: point.id, field: 'name', from: null }}>{point.name}</Inline></h2>
        <span className="pc-role">{role === 'stand' ? t.roleStand : t.roleLand}</span>
        {!peek && <span className="pc-actions" onPointerDown={e => e.stopPropagation()}>
          {sheet
            ? (p.author && <IconButton icon="edit" size="sm" label={t.editPoint} onClick={p.onEditPoint} />)
            : <IconButton icon="pin" size="sm" label={p.pinned ? t.unpin : t.pin} pressed={p.pinned} onClick={p.onPin} />}
          <IconButton icon="close" size="sm" label={t.close} onClick={p.onClose} />
        </span>}
      </header>
      {dual && (
        <div className="pc-dual">
          <Segmented size="sm" value={role} onChange={v => p.onRole(v as PointRole)} label={t.roleLand}
            options={[{ value: 'land', label: t.asLand(p.counts.land) }, { value: 'stand', label: t.asStand(p.counts.stand) }]} />
        </div>
      )}
      <div className="pc-scroll">
        {point.effect && (
          <div className="pc-effect-wrap">
            <p className="pc-effect"><Inline r={{ type: 'point', id: point.id, field: 'effect', from: null }}>{point.effect}</Inline></p>
          </div>
        )}
        {point.note && !sheet && <p className="pc-note">{t.notePrefix}<Inline r={{ type: 'point', id: point.id, field: 'note', from: null }}>{point.note}</Inline></p>}
        {role === 'stand' && point.standImage && !sheet && (
          <button type="button" className="pc-stand" aria-label={t.standImage} onClick={p.onStandImage}>
            <Thumb load={thumbLoader(point.standImage)} width={298} height={168} kind={kinds[0] ?? 'other'} alt={t.standImage} />
          </button>
        )}
        {empty ? <p className="pc-empty">{t.empty}</p> : (
          <>
            <div className="pc-section">
              <span>{role === 'land' ? t.sectionLand(rows.length) : t.sectionStand(rows.length)}</span>
              {rows.length >= 2 && (sheet ? <span className="pc-section-hint">{t.swipeHint}</span>
                : <span className="pc-section-hint"><Kbd>{t.wheelKey}</Kbd> {t.wheelHint}</span>)}
            </div>
            <div ref={rowsRef} className="pc-rows" role="listbox" tabIndex={0} aria-activedescendant={rows[cursor] ? `pc-row-${rows[cursor].id}` : undefined}
              aria-label={role === 'land' ? t.sectionLand(rows.length) : t.sectionStand(rows.length)} onKeyDown={onRowsKey} onScroll={onSheetScroll}>
              {rows.map((l, i) => {
                const txt = rowText(l, role);
                const target = role === 'stand' ? l.land : l.stand;
                const targetRole = role === 'stand' ? 'land' : 'stand';
                const jumpLabel = role === 'stand' ? '效果点' : '投掷点';
                return (
                  <div key={l.id} id={`pc-row-${l.id}`} className="pc-row" role="option" aria-selected={i === cursor} data-index={i} data-lineup-id={l.id}
                    onPointerEnter={() => { if (!sheet && i !== cursor) p.onCursor(i); }} onClick={e => click(l, e)}>
                    <span className="pc-thumb"><Thumb load={thumbLoader(l.thumb)} width={sheet ? 240 : 60} height={sheet ? 120 : 40} kind={l.kind} alt="" /></span>
                    <span className="pc-row-text">
                      <span className="pc-row-first">{txt.first}</span>
                      <span className="pc-row-second">{txt.second}</span>
                    </span>
                    {target && p.onPoint && p.model.pointById.has(target.id) && (
                      <button type="button" className="pc-jump" aria-label={'转到' + jumpLabel + ' ' + target.name}
                        onKeyDown={e => e.stopPropagation()}
                        onClick={e => { e.stopPropagation(); p.onPoint?.(target.id, targetRole); }}>
                        {jumpLabel}<Icon name="chevronRight" size={12} />
                      </button>
                    )}
                    <span className="pc-dot" data-status={l.status} aria-label={zh.filter.status[l.status]} />
                  </div>
                );
              })}
            </div>
          </>
        )}
      </div>
      {sheet ? (
        <footer className="pc-foot pc-foot-sheet">
          {p.author && <Button onClick={p.onNewHere}><Icon name="plus" size={14} />{(role === 'land' ? t.newHere : t.newFromHere).replace('＋ ', '')}</Button>}
          {empty ? (p.author && <Button onClick={p.onDeletePoint}>{t.deletePoint}</Button>)
            : <Button variant="primary" onClick={() => { const l = rows[cursor]; if (l) p.onOpenLineup(l); }}>{t.viewThis}</Button>}
        </footer>
      ) : p.author && (
        <footer className="pc-foot">
          <button type="button" className="pc-foot-btn" onClick={p.onNewHere}>{role === 'land' ? t.newHere : t.newFromHere}</button>
          <span className="pc-foot-right">
            {empty && <button type="button" className="pc-foot-btn" data-danger onClick={p.onDeletePoint}>{t.deletePoint}</button>}
            <button type="button" className="pc-foot-btn" onClick={p.onEditPoint}><Icon name="edit" size={14} />{t.editPoint}</button>
          </span>
        </footer>
      )}
      {peek ? !empty && <p className="pc-hint">{p.author ? zhPeek.hintAuthor : zhPeek.hint}</p>
        : p.showHint && !sheet && !empty && (p.author ? <p className="pc-hint">{t.hintRead} · <Kbd>Ctrl</Kbd> {t.hintEdit}</p> : <p className="pc-hint">{t.hintRead}</p>)}
    </div>
  );
}
