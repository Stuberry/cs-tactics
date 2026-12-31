// 04 P5-T2 big-image presentation: fills the area below the top bar (always dark, data-theme pinned), left column =
// mini map + playlist, right = big image, thumb strip, title, 怎么扔 (移动后位置 first), effect / stand note.
// Ctrl + click on texts = P3-T15 inline edit in place; presenting continues (P5-T1).
import { useEffect, useMemo, useRef, useState } from 'react';
import type { LineupVM, MediaRef, WorkspaceModel } from '../../model/types';
import type { Status } from '../../../src-tauri/bindings/Status';
import { Icon, Kbd, KindIcon, Tag, Thumb } from '../../ui';
import { imageCache, imageKey } from '../../query';
import { thumbLoader } from '../list/thumbs';
import { appStore, useApp, type Presenting } from '../app';
import { Inline } from '../authoring/Inline';
import { itemName } from '../lineup/LineupCard';
import { ProgressiveImage } from '../lineup/ProgressiveImage';
import { openViewer, viewerStore } from '../lineup/viewer';
import { formatClock, videoPlatform } from '../lineup/video';
import { isEditableTarget } from '../app/hotkeys';
import { zh } from '../../text/zh';
import { howTo, miniView, navigate, presentImages, startImage, type PresentKey } from './logic';
import './BigView.css';

const t = zh.present;

export interface BigViewProps {
  model: WorkspaceModel;
  presenting: Presenting;
  mapName: string;
  /** Null when the map has no reference size: the background's natural size is used instead (never stretched). */
  referenceWidth: number | null;
  referenceHeight: number | null;
  background: MediaRef | null;
  onExit(): void;
  /** Mini-map click: leave the big view and locate this lineup on the main map. */
  onLocate(l: LineupVM): void;
  mobile?: boolean | undefined;
  onStatus(l: LineupVM, status: Status): void;
  onVideo(l: LineupVM): void;
}

