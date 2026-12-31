// Stable Thumb loaders per media key, so a Thumb's effect does not restart on every render.
import type { MediaRef } from '../../model/types';
import { imageCache, imageKey } from '../../query';

type Loader = ((signal?: AbortSignal) => Promise<string>) & { peek?: () => string | undefined };
const loaders = new Map<string, Loader>();

export function thumbLoader(media: MediaRef | null): Loader | null {
  if (!media) return null;
  const key = imageKey(media);
  let f = loaders.get(key);
  if (!f) {
    f = signal => {
      const handle = imageCache().thumb(media);
      if (!signal) return handle.promise;
      signal.addEventListener('abort', handle.cancel, { once: true });
      return handle.promise.finally(() => signal.removeEventListener('abort', handle.cancel));
    };
    f.peek = () => imageCache().peekThumb(media);
    if (loaders.size >= 1024) loaders.delete(loaders.keys().next().value!);
    loaders.set(key, f);
  }
  return f;
}
