// P2-T6 full-window viewer. Resolve the preview and original independently.
import { useMobileBack } from '../../platform/mobileBack';
import { isMobileApp } from '../../platform/mobilePlatform';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent, type WheelEvent } from 'react';
import { useStore } from 'zustand';
import { IconButton, Thumb } from '../../ui';
import { imageCache } from '../../query';
import { thumbLoader } from '../list/thumbs';
import { zh } from '../../text/zh';
import { toggleZoom, wrapIndex, zoomAbout, ZOOM_FIT, type Zoom } from './logic';
import { closeViewer, viewerStore, type ViewerImage } from './viewer';
import { useViewerTouch } from './useViewerTouch';
import { animateZoom, interruptZoom, zoomTransform } from './viewerMotion';
import './ImageViewer.css';

const t = zh.viewer;
const WHEEL_STEP = 1.0015;

// Give an immediate reopen its own gesture state, even during the old exit.
const sessions = new WeakMap<object, number>();
let nextSession = 0;
export function ImageViewer() {
  const s = useStore(viewerStore);
  const last = useRef<Extract<typeof s, { open: true }> | null>(null);
  const [, done] = useState(0);
  useLayoutEffect(() => {
    if (s.open) { last.current = s; return; }
    if (!last.current) return;
    const timer = window.setTimeout(() => {
      last.current = null;
      done(i => i + 1);
    }, 110);
    return () => window.clearTimeout(timer);
  }, [s]);
  const item = s.open ? s : last.current;
  if (item && !sessions.has(item)) sessions.set(item, ++nextSession);
  return item ? <ViewerOpen key={sessions.get(item)} leaving={!s.open} images={item.images} start={item.index} kind={item.kind} /> : null;
}

