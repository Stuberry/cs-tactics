// 02 P2-T1..T3: renders the top of the card stack. Wide: point cards anchored to their marker (ui/placement `place()`,
// recomputed every map frame), lineup/group cards docked at the map's right edge. Narrow: the caller puts the
// `variant="sheet"` host inside the bottom sheet.
import { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type MutableRefObject, type Ref } from 'react';
import type { LineupVM, WorkspaceModel } from '../../model/types';
import type { Status } from '../../../src-tauri/bindings/Status';
import { LineupCard } from '../lineup/LineupCard';
import { siblingsOf } from '../lineup/logic';
import { openViewer } from '../lineup/viewer';
import type { MapViewApi } from '../map/MapView';
import type { Insets } from '../map/viewport';
import type { ListSort } from '../list/logic';
import { anchorContainer, anchorToMarker, cardOrigin, positionCard } from './anchor';
import { Tag, toast } from '../../ui';
import { appStore } from '../app';
import { reducedMotion } from '../map/useMapMotion';
import { zh } from '../../text/zh';
import * as St from './stack';
import { dockedRect, POINT_CARD_W, yieldViewport, type Box } from './placement';
import { cardEffects, cursorOf, markerRoleOf, pointRows } from './view';
import { PointCard, PointGlyph } from './PointCard';
import { GroupCard } from '../groups/GroupCard';
import './CardHost.css';

const t = zh.cards;
const YIELD_MS = 220;
const LEAVE_MS = 100;

export interface CardHostHandle { reposition(): void }

export interface CardHostProps {
  model: WorkspaceModel;
  cards: St.CardState;
  variant: 'float' | 'sheet';
  sort: ListSort;
  author: boolean;
  mobile?: boolean | undefined;
  onPresentLineup?: ((l: LineupVM) => void) | undefined;
  showHint: boolean;
  mapApi: MutableRefObject<MapViewApi | null>;
  /** The map area element (positioning context in the float variant). */
  mapArea: () => HTMLElement | null;
  /** Set by the caller when the user pans/zooms; reset here whenever a card opens from the map or list. */
  manualRef: MutableRefObject<boolean>;
  sheetInsets?: Insets | undefined;
  mapCovered?: boolean;
  handle?: Ref<CardHostHandle> | undefined;
  onBackToList?: (() => void) | undefined;
  /** Lineups with a status write in flight (P2-T7). */
  busyIds: ReadonlySet<string>;
  onStatus(l: LineupVM, status: Status): void;
  onVideo(l: LineupVM): void;
  /** P3: open the editor for a lineup (card edit button, Ctrl + click a row). */
  onEditLineup(l: LineupVM): void;
  /** P3: new lineup from a point card (effect point -> land reused, stand -> stand reused). */
  onNewFromPoint(pointId: string, role: St.PointRole): void;
  /** P3-T14. */
  onCopy(l: LineupVM): void;
  onDelete(l: LineupVM): void;
  onEditPoint(pointId: string): void;
  onDeletePoint(pointId: string): void;
  /** P4-T5: the group card's "只看这个合组的道具". */
  onFilterGroup(groupId: string): void;
  /** P4-T3: the group card's 编辑合组 (author mode). */
  onEditGroup(groupId: string): void;
  /** P5-T1 (present mode): a point-card row opens the big view on that point's lineups. */
  onPresentPoint(pointId: string, role: St.PointRole, lineupId: string): void;
  onPresentGroup(groupId: string): void;
}

const upd = (fn: (c: St.CardState) => St.CardState) => appStore.getState().updateCards(fn);
const refKey = (r: St.CardRef) => (r.type === 'point' ? `p:${r.role}:${r.pointId}` : r.type === 'lineup' ? `l:${r.lineupId}` : `g:${r.groupId}`);
const editable = (el: EventTarget | null) => el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || (el instanceof HTMLElement && el.isContentEditable);

