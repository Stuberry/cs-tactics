// 02 P2-T5 lineup card (docked at the map's right edge; narrow: inside the bottom sheet).
import { useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode, type Ref } from 'react';
import type { LineupVM, MediaRef, WorkspaceModel } from '../../model/types';
import type { Status } from '../../../src-tauri/bindings/Status';
import { IconButton, Icon, KindIcon, Segmented, Tag, Thumb } from '../../ui';
import { imageKey } from '../../query';
import { ProgressiveImage } from './ProgressiveImage';
import { thumbLoader } from '../list/thumbs';
import { PointGlyph } from '../cards/PointCard';
import type { CardRef } from '../cards/stack';
import { zh } from '../../text/zh';
import { zhCards2 as c2 } from '../../text/zhCards2';
import { capped, galleryItems, parseSteps, pointCounts, type GalleryItem } from './logic';
import { fileName, formatClock, videoPlatform } from './video';
import { openViewer, type ViewerImage } from './viewer';
import { Inline } from '../authoring/Inline';
import { InlineImage } from '../authoring/InlineImage';
import { inlineKey, type InlineRef, type RecipeField } from '../authoring/logic';
import { useAuthoring } from '../authoring/store';
import './LineupCard.css';

const t = zh.lineup;
const GROUP_MAX = 2;
const STATUSES: readonly Status[] = ['new', 'learning', 'mastered'];

export interface LineupCardProps {
  lineup: LineupVM;
  model: WorkspaceModel;
  variant: 'float' | 'sheet';
  author: boolean;
  /** Ids of the siblings (rows of the card below); "i / n" shows when ≥ 2. */
  siblings: readonly string[];
  busy: boolean;
  titleRef?: Ref<HTMLHeadingElement> | undefined;
  onSibling(lineupId: string): void;
  onPush(ref: CardRef): void;
  /** Closes only this level (St.back). */
  onBack(): void;
  onTodo(text: string): void;
  /** Open the full editor for this lineup (P3). */
  onEdit(l: LineupVM): void;
  /** P3-T14 copy / delete (author mode). */
  onCopy(l: LineupVM): void;
  onDelete(l: LineupVM): void;
  onStatus(status: Status): void;
  onVideo(l: LineupVM): void;
}

export const itemName = (g: GalleryItem) => {
  const base = t.purpose[g.purpose] ?? t.purpose.extra!;
  return g.n === null ? base : t.numbered(base, g.n);
};

