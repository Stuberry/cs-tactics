import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import type { Viewport } from './viewport';

type Update = Viewport | ((previous: Viewport | null) => Viewport);

export function reducedMotion() {
  return document.documentElement.dataset.motion === 'off' || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
}

/** Keep the camera and hit testing in sync without reconciling the marker
 * tree on each pointer sample. Drawing overlays still receive every frame. */
export function useMapMotion(onLiveView: ((v: Viewport) => void) | undefined, renderOverlay: boolean) {
  const [vp, publish] = useState<Viewport | null>(null);
  const vpRef = useRef<Viewport | null>(null);
  const layerRef = useRef<HTMLDivElement>(null);
  const options = useRef({ onLiveView, renderOverlay });
  options.current = { onLiveView, renderOverlay };
  const frame = useRef(0);
  const idle = useRef(0);
  const lastPaint = useRef<Viewport | null>(null);
  const scaled = useRef(false);

  const paint = useCallback(() => {
    const v = vpRef.current, el = layerRef.current;
    if (!v || !el || lastPaint.current === v) return;
    const previous = lastPaint.current;
    lastPaint.current = v;
    el.style.transform = 'translate3d(' + v.tx + 'px,' + v.ty + 'px,0) scale(' + v.scale + ')';
    if (previous && previous.scale !== v.scale && el.hasAttribute('data-moving')) {
      // Updating an inherited variable on the entire map forces a style pass
      // through every SVG path and label. Only anchors need a new transform.
      const anchors = el.getElementsByClassName('mk-anchor');
      const transform = 'scale(' + 1 / v.scale + ')';
      for (let i = 0; i < anchors.length; i++) (anchors[i] as HTMLElement).style.transform = transform;
      scaled.current = true;
    }
    options.current.onLiveView?.(v);
  }, []);

  const finish = useCallback(() => {
    if (frame.current) cancelAnimationFrame(frame.current);
    if (idle.current) window.clearTimeout(idle.current);
    frame.current = idle.current = 0;
    paint();
    layerRef.current?.removeAttribute('data-moving');
    publish(vpRef.current);
  }, [paint]);

  // Layout, fit, and reduced-motion jumps have no intermediate frames.
  const setVp = useCallback((update: Update) => {
    vpRef.current = typeof update === 'function' ? update(vpRef.current) : update;
    finish();
  }, [finish]);

  const draw = useCallback(() => {
    frame.current = 0;
    const el = layerRef.current;
    if (el && !el.hasAttribute('data-moving')) el.setAttribute('data-moving', '');
    paint();
    if (options.current.renderOverlay) publish(vpRef.current);
    window.clearTimeout(idle.current);
    idle.current = window.setTimeout(finish, 85);
  }, [finish, paint]);

  const move = useCallback((next: Viewport, fromFrame = false) => {
    const old = vpRef.current;
    if (old && old.scale === next.scale && old.tx === next.tx && old.ty === next.ty) return;
    vpRef.current = next;
    if (fromFrame) {
      if (frame.current) cancelAnimationFrame(frame.current);
      draw();
    } else if (!frame.current) frame.current = requestAnimationFrame(draw);
  }, [draw]);

  useLayoutEffect(() => {
    paint();
    // React has committed the new default scale for future markers too.
    const el = layerRef.current;
    if (!scaled.current || vp !== vpRef.current || !el || el.hasAttribute('data-moving')) return;
    const anchors = el.getElementsByClassName('mk-anchor');
    for (let i = 0; i < anchors.length; i++) (anchors[i] as HTMLElement).style.removeProperty('transform');
    scaled.current = false;
  }, [paint, vp]);
  useLayoutEffect(() => () => {
    cancelAnimationFrame(frame.current);
    window.clearTimeout(idle.current);
    idle.current = frame.current = 0;
    lastPaint.current = null;
    layerRef.current?.removeAttribute('data-moving');
  }, []);
  return { vp, vpRef, layerRef, setVp, move, finish };
}