export function BigView(p: BigViewProps) {
  const { model, presenting: pr } = p;
  const lineups = useMemo(() => pr.playlist.map(id => model.lineupById.get(id) ?? null), [pr.playlist, model]);
  const l = lineups[pr.index] ?? null;
  const items = useMemo(() => (l ? presentImages(l) : []), [l]);
  const img = Math.min(pr.imageIndex, Math.max(0, items.length - 1));
  const [bounce, setBounce] = useState<{ edge: 'start' | 'end'; n: number } | null>(null);
  const [flash, setFlash] = useState<{ text: string; n: number } | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [floatBig, setFloatBig] = useState(false);
  const listRef = useRef<HTMLOListElement>(null);
  const editing = useApp(s => s.task.kind !== 'none');

  useEffect(() => { setExpanded(false); }, [l?.id]);
  useEffect(() => { listRef.current?.querySelector('[aria-current="true"]')?.scrollIntoView({ block: 'nearest' }); }, [pr.index]);
  useEffect(() => { if (!flash) return; const h = setTimeout(() => setFlash(null), 1200); return () => clearTimeout(h); }, [flash]);

  const go = (index: number, imageIndex?: number) => {
    const target = lineups[index];
    appStore.getState().presentGo(index, imageIndex ?? (target ? startImage(presentImages(target)) : 0));
  };
  const viewerImages = items.map(g => ({ media: g.media, name: itemName(g) }));
  const toggleMastered = () => {
    if (!l || p.mobile) return;
    const next: Status = l.status === 'mastered' ? 'learning' : 'mastered';
    p.onStatus(l, next);
    setFlash(f => ({ text: next === 'mastered' ? t.mastered : t.learning, n: (f?.n ?? 0) + 1 }));
  };

  const rootRef = useRef<HTMLDivElement>(null);
  const keyRef = useRef<(e: KeyboardEvent) => void>(() => {});
  keyRef.current = e => {
    // P7-T2: the big view covers the workspace, so Tab cycles inside it.
    if (e.key === 'Tab' && rootRef.current && !viewerStore.getState().open && !document.querySelector('.dialog-backdrop')) {
      const f = Array.from(rootRef.current.querySelectorAll<HTMLElement>('button, [href], input, textarea, select, [tabindex]:not([tabindex="-1"])')).filter(x => !x.hasAttribute('disabled') && x.getClientRects().length);
      const a = document.activeElement as HTMLElement | null, inside = !!a && rootRef.current.contains(a);
      if (f.length && (!inside || (e.shiftKey ? a === f[0] : a === f[f.length - 1]))) { e.preventDefault(); (e.shiftKey ? f[f.length - 1] : f[0])!.focus(); }
      return;
    }
    if (viewerStore.getState().open || document.querySelector('.dialog-backdrop') || isEditableTarget(e.target) || e.ctrlKey || e.metaKey || e.altKey) return;
    if (editing) return;
    const stop = () => { e.preventDefault(); e.stopPropagation(); };
    if (e.key === 'Escape') { stop(); p.onExit(); return; }
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight' || e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      stop();
      const r = navigate({ ...pr, imageIndex: img }, e.key as PresentKey,
        i => { const x = lineups[i]; return x ? presentImages(x).length : 0; },
        i => { const x = lineups[i]; return x ? startImage(presentImages(x)) : 0; });
      if (r.bounce) { if (e.key === 'ArrowUp' || e.key === 'ArrowDown') setBounce(b => ({ edge: r.bounce!, n: (b?.n ?? 0) + 1 })); return; }
      appStore.getState().presentGo(r.index, r.imageIndex);
      return;
    }
    if (e.key === ' ') { stop(); toggleMastered(); return; }
    if (e.key === 'Enter' && l && items.length) { stop(); openViewer(viewerImages, img, l.kind, i => appStore.getState().presentImage(i)); }
  };
  useEffect(() => {
    const on = (e: KeyboardEvent) => keyRef.current(e);
    window.addEventListener('keydown', on, true);
    return () => window.removeEventListener('keydown', on, true);
  }, []);

  const src = pr.source;
  const group = src?.type === 'group' ? model.groupById.get(src.groupId) : null;
  const heading = group
    ? <><Tag tone={group.kind}>{zh.filter.groupKind[group.kind]}</Tag><span className="bv-src-name">{group.name}</span></>
    : src?.type === 'point' ? <span className="bv-src-name">{t.point(model.pointById.get(src.pointId)?.name ?? '')}</span>
    : <span className="bv-src-name">{t.filter}</span>;

  return (
    <div ref={rootRef} className="bv" data-theme="dark" role="region" aria-label={t.region}>
      <aside className="bv-left">
        <div className="bv-head">
          <span className="bv-head-title">{t.title}</span>
          <span className="bv-head-map">{p.mapName}</span>
          <button type="button" className="bv-exit" onClick={p.onExit}>{t.exit} <Kbd>Esc</Kbd></button>
        </div>
        {l && <MiniMap {...p} lineup={l} className="bv-mini" onClick={() => p.onLocate(l)} />}
        <div className="bv-list-head">{heading}<span className="bv-list-count">{t.counter(pr.index + 1, pr.playlist.length)}</span></div>
        <ol ref={listRef} className="bv-list" aria-label={t.playlist} data-bounce={bounce ? `${bounce.edge}${bounce.n % 2}` : undefined}>
          {lineups.map((x, i) => x && (
            <li key={`${x.id}:${i}`}>
              <button type="button" className="bv-row" aria-current={i === pr.index} onClick={() => go(i)}>
                <span className="bv-row-n">{i + 1}</span>
                <span className="bv-row-kind" style={{ ['--k' as string]: `var(--kind-${x.kind})` }}><KindIcon kind={x.kind} size={14} /></span>
                <span className="bv-row-title">{x.title}</span>
                <span className="bv-row-tech">{x.techniqueNames.join(' ')}</span>
              </button>
            </li>
          ))}
        </ol>
        <div className="bv-keys">
          <span><Kbd>←</Kbd><Kbd>→</Kbd> {t.keyImage}</span>
          <span><Kbd>↑</Kbd><Kbd>↓</Kbd> {t.keyLineup}</span>
          <span><Kbd>{t.space}</Kbd> {t.keyMaster}</span>
          <span><Kbd>Ctrl</Kbd>{t.keyEdit}</span>
        </div>
      </aside>
      {l && (
        <section className="bv-right">
          <div className="bv-big">
            {p.mobile && <button type="button" className="bv-mobile-exit" aria-label="退出演示" onClick={p.onExit}><Icon name="close" size={22} /></button>}
            {p.mobile && items.length > 1 && <div className="bv-mobile-pages">
              <button type="button" aria-label="上一张图片" disabled={img === 0} onClick={() => go(pr.index, img - 1)}><Icon name="chevronLeft" size={22} /></button>
              <button type="button" aria-label="下一张图片" disabled={img === items.length - 1} onClick={() => go(pr.index, img + 1)}><Icon name="chevronRight" size={22} /></button>
            </div>}
            {items.length ? (
              <button type="button" className="bv-big-btn" aria-label={viewerImages[img]!.name} onClick={() => openViewer(viewerImages, img, l.kind, i => appStore.getState().presentImage(i))}>
                <ProgressiveImage key={imageKey(items[img]!.media)} className="bv-big-img" media={items[img]!.media} />
              </button>
            ) : <MiniMap {...p} lineup={l} className="bv-big-map" />}
            {items.length > 0 && <MiniMap {...p} lineup={l} className="bv-mini-float" big={floatBig} onClick={() => setFloatBig(x => !x)} />}
            {items.length > 0 && <span className="bv-badge bv-big-label">{img + 1} {viewerImages[img]!.name}</span>}
            {flash && <span key={flash.n} className="bv-flash" role="status">{flash.text}</span>}
          </div>
          <div className="bv-strip-row">
            {items.length > 0 && (
              <div className="bv-strip">
                {items.map((g, i) => (
                  <button key={`${imageKey(g.media)}:${i}`} type="button" className="bv-thumb" aria-current={i === img || undefined} aria-label={viewerImages[i]!.name}
                    onClick={() => appStore.getState().presentImage(i)}>
                    <Thumb load={thumbLoader(g.media)} width={160} height={90} kind={l.kind} alt="" />
                    <span className="bv-badge">{i + 1} {viewerImages[i]!.name}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
          <div className="bv-head2">
            <h2 className="bv-title"><Inline r={{ type: 'lineup', id: l.id, field: 'title' }}>{l.title}</Inline></h2>
            <Meta l={l} onVideo={() => p.onVideo(l)} />
            <Notes l={l} model={model} />
          </div>
          <HowToRow l={l} expanded={expanded} onExpand={setExpanded} />
        </section>
      )}
    </div>
  );
}

function Meta({ l, onVideo }: { l: LineupVM; onVideo(): void }) {
  const v = l.video;
  const hasVideo = !!v && (v.kind === 'local' ? !!v.file : !!v.url);
  return (
    <div className="bv-meta">
      {l.side === 'T' ? <Tag tone="t">T</Tag> : l.side === 'CT' ? <Tag tone="ct">CT</Tag> : <Tag>{zh.filter.sideBoth}</Tag>}
      {l.areaNames.map(n => <Tag key={`a:${n}`}>{n}</Tag>)}
      {l.techniqueNames.map(n => <Tag key={`t:${n}`}>{n}</Tag>)}
      {hasVideo && (
        <button type="button" className="bv-video" onClick={onVideo}>
          <Icon name="play" size={12} />{v!.kind === 'local' ? zh.lineup.localVideo : zh.lineup.platform[videoPlatform(v!.url)]}
          {v!.start != null && v!.start > 0 && <span>{formatClock(v!.start)}</span>}
        </button>
      )}
    </div>
  );
}

function HowToRow({ l, expanded, onExpand }: { l: LineupVM; expanded: boolean; onExpand(x: boolean): void }) {
  const h = howTo(l, expanded);
  if (!h.move && !h.steps.length) return null;
  return (
    <div className="bv-how" data-expanded={expanded || undefined}>
      {h.move && (
        <button type="button" className="bv-move" aria-label={t.moved} onClick={() => openViewer([{ media: h.move!, name: t.moved }], 0, l.kind)}>
          <Thumb load={thumbLoader(h.move)} width={150} height={84} kind={l.kind} alt="" />
          <span className="bv-badge">{t.moved}</span>
        </button>
      )}
      {h.steps.length > 0 && (
        <ol className="bv-steps">
          {h.shown.map((s, i) => (
            <li key={i}>
              <span className="bv-step-n">{i + 1}</span>
              <span className="bv-step-t"><Inline r={{ type: 'lineup', id: l.id, field: `step:${i}` }}>{s}</Inline></span>
              {h.rest > 0 && i === h.shown.length - 1 && <button type="button" className="bv-more" onClick={() => onExpand(true)}>{t.moreSteps(h.rest)}</button>}
            </li>
          ))}
          {expanded && h.steps.length > 4 && <li><button type="button" className="bv-more" onClick={() => onExpand(false)}>{t.collapseSteps}</button></li>}
        </ol>
      )}
    </div>
  );
}

function Notes({ l, model }: { l: LineupVM; model: WorkspaceModel }) {
  const note = l.stand ? model.pointById.get(l.stand.id)?.note ?? null : null;
  if (!l.effects.length && !note) return null;
  return (
    <div className="bv-notes">
      {l.effects.length > 0 && <p><Inline r={{ type: 'lineup', id: l.id, field: 'effects' }}>{t.effect(l.effects.join(zh.lineup.joiner))}</Inline></p>}
      {note && l.stand && <p><Inline r={{ type: 'point', id: l.stand.id, field: 'note', from: l.id }}>{t.standNote(note)}</Inline></p>}
    </div>
  );
}

type MiniProps = BigViewProps & { lineup: LineupVM; className: string; big?: boolean; onClick?: () => void };
/** Two points and a line for the current lineup; every other point at .3. Not interactive (a click leaves, P5-T2). */
function MiniMap({ model, lineup: l, referenceWidth, referenceHeight, background, className, big, onClick }: MiniProps) {
  const [bg, setBg] = useState<string | null>(() => (background ? imageCache().peekFull(background) ?? null : null));
  const [natural, setNatural] = useState<{ w: number; h: number } | null>(null);
  useEffect(() => {
    if (!background) return;
    let alive = true;
    const handle = imageCache().full(background);
    handle.promise.then(u => { if (alive) setBg(u); }, () => {});
    return () => { alive = false; handle.cancel(); };
  }, [background]);
  useEffect(() => {
    if (!bg || (referenceWidth && referenceHeight)) return;
    let alive = true;
    const im = new Image();
    im.onload = () => { if (alive && im.naturalWidth && im.naturalHeight) setNatural({ w: im.naturalWidth, h: im.naturalHeight }); };
    im.src = bg;
    return () => { alive = false; };
  }, [bg, referenceWidth, referenceHeight]);
  const W = referenceWidth || natural?.w || 1024, H = referenceHeight || natural?.h || 1024;
  const coord = (id: string | undefined) => { const c = id ? model.pointById.get(id)?.coordinate : null; return c && Number.isFinite(c.x) && Number.isFinite(c.y) ? c : null; };
  const a = coord(l.stand?.id), b = coord(l.land?.id);
  const vb = miniView([a, b].filter((c): c is NonNullable<typeof c> => !!c), W, H);
  const u = vb.w / 380;
  const others = model.points.filter(pt => pt.id !== l.stand?.id && pt.id !== l.land?.id && pt.coordinate);
  const body = (
    <svg className="bv-mini-svg" viewBox={`${vb.x} ${vb.y} ${vb.w} ${vb.h}`} preserveAspectRatio="xMidYMid meet" aria-hidden="true">
      {bg ? <image href={bg} x={0} y={0} width={W} height={H} preserveAspectRatio="none" /> : <rect x={0} y={0} width={W} height={H} className="bv-mini-grid" />}
      {others.map(pt => <circle key={pt.id} cx={pt.coordinate!.x * W} cy={pt.coordinate!.y * H} r={6 * u} className="bv-mini-other" />)}
      {a && b && <line x1={a.x * W} y1={a.y * H} x2={b.x * W} y2={b.y * H} className="bv-mini-line" strokeWidth={2.5 * u} strokeDasharray={`${8 * u} ${6 * u}`} />}
      {a && <circle cx={a.x * W} cy={a.y * H} r={9 * u} className="bv-mini-stand" strokeWidth={3 * u} />}
      {b && <rect x={b.x * W - 11 * u} y={b.y * H - 11 * u} width={22 * u} height={22 * u} rx={6 * u} className="bv-mini-land" style={{ ['--k' as string]: `var(--kind-map-${l.kind})` }} strokeWidth={2 * u} />}
    </svg>
  );
  return onClick
    ? <button type="button" className={className} aria-label={t.miniMap} data-big={big || undefined} onClick={onClick}>{body}</button>
    : <div className={className}>{body}</div>;
}