export function LineupCard(p: LineupCardProps) {
  const l = p.lineup;
  const items = useMemo(() => galleryItems(l.images), [l.images]);
  const viewer: ViewerImage[] = useMemo(() => items.map(g => ({ media: g.media, name: itemName(g) })), [items]);
  // The aim image is what a player checks first, so it opens big; the rest sit in the strip.
  const aim = Math.max(0, items.findIndex(g => g.purpose === 'aim'));
  // Keep the dock, title and its keyboard focus while switching lineups.
  // Each lineup starts at its aim image and the top of the scroll area.
  const [choice, choose] = useState<{ id: string; aim: number; index: number } | null>(null);
  const idx = choice?.id === l.id && choice.aim === aim ? choice.index : aim;
  const setIdx = (index: number) => choose({ id: l.id, aim, index });
  const scroller = useRef<HTMLDivElement>(null);
  const scrolled = useRef(false);
  useLayoutEffect(() => {
    if (scrolled.current && scroller.current) scroller.current.scrollTop = 0;
    scrolled.current = false;
    choose(null);
  }, [l.id, aim]);
  const cur = Math.min(idx, Math.max(0, items.length - 1));

  const steps = parseSteps(l.steps);
  const counts = pointCounts(l, p.model);
  const standPt = l.stand ? p.model.pointById.get(l.stand.id) : undefined;
  const landPt = l.land ? p.model.pointById.get(l.land.id) : undefined;
  const sibIndex = p.siblings.indexOf(l.id);
  const showSib = sibIndex >= 0 && p.siblings.length >= 2;
  const step = (d: number) => { if (!showSib) return; const n = p.siblings.length; const id = p.siblings[(sibIndex + d + n) % n]; if (id) p.onSibling(id); };
  const onKey = (e: KeyboardEvent) => {
    if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
    if (e.target instanceof HTMLElement && e.target.closest('[role="radiogroup"], [role="group"]')) return;
    if (e.key === 'ArrowUp') { e.preventDefault(); step(-1); }
    else if (e.key === 'ArrowDown') { e.preventDefault(); step(1); }
  };

  const tags: ReactNode[] = [
    ...l.techniqueNames.map(n => <Tag key={`t:${n}`}>{n}</Tag>),
    ...l.areaNames.map(n => <Tag key={`a:${n}`}>{n}</Tag>),
    ...l.natureNames.map(n => <Tag key={`n:${n}`}>{n}</Tag>),
  ];
  const groups = capped(l.groupIds.map(id => p.model.groupById.get(id)).filter(g => !!g), GROUP_MAX);
  const own: [string, string, RecipeField][] = [];
  if (l.effects.length) own.push([t.effects, l.effects.join(t.joiner), 'effects']);
  if (l.techniqueDetail) own.push([t.detail, l.techniqueDetail, 'techniqueDetail']);
  if (l.notes) own.push([t.notes, l.notes, 'notes']);
  if (l.source) own.push([t.source, l.source, 'source']);
  const rf = (field: RecipeField) => ({ type: 'lineup' as const, id: l.id, field });
  // Shift + Enter on a step opens an empty line after it (P3-T15 table).
  const inlineInsert = (n: number) => Array.from({ length: n + 1 }, (_, i) => <InsertSlot key={`ins:${i}`} r={rf(`stepInsert:${i}`)} />);
  const v = l.video;
  const hasVideo = !!v && (v.kind === 'local' ? !!v.file : !!v.url);

  return (
    <div className="lc" data-variant={p.variant} onKeyDown={onKey}>
      <header className="lc-head" onClick={e => { if ((e.ctrlKey || e.metaKey) && e.target === e.currentTarget) p.onEdit(l); }}>
        <IconButton icon="chevronLeft" size="sm" label={c2.back} onClick={p.onBack} />
        {showSib && (
          <span className="lc-sib">
            <span className="lc-sib-n">{t.siblingIndex(sibIndex + 1, p.siblings.length)}</span>
            <IconButton icon="chevronUp" size="sm" label={t.prevSibling} onClick={() => step(-1)} />
            <IconButton icon="chevronDown" size="sm" label={t.nextSibling} onClick={() => step(1)} />
          </span>
        )}
        <span className="lc-actions">
          <IconButton icon="edit" size="sm" label={zh.cards.editLineup} onClick={() => p.onEdit(l)} />
          {p.author && <>
            <IconButton icon="copy" size="sm" label={t.copy} onClick={() => p.onCopy(l)} />
            <IconButton icon="trash" size="sm" label={t.del} onClick={() => p.onDelete(l)} />
          </>}
        </span>
      </header>
      <div className="lc-scroll" ref={scroller} onScroll={e => { scrolled.current = e.currentTarget.scrollTop > 0; }}>
        <h2 className="lc-title" tabIndex={-1} ref={p.titleRef}><Inline r={rf('title')} block>{l.title}</Inline></h2>
        <div className="lc-tags">
          <span className="lc-kind" style={{ ['--k' as string]: `var(--kind-${l.kind})` }}><KindIcon kind={l.kind} size={12} />{zh.kinds[l.kind].name}</span>
          {l.side === 'T' ? <Tag tone="t">T</Tag> : l.side === 'CT' ? <Tag tone="ct">CT</Tag> : <Tag>{zh.filter.sideBoth}</Tag>}
          {tags}
        </div>

        {items.length > 0 && (
          <section className="lc-gallery" aria-label={t.images}>
            <div className="lc-big">
              <InlineImage key={l.id} r={{ lineupId: l.id, owner: items[cur]!.owner, purpose: items[cur]!.purpose, media: items[cur]!.media }}>
                <button type="button" className="lc-big-btn" aria-label={viewer[cur]!.name} onClick={() => openViewer(viewer, cur, l.kind, setIdx)}>
                  <ProgressiveImage key={imageKey(items[cur]!.media)} className="lc-big-img" media={items[cur]!.media} />
                </button>
              </InlineImage>
              <span className="lc-badge lc-big-label">{cur + 1} {viewer[cur]!.name}</span>
              {items.length > 1 && (
                <span className="lc-big-nav">
                  <button type="button" aria-label={t.prev} onClick={() => setIdx((cur - 1 + items.length) % items.length)}><Icon name="chevronLeft" size={14} /></button>
                  <button type="button" aria-label={t.next} onClick={() => setIdx((cur + 1) % items.length)}><Icon name="chevronRight" size={14} /></button>
                </span>
              )}
            </div>
            {items.length > 1 && (
              <div key={l.id} className="lc-strip" data-scroll={items.length > 5 || undefined}>
                {items.map((g, i) => (
                  <button key={`${imageKey(g.media)}:${i}`} type="button" className="lc-strip-item" aria-current={i === cur || undefined} aria-label={viewer[i]!.name} onClick={() => setIdx(i)}>
                    <Thumb load={thumbLoader(g.media)} width={76} height={52} kind={l.kind} alt="" />
                    <span className="lc-badge">{i + 1} {viewer[i]!.name}</span>
                  </button>
                ))}
              </div>
            )}
          </section>
        )}

        {(steps.length > 0 || l.moveImage) && (
          <section className="lc-how">
            <h3 className="lc-h">{t.howTo}</h3>
            <div className="lc-how-body">
              {l.moveImage && (
                <button type="button" className="lc-move" aria-label={t.moved} onClick={() => openViewer([{ media: l.moveImage as MediaRef, name: t.moved }], 0, l.kind)}>
                  <Thumb load={thumbLoader(l.moveImage)} width={104} height={66} kind={l.kind} alt="" />
                  <span className="lc-badge">{t.moved}</span>
                </button>
              )}
              {steps.length > 0 && (
                <ol className="lc-steps">
                  {steps.map((s, i) => <li key={i}><span className="lc-step-n">{i + 1}</span><span className="lc-step-t"><Inline r={rf(`step:${i}`)} block>{s}</Inline></span></li>)}
                  {inlineInsert(steps.length)}
                </ol>
              )}
            </div>
          </section>
        )}

        <section className="lc-points">
          <PointRow glyph={<PointGlyph role="stand" kinds={[l.kind]} size={18} />} name={l.stand?.name ?? null} line={t.standLine(standPt?.note ?? null)}
            pointId={l.stand?.id ?? null} lineupId={l.id} lineField="note"
            action={l.stand ? { text: counts.standOthers > 0 ? t.moreHere(counts.standOthers) : '投掷点 ›', go: () => p.onPush({ type: 'point', pointId: l.stand!.id, role: 'stand' }) } : null} />
          <PointRow glyph={<PointGlyph role="land" kinds={[l.kind]} size={18} />} name={l.land?.name ?? null} line={t.landLine(landPt?.effect ?? null)}
            pointId={l.land?.id ?? null} lineupId={l.id} lineField="effect"
            action={l.land ? { text: t.waysHere(counts.landTotal), go: () => p.onPush({ type: 'point', pointId: l.land!.id, role: 'land' }) } : null} />
        </section>

        {own.map(([h, text, f]) => (
          <section key={h} className="lc-field"><h3 className="lc-h">{h}</h3><p className="lc-field-text"><Inline r={rf(f)} block>{text}</Inline></p></section>
        ))}

        {(hasVideo || groups.shown.length > 0) && (
          <div className="lc-meta">
            {hasVideo ? (
              <button type="button" className="lc-video" onClick={() => p.onVideo(l)}>
                <Icon name="play" size={13} />
                <span>{v!.kind === 'local' ? fileName(v!.file ?? '') : t.platform[videoPlatform(v!.url)]}</span>
                {v!.start != null && v!.start > 0 && <span className="lc-video-time"><Inline r={rf('videoStart')}>{formatClock(v!.start)}</Inline></span>}
                <span aria-hidden="true">↗</span>
              </button>
            ) : <span />}
            <span className="lc-groups">
              {groups.shown.map(g => (
                <button key={g.id} type="button" className="lc-group" onClick={() => p.onPush({ type: 'group', groupId: g.id })}>
                  <Tag tone={g.kind}>{zh.filter.groupKind[g.kind]}</Tag>{g.name}
                </button>
              ))}
              {groups.rest > 0 && <Tag>{t.moreTags(groups.rest)}</Tag>}
            </span>
          </div>
        )}
      </div>
      <footer className="lc-foot">
        <span className="lc-foot-label">{t.status}</span>
        <Segmented key={l.id} size="sm" label={t.status} value={l.status} disabled={p.busy} onChange={s => { if (s !== l.status) p.onStatus(s as Status); }}
          options={STATUSES.map(s => ({ value: s, label: <span className="lc-status" data-status={s}>{s === l.status && <span className="lc-status-dot" />}{zh.filter.status[s]}</span> }))} />
      </footer>
    </div>
  );
}