function ViewerOpen({ images, start, kind, leaving }: { leaving: boolean; images: readonly ViewerImage[]; start: number; kind: Parameters<typeof Thumb>[0]['kind'] }) {
  const [index, setIndex] = useState(start);
  const [zoom, setZoom] = useState<Zoom>(ZOOM_FIT);
  const indexRef = useRef(index); indexRef.current = index;
  const stageRef = useRef<HTMLDivElement>(null);
  const cur = images[index]!;
  const n = images.length;
  useMobileBack('viewer', !leaving, () => {
    if (zoom.scale > 1) {
      animateZoom(stageRef.current, zoom, ZOOM_FIT);
      setZoom(ZOOM_FIT);
    }
    else closeViewer(indexRef.current);
  });
  const go = (d: number) => {
    if (n < 2) return;
    setIndex(i => wrapIndex(i + d, n));
    setZoom(ZOOM_FIT);
    const el = stageRef.current;
    if (el && !window.matchMedia('(prefers-reduced-motion: reduce)').matches && document.documentElement.dataset.motion !== 'off') {
      el.getAnimations?.().forEach(animation => animation.cancel());
      el.animate?.([{ transform: 'translate3d(' + Math.sign(d) * 28 + 'px,0,0)', opacity: .45 },
        { transform: 'none', opacity: 1 }], { duration: 165, easing: 'cubic-bezier(.2,.8,.22,1)' });
    }
  };

  // The URL may be ready before the decoder. Keep the thumbnail visible
  // until the corresponding original has actually loaded in the WebView.
  const key = cur.media.hash + '.' + cur.media.ext;
  const [ready, setReady] = useState('');
  const [failedKey, setFailedKey] = useState('');
  const [original, setOriginal] = useState<{ key: string; url: string } | null>(null);
  const [preview, setPreview] = useState<{ key: string; url: string } | null>(null);
  const cache = imageCache();
  const src = original?.key === key ? original.url : cache.peekFull(cur.media);
  const thumb = preview?.key === key ? preview.url : cache.peekThumb(cur.media);
  const failed = failedKey === key;
  useLayoutEffect(() => { setFailedKey(''); setReady(''); }, [key]);
  useEffect(() => {
    if (leaving) return;
    let alive = true;
    const full = cache.full(cur.media);
    full.promise.then(url => {
      if (!alive) return;
      setOriginal({ key, url });
    }, () => { if (alive) setFailedKey(key); });
    const small = !isMobileApp && !cache.peekThumb(cur.media) && !cache.peekFull(cur.media) ? cache.thumb(cur.media) : null;
    small?.promise.then(url => { if (alive) setPreview({ key, url }); }, () => {});
    return () => { alive = false; full.cancel(); small?.cancel(); };
  }, [cur.media, cache, key, leaving]);

  const strip = useMemo(() => (
      <div className="iv-strip">
        {images.map((im, i) => (
          <button key={`${im.media.hash}:${i}`} type="button" className="iv-thumb" aria-label={im.name} aria-current={i === index || undefined}
            onClick={() => { setIndex(i); setZoom(ZOOM_FIT); }}>
            <Thumb load={thumbLoader(im.media)} width={72} height={44} kind={kind} alt="" />
          </button>
        ))}
      </div>
  ), [images, kind, index]);

  useEffect(() => {
    if (leaving) return;
    const on = (e: KeyboardEvent) => {
      if (!viewerStore.getState().open) return;
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeViewer(indexRef.current); }
      else if (e.key === 'ArrowLeft') { e.preventDefault(); e.stopPropagation(); go(-1); }
      else if (e.key === 'ArrowRight') { e.preventDefault(); e.stopPropagation(); go(1); }
    };
    window.addEventListener('keydown', on, true);
    return () => window.removeEventListener('keydown', on, true);
  }, [n, leaving]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (isMobileApp) rootRef.current?.querySelector('.iv-thumb[aria-current]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [index]);
  const rootRef = useRef<HTMLDivElement>(null);
  useEffect(() => { rootRef.current?.focus({ preventScroll: true }); }, []);

  const rel = (cx: number, cy: number) => {
    const r = stageRef.current!.getBoundingClientRect();
    return { x: cx - (r.left + r.width / 2), y: cy - (r.top + r.height / 2) };
  };
  const onWheel = (e: WheelEvent) => {
    const current = interruptZoom(stageRef.current, zoom);
    const p = rel(e.clientX, e.clientY);
    setZoom(z => zoomAbout(current === zoom ? z : current, Math.pow(WHEEL_STEP, -e.deltaY), p));
  };
  const drag = useRef<{ sx: number; sy: number; ox: number; oy: number; moved: boolean } | null>(null);
  const onDown = (e: PointerEvent) => {
    if (e.button !== 0 || zoom.scale <= 1) return;
    const current = interruptZoom(stageRef.current, zoom);
    if (current !== zoom) setZoom(current);
    drag.current = { sx: e.clientX, sy: e.clientY, ox: current.x, oy: current.y, moved: false };
    (e.target as Element).setPointerCapture?.(e.pointerId);
  };
  const onMove = (e: PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    const dx = e.clientX - d.sx, dy = e.clientY - d.sy;
    if (Math.hypot(dx, dy) > 3) d.moved = true;
    setZoom(z => ({ ...z, x: d.ox + dx, y: d.oy + dy }));
  };
  const touch = useViewerTouch(stageRef, zoom, setZoom, go, n > 1);
  const onUp = () => { setTimeout(() => { drag.current = null; }, 0); };

  return (
    <div ref={rootRef} className="iv" inert={leaving} aria-hidden={leaving || undefined} data-leaving={leaving || undefined} role="dialog" aria-modal="true" aria-label={t.region} tabIndex={-1} data-zoomed={zoom.scale > 1 || undefined}
      onClick={e => {
        const el = e.target as Element;
        if (el.closest('button, img')) return;
        if (isMobileApp) {
          if (!el.closest('.iv-stage') || !touch.moved.current) closeViewer(index);
        } else if (!drag.current?.moved && (el === e.currentTarget || el.classList.contains('iv-stage'))) closeViewer(index);
      }}>
      <div className="iv-top">
        <span className="iv-counter">{t.counter(cur.name, index + 1, n)}</span>
        <IconButton icon="close" label={t.close} onClick={() => closeViewer(index)} />
      </div>
      <div ref={stageRef} className="iv-stage" onWheel={onWheel} onPointerDown={isMobileApp ? touch.onPointerDown : onDown}
        onPointerMove={isMobileApp ? touch.onPointerMove : onMove}
        onPointerUp={isMobileApp ? touch.onPointerUp : onUp}
        onPointerCancel={isMobileApp ? touch.onPointerCancel : onUp}
        onDoubleClick={isMobileApp ? undefined : e => {
          const next = toggleZoom(zoom, rel(e.clientX, e.clientY));
          animateZoom(stageRef.current, zoom, next);
          setZoom(next);
        }}>
        {failed && <span role="status" className="iv-failure">图片加载失败，可返回或切换图片</span>}
        {!failed && src && (
          <img decoding="async" className="iv-img" key={key} src={src} alt={cur.name} draggable={false}
            onError={() => setFailedKey(key)}
            onLoad={() => {
              setReady(key);
              if (n > 1 && !leaving) cache.prefetchFull(images[wrapIndex(index + 1, n)]?.media);
            }}
            data-full={ready === key || undefined}
            style={{ transform: zoomTransform(zoom) }} />
        )}
        {!failed && thumb && (
          <img key={'preview:' + key} className="iv-preview" src={thumb} alt="" draggable={false} decoding="async"
            style={{ transform: zoomTransform(zoom) }} />
        )}
      </div>
      {n > 1 && (
        <>
          <button type="button" className="iv-nav" data-dir="prev" aria-label={zh.lineup.prev} onClick={() => go(-1)}>‹</button>
          <button type="button" className="iv-nav" data-dir="next" aria-label={zh.lineup.next} onClick={() => go(1)}>›</button>
        </>
      )}
      {strip}
    </div>
  );
}
