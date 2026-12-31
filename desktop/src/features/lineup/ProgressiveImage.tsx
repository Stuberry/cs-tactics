import { useEffect, useState } from 'react';
import type { MediaRef } from '../../model/types';
import { imageCache } from '../../query';
import './ProgressiveImage.css';

/** Key this component by media. A cached strip thumbnail can fill the frame
 * immediately. Keep it until the image element has actually decoded the file. */
export function ProgressiveImage({ media, className }: { media: MediaRef; className: 'lc-big-img' | 'bv-big-img' }) {
  const cache = imageCache();
  const [preview] = useState(() => cache.peekThumb(media));
  const [src, setSrc] = useState(() => cache.peekFull(media));
  const [ready, setReady] = useState(false);
  useEffect(() => {
    if (src) return;
    let alive = true;
    let request: ReturnType<typeof cache.full> | undefined;
    const start = () => {
      request = cache.full(media);
      request.promise.then(url => { if (alive) setSrc(url); }, () => {});
    };
    // Passing over a card with the keyboard need not start a full-size decode.
    const timer = preview && className === 'lc-big-img' ? window.setTimeout(start, 85) : undefined;
    if (timer === undefined) start();
    return () => { alive = false; window.clearTimeout(timer); request?.cancel(); };
  }, [cache, media, preview, className, src]);

  return (
    <span className="progress-image" data-ready={ready || undefined}>
      {preview && <img className="progress-preview" src={preview} decoding="async" alt="" draggable={false} />}
      {src && <img className={className} src={src} decoding="async" alt="" draggable={false}
        onLoad={() => setReady(true)} data-full={ready || undefined} />}
    </span>
  );
}