function PointRow({ glyph, name, line, action, pointId, lineupId, lineField }: { glyph: ReactNode; name: string | null; line: string; action: { text: string; go(): void } | null; pointId: string | null; lineupId: string; lineField: 'note' | 'effect' }) {
  const pr = (field: 'name' | 'note' | 'effect') => ({ type: 'point' as const, id: pointId!, field, from: lineupId });
  return (
    <div className="lc-point" data-unset={name === null || undefined} data-linked={!!action || undefined}
      onClick={e => {
        if (!action || e.ctrlKey || e.metaKey || (e.target as Element).closest('button, input, textarea, [contenteditable=true]')) return;
        if (!window.getSelection()?.toString()) action.go();
      }}>
      {glyph}
      <span className="lc-point-text">
        <span className="lc-point-name">{pointId ? <Inline r={pr('name')}>{name ?? t.unset}</Inline> : t.unset}</span>
        {name !== null && pointId && <span className="lc-point-line"><Inline r={pr(lineField)}>{line}</Inline></span>}
      </span>
      {action && <button type="button" className="lc-point-go" onClick={action.go}>{action.text}</button>}
    </div>
  );
}

function InsertSlot({ r }: { r: Extract<InlineRef, { type: 'lineup' }> }) {
  const on = useAuthoring(s => s.inline?.key === inlineKey(r));
  return on ? <li className="lc-step-insert"><span className="lc-step-n">+</span><span className="lc-step-t"><Inline r={r} block>{''}</Inline></span></li> : null;
}
