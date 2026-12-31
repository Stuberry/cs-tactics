import { memo, useEffect, useRef, useState } from 'react';
import { isMobileApp } from '../platform/mobilePlatform';
import { KindIcon } from './KindIcon';
import type { KindKey } from '../text/zh';
import './Thumb.css';

export interface ThumbProps {
  load: (((signal?: AbortSignal) => Promise<string>) & { peek?: () => string | undefined }) | null;
  width: number;
  height: number;
  kind: KindKey;
  alt?: string | undefined;
}

type Result = { load: ThumbProps['load']; src: string | null };

// One observer per WebView. Unmounting a recycled row cancels only its
// subscription; other rows displaying the same image keep their request.
const pending = new WeakMap<Element, () => void>();
let observer: IntersectionObserver | null = null;
function onApproach(node: Element, load: () => void) {
  if (!observer) observer = new IntersectionObserver(entries => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      const run = pending.get(entry.target);
      pending.delete(entry.target);
      observer?.unobserve(entry.target);
      run?.();
    }
  }, { rootMargin: isMobileApp ? '96px' : '200px' });
  pending.set(node, load);
  observer.observe(node);
}

export const Thumb = memo(function Thumb({ load, width, height, kind, alt = '' }: ThumbProps) {
  const el = useRef<HTMLDivElement>(null);
  const [result, setResult] = useState<Result | null>(() => {
    const src = load?.peek?.();
    return src ? { load, src } : null;
  });
  useEffect(() => {
    const node = el.current;
    if (!load || !node || result?.load === load) return;
    const controller = new AbortController();
    const accept = (src: string | null) => {
      if (!controller.signal.aborted) setResult({ load, src });
    };
    const cached = load.peek?.();
    if (cached) accept(cached);
    else onApproach(node, () => { void load(controller.signal).then(accept, () => accept(null)); });
    return () => {
      pending.delete(node);
      observer?.unobserve(node);
      controller.abort();
    };
  }, [load]); // eslint-disable-line react-hooks/exhaustive-deps
  const src = result?.load === load ? result.src : undefined;
  const failed = !load || src === null;
  return (
    <div ref={el} className="thumb" data-state={failed ? 'error' : src ? 'ready' : 'idle'} style={{ width, height, color: `var(--kind-${kind})` }}>
      {src && <img decoding="async" onError={() => setResult({ load, src: null })} className="thumb-img" src={src} alt={alt} draggable={false} />}
      {failed && <KindIcon kind={kind} size={Math.round(Math.min(width, height) * 0.5)} />}
    </div>
  );
});