export function CardHost(p: CardHostProps) {
  const { model, cards, variant } = p;
  const ref = St.current(cards);
  const depth = cards.stack.length;

  // A stack change must render its destination in the same commit. The old
  // ref is retained only for the brief exit when the entire stack is closed.
  type Frame = { ref: St.CardRef; depth: number; dir: 'fwd' | 'back'; leaving: boolean };
  const last = useRef<Frame | null>(null);
  const [, retire] = useState(0);
  const previous = last.current;
  const samePage = previous && ref && refKey(previous.ref) === refKey(ref) && previous.depth === depth;
  const dir = samePage ? previous.dir : previous && depth < previous.depth ? 'back' : 'fwd';
  const shown: Frame | null = ref ? { ref, depth, dir, leaving: false }
    : previous ? { ...previous, leaving: true } : null;
  useLayoutEffect(() => { last.current = shown; });
  useEffect(() => {
    if (ref || !last.current) return;
    const id = window.setTimeout(() => {
      if (!last.current?.leaving) return;
      last.current = null;
      retire(n => n + 1);
    }, reducedMotion() ? 0 : LEAVE_MS);
    return () => window.clearTimeout(id);
  }, [ref]);

  // A new stack root (open from map/list) re-enables yielding.
  const rootKey = cards.stack[0] ? refKey(cards.stack[0]) : null;
  const openNonce = useRef(0);
  const lastRoot = useRef<St.CardRef | null>(null);
  if (cards.stack[0] !== lastRoot.current) { lastRoot.current = cards.stack[0] ?? null; if (depth === 1) { p.manualRef.current = false; openNonce.current++; } }

  // Focus: title on open/switch; back to the trigger on close (P2-T3).
  const trigger = useRef<Element | null>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const wasOpen = useRef(false);
  useLayoutEffect(() => {
    if (ref && !wasOpen.current) trigger.current = document.activeElement;
    if (!ref && wasOpen.current) {
      const el = trigger.current as HTMLElement | null;
      if (el && el.isConnected && typeof el.focus === 'function') el.focus({ preventScroll: true });
      else (p.mapArea()?.querySelector<HTMLElement>('.map-view'))?.focus({ preventScroll: true });
      trigger.current = null;
    }
    wasOpen.current = !!ref;
  }, [ref]); // eslint-disable-line react-hooks/exhaustive-deps
  const key = ref ? refKey(ref) : null;
  useEffect(() => { if (key) titleRef.current?.focus({ preventScroll: true }); }, [key, depth]);

  // Esc = back (P2-T1).
  useEffect(() => {
    if (!ref) return;
    const on = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || editable(e.target)) return;
      e.preventDefault();
      upd(St.back);
    };
    window.addEventListener('keydown', on);
    return () => window.removeEventListener('keydown', on);
  }, [ref]);

  // ---- positioning (float) ---------------------------------------------------
  const boxRef = useRef<HTMLDivElement>(null);
  const tailRef = useRef<HTMLSpanElement>(null);
  const cardsRef = useRef(cards); cardsRef.current = cards;
  const shownRef = useRef(shown); shownRef.current = shown;

  const reposition = useCallback((moving = false) => {
    const el = boxRef.current, api = p.mapApi.current, s = shownRef.current;
    if (variant !== 'float' || !el || !api || !s) return;
    if (moving && (s.ref.type !== 'point' || cardsRef.current.pinned && cardsRef.current.manualOffset)) return;
    const view = api.getView();
    if (!view) return;
    const { area } = view;
    const c = cardsRef.current;
    const tail = tailRef.current;
    const hideTail = () => { if (tail) tail.style.display = 'none'; };
    if (s.ref.type !== 'point') {
      const d = dockedRect(area, s.ref.type);
      positionCard(el, d.left, d.top); el.style.width = `${d.width}px`; el.style.maxHeight = `${d.maxHeight}px`;
      hideTail();
      return;
    }
    if (c.pinned && c.manualOffset) {
      const container = anchorContainer(area);
      el.style.width = `${POINT_CARD_W}px`;
      el.style.maxHeight = '';
      const size = { width: POINT_CARD_W, height: el.offsetHeight };
      const x = Math.min(Math.max(container.left, c.manualOffset.dx), container.left + container.width - size.width);
      const y = Math.min(Math.max(container.top, c.manualOffset.dy), container.top + Math.max(0, container.height - size.height));
      positionCard(el, x, y); el.style.maxHeight = `${container.height}px`;
      hideTail();
      return;
    }
    const pt = model.pointById.get(s.ref.pointId);
    anchorToMarker({ moving, el, tail, api, area, host: p.mapArea(), pointId: s.ref.pointId, marker: pt && !pt.asLand.length && !pt.asStand.length ? 'point' : markerRoleOf(s.ref.role) });
  }, [variant, p.mapApi, p.mapArea, model]);
  useImperativeHandle(p.handle, () => ({ reposition: () => reposition(true) }), [reposition]);
  const entry = useRef<Animation | null>(null);
  const placed = useRef<string | null>(null);
  useLayoutEffect(() => {
    const el = boxRef.current;
    if (!el || !key) {
      entry.current?.cancel();
      entry.current = null;
      placed.current = null;
      return;
    }
    const changing = key !== placed.current || previous?.depth !== depth;
    // A sibling in the same dock keeps its frame. No geometry read, no
    // second scale animation and no interruption of a pending entry.
    if (placed.current && ref?.type !== 'point' && previous?.ref.type === ref?.type) {
      if (changing) {
        placed.current = key;
        const content = el.firstElementChild;
        content?.getAnimations?.().forEach(a => a.cancel());
        if (!reducedMotion()) content?.animate?.([
          { transform: 'translate3d(' + (dir === 'back' ? -12 : 12) + 'px,0,0)', opacity: .65 },
          { transform: 'none', opacity: 1 },
        ], { duration: 145, easing: 'cubic-bezier(.2,.8,.22,1)' });
      }
      return;
    }
    // Retarget from the position actually on screen, even during a rapid second click.
    const from = changing && placed.current ? el.getBoundingClientRect() : null;
    if (changing) entry.current?.cancel();
    reposition();
    if (!changing) return;
    placed.current = key;
    if (!el.animate || reducedMotion()) return;
    const to = from ? el.getBoundingClientRect() : null;
    const clamp = (px: number) => Math.max(-64, Math.min(64, px));
    const x = from && to ? clamp(from.left - to.left) : el.dataset.mode === 'docked' ? 18 : 0;
    const y = from && to ? clamp(from.top - to.top) : 0;
    entry.current = el.animate([
      { transform: `translate3d(${x}px,${y}px,0) scale(${from ? .985 : .96})`, opacity: from ? .75 : .2 },
      { transform: 'none', opacity: 1 },
    ], { duration: 185, easing: 'cubic-bezier(.2,.8,.22,1)' });
  });
  useEffect(() => {
    const el = boxRef.current;
    if (!el || variant !== 'float') return;
    const ro = new ResizeObserver(() => reposition());
    ro.observe(el);
    const host = p.mapArea();
    if (host) ro.observe(host);
    return () => ro.disconnect();
  }, [variant, reposition, !!shown]); // eslint-disable-line react-hooks/exhaustive-deps

  // ---- yield (P2-T2 让位) -----------------------------------------------------
  const sort = p.sort;
  const effects = cardEffects(cards, model, sort);
  const yieldSig = key && !p.mapCovered ? `${key}|${effects.selectedLineupId ?? ''}|${openNonce.current}|${p.sheetInsets?.bottom ?? 0}` : null;
  useEffect(() => {
    if (!yieldSig) return;
    let id = 0;
    const run = () => {
      const api = p.mapApi.current, view = api?.getView();
      if (!api || !view) return;
      const host = p.mapArea(), el = boxRef.current;
      let card: Box | null = null;
      if (variant === 'float' && host && el) {
        // Use final layout geometry rather than the entry animation's transient transform.
        card = { ...cardOrigin(el), width: el.offsetWidth, height: el.offsetHeight };
      }
      const target = yieldViewport({ vp: view.vp, area: view.area, content: view.content, points: effects.yieldPoints, card, insets: p.sheetInsets, fit: view.fit, manual: p.manualRef.current });
      if (target) api.animateTo(target, YIELD_MS);
    };
    id = requestAnimationFrame(run);
    return () => cancelAnimationFrame(id);
  }, [yieldSig]); // eslint-disable-line react-hooks/exhaustive-deps

  // ---- drag a pinned card ----------------------------------------------------
  const onHeaderPointerDown = (e: React.PointerEvent<HTMLElement>) => {
    const el = boxRef.current;
    if (!cards.pinned || !el || e.button !== 0 || variant !== 'float') return;
    const sx = e.clientX, sy = e.clientY;
    const { left: ox, top: oy } = cardOrigin(el);
    let moved = false;
    const move = (ev: PointerEvent) => {
      const dx = ev.clientX - sx, dy = ev.clientY - sy;
      if (!moved && Math.hypot(dx, dy) < 4) return;
      moved = true;
      if (tailRef.current) tailRef.current.style.display = 'none';
      positionCard(el, ox + dx, oy + dy);
    };
    const up = () => {
      window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up);
      if (moved) {
        const { left: dx, top: dy } = cardOrigin(el);
        upd(c => St.setManualOffset(c, { dx, dy }));
      }
    };
    window.addEventListener('pointermove', move); window.addEventListener('pointerup', up);
  };

  if (!shown) return null;
  const s = shown.ref;
  const docked = s.type !== 'point';
  const body = renderBody();
  if (variant === 'sheet') {
    return (
      <div className="ch-sheet" role="dialog" aria-modal="false" aria-label={labelFor(s)} data-leaving={shown.leaving || undefined}>
        {p.onBackToList && <button type="button" className="ch-back-list" onClick={p.onBackToList}>{p.mobile && depth > 1 ? '‹ 返回上一级' : t.backToList}</button>}
        <div key={`${shown.depth}:${refKey(s)}`} className="ch-content" data-dir={shown.dir}>{body}</div>
      </div>
    );
  }
  return (
    <div ref={boxRef} className="ch card" role="dialog" aria-modal="false" aria-label={labelFor(s)} data-mode={docked ? 'docked' : 'anchored'}
      data-leaving={shown.leaving || undefined} data-pinned={cards.pinned || undefined}>
      <div key={`${shown.depth}:${refKey(s)}`} className="ch-content" data-dir={shown.dir}>{body}</div>
      {!docked && <span ref={tailRef} className="ch-tail" aria-hidden="true" />}
    </div>
  );

  function labelFor(r: St.CardRef) {
    if (r.type === 'point') return t.region(model.pointById.get(r.pointId)?.name ?? '');
    if (r.type === 'lineup') return t.lineupRegion(model.lineupById.get(r.lineupId)?.title ?? '');
    return t.groupRegion(model.groupById.get(r.groupId)?.name ?? '');
  }

  function renderBody() {
    const r = shown!.ref;
    if (r.type === 'point') {
      const point = model.pointById.get(r.pointId);
      if (!point) return null;
      const rows = pointRows(model, r.pointId, r.role, sort);
      const cur = cursorOf(cards, r.pointId, r.role, rows.length);
      return (
        <PointCard point={point} role={r.role} rows={rows} counts={{ stand: point.asStand.length, land: point.asLand.length }} model={model}
          cursor={cur} variant={variant} author={p.author} pinned={cards.pinned} showHint={p.showHint} titleRef={titleRef}
          onCursor={i => upd(c => St.setCursor(c, St.cursorKey(r.pointId, r.role), i))}
          onOpenLineup={l => (p.author || p.mobile ? upd(c => St.push(c, { type: 'lineup', lineupId: l.id })) : p.onPresentPoint(r.pointId, r.role, l.id))}
          onRole={role => upd(c => St.replaceTop(c, { type: 'point', pointId: r.pointId, role }))}
          onPin={() => upd(St.togglePin)} onClose={() => upd(p.mobile ? St.back : St.close)} onTodo={text => toast(text, 'info')}
          onEditLineup={p.onEditLineup} onNewHere={() => p.onNewFromPoint(r.pointId, r.role)}
          onStandImage={() => { if (point.standImage) openViewer([{ media: point.standImage, name: t.standImage }], 0, rows[0]?.kind ?? 'other'); }}
          onEditPoint={() => p.onEditPoint(r.pointId)} onDeletePoint={() => p.onDeletePoint(r.pointId)}
          onHeaderPointerDown={onHeaderPointerDown} />
      );
    }
    return renderDocked(r);
  }

  function renderDocked(r: Exclude<St.CardRef, { type: 'point' }>) {
    const prev = depth >= 2 ? cards.stack[depth - 2] : null;
    const l = r.type === 'lineup' ? model.lineupById.get(r.lineupId) : null;
    const g = r.type === 'group' ? model.groupById.get(r.groupId) : null;
    const title = l?.title ?? g?.name ?? '';
    let source = null;
    if (prev?.type === 'point') {
      const pt = model.pointById.get(prev.pointId);
      const kinds = [...new Set(pointRows(model, prev.pointId, prev.role, sort).map(x => x.kind))];
      source = <button type="button" className="ch-source" onClick={() => upd(c => St.jumpTo(c, depth - 2))}><PointGlyph role={prev.role} kinds={kinds} size={16} />{pt?.name}</button>;
    } else if (prev?.type === 'group') {
      source = <button type="button" className="ch-source" onClick={() => upd(c => St.jumpTo(c, depth - 2))}>{(() => { const pg = model.groupById.get(prev.groupId); return pg ? <><Tag tone={pg.kind}>{zh.filter.groupKind[pg.kind]}</Tag>{pg.name}</> : null; })()}</button>;
    } else if (prev?.type === 'lineup') {
      source = <button type="button" className="ch-source" onClick={() => upd(c => St.jumpTo(c, depth - 2))}>{model.lineupById.get(prev.lineupId)?.title}</button>;
    }
    if (l) {
      return (
        <LineupCard mobile={p.mobile} onPresent={p.onPresentLineup ? () => p.onPresentLineup?.(l) : undefined} lineup={l} model={model} variant={variant} author={p.author} source={source} titleRef={titleRef}
          siblings={siblingsOf(prev, model, sort)} busy={p.busyIds.has(l.id)}
          onSibling={id => upd(c => St.replaceTop(c, { type: 'lineup', lineupId: id }))}
          onPush={ref => upd(c => St.push(c, ref))} onClose={() => upd(p.mobile ? St.back : St.close)} onTodo={text => toast(text, 'info')} onEdit={p.onEditLineup} onCopy={p.onCopy} onDelete={p.onDelete}
          onStatus={st => p.onStatus(l, st)} onVideo={p.onVideo} />
      );
    }
    if (!g) return null;
    return (
      <GroupCard group={g} model={model} variant={variant} author={p.author} pinned={cards.pinned} source={source} titleRef={titleRef}
        onPush={ref => upd(c => St.push(c, ref))} onPin={() => upd(St.togglePin)} onClose={() => upd(p.mobile ? St.back : St.close)} onEdit={() => p.onEditGroup(g.id)}
        onFilterOnly={p.onFilterGroup} onPresent={p.onPresentGroup} onHeaderPointerDown={onHeaderPointerDown} />
    );
  }
}

/** Effects of the open card for the map/list (P1-T6). Re-exported for the workspace. */
export { cardEffects };
