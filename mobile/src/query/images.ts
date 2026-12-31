// P0-T8 image caches + request queues. Kernel and clock are injected for tests.
import { isMobileApp } from '../platform/mobilePlatform';
import type { Kernel } from '../kernel/client';
import type { MediaRef } from '../../src-tauri/bindings/MediaRef';

export const THUMB_LIMIT = isMobileApp ? 48 : 600;
export const FULL_PIXEL_LIMIT = isMobileApp ? 8_000_000 : 64_000_000;
export const THUMB_CONCURRENCY = isMobileApp ? 1 : 4;
export const FULL_CONCURRENCY = 1;
export const FAILURE_COOLDOWN_MS = 30_000;

export const imageKey = (m: Pick<MediaRef, 'hash' | 'ext'>) => `${m.hash}.${m.ext}`;

export class ImageRequestCancelled extends Error { constructor() { super('image request cancelled'); this.name = 'ImageRequestCancelled'; } }
export class ImageCoolingDown extends Error {
  constructor(readonly key: string, override readonly cause: unknown) { super(`image ${key} failed recently`); this.name = 'ImageCoolingDown'; }
}

export interface ImageHandle { readonly promise: Promise<string>; cancel(): void }
type ImageKernel = Pick<Kernel, 'previewImage' | 'readImage'>;
type Variant = 'thumb' | 'full';

interface Job {
  key: string; media: MediaRef; started: boolean; waiters: number;
  resolve: (v: string) => void; reject: (e: unknown) => void; promise: Promise<string>;
}

class Lru {
  readonly map = new Map<string, { url: string; weight: number }>();
  total = 0;
  constructor(private readonly limit: number) {}
  get(k: string) { const e = this.map.get(k); if (!e) return undefined; this.map.delete(k); this.map.set(k, e); return e.url; }
  set(k: string, url: string, weight: number) {
    const old = this.map.get(k);
    if (old) { this.total -= old.weight; this.map.delete(k); }
    this.map.set(k, { url, weight }); this.total += weight;
    // Evict least recently used, but always keep the newest entry.
    for (const [key, e] of this.map) { if (this.total <= this.limit || key === k) break; this.map.delete(key); this.total -= e.weight; }
  }
  clear() { this.map.clear(); this.total = 0; }
}

export interface ImageCacheOptions { now?: () => number }

export function createImageCache(kernel: ImageKernel | (() => Promise<ImageKernel>), opts: ImageCacheOptions = {}) {
  const now = opts.now ?? Date.now;
  const getKernel = typeof kernel === 'function' ? kernel : () => Promise.resolve(kernel);
  const caches: Record<Variant, Lru> = { thumb: new Lru(THUMB_LIMIT), full: new Lru(FULL_PIXEL_LIMIT) };
  const limits: Record<Variant, number> = { thumb: THUMB_CONCURRENCY, full: FULL_CONCURRENCY };
  const queues: Record<Variant, Job[]> = { thumb: [], full: [] };
  const running: Record<Variant, number> = { thumb: 0, full: 0 };
  const jobs: Record<Variant, Map<string, Job>> = { thumb: new Map(), full: new Map() };
  const failures: Record<Variant, Map<string, { at: number; error: unknown }>> = { thumb: new Map(), full: new Map() };
  let generation = 0;

  const pump = (v: Variant) => {
    // Phone decoders share one slot. A visible full image takes priority over queued thumbnails.
    while (running[v] < limits[v] && queues[v].length) {
      if (isMobileApp && (running.thumb + running.full > 0 || (v === 'thumb' && queues.full.length))) return;
      const job = queues[v].shift() as Job;
      job.started = true; running[v]++;
      const gen = generation;
      getKernel().then(k => (v === 'thumb' ? k.previewImage(job.media) : k.readImage(job.media))).then(url => {
        if (gen === generation) caches[v].set(job.key, url, v === 'thumb' ? 1 : Math.max(1, job.media.w * job.media.h));
        job.resolve(url);
      }, error => {
        if (gen === generation) failures[v].set(job.key, { at: now(), error });
        job.reject(error);
      }).finally(() => {
        if (gen === generation) {
          running[v]--; jobs[v].delete(job.key);
          if (isMobileApp) { pump('full'); pump('thumb'); } else pump(v);
        }
      });
    }
  };

  const request = (v: Variant, media: MediaRef): ImageHandle => {
    const key = imageKey(media);
    const hit = caches[v].get(key);
    if (hit !== undefined) return { promise: Promise.resolve(hit), cancel() {} };
    const failed = failures[v].get(key);
    if (failed) {
      if (now() - failed.at < FAILURE_COOLDOWN_MS) return { promise: Promise.reject(new ImageCoolingDown(key, failed.error)), cancel() {} };
      failures[v].delete(key);
    }
    let job = jobs[v].get(key);
    if (!job) {
      let resolve!: (s: string) => void, reject!: (e: unknown) => void;
      const promise = new Promise<string>((res, rej) => { resolve = res; reject = rej; });
      promise.catch(() => {});
      job = { key, media, started: false, waiters: 0, resolve, reject, promise };
      jobs[v].set(key, job); queues[v].push(job);
    }
    const j = job;
    j.waiters++;
    let done = false;
    let cancelOwn!: (e: unknown) => void;
    const own = new Promise<string>((res, rej) => { cancelOwn = rej; j.promise.then(res, rej); });
    pump(v);
    return {
      promise: own,
      cancel() {
        if (done) return; done = true;
        j.waiters--;
        if (!j.started && j.waiters <= 0) {
          queues[v] = queues[v].filter(x => x !== j); jobs[v].delete(j.key);
          j.reject(new ImageRequestCancelled());
        }
        // A started request keeps running for others/the cache; this caller just stops waiting.
        cancelOwn(new ImageRequestCancelled());
      },
    };
  };

  return {
    thumb: (m: MediaRef) => request('thumb', m),
    full: (m: MediaRef) => request('full', m),
    peekThumb: (m: MediaRef) => caches.thumb.get(imageKey(m)),
    peekFull: (m: MediaRef) => caches.full.get(imageKey(m)),
    /** Card open: queue thumbs of all images in order. Fire-and-forget. */
    prefetchThumbs(list: readonly MediaRef[]) { if (isMobileApp) return; for (const m of list) request('thumb', m).promise.catch(() => {}); },
    prefetchFull(m: MediaRef | null | undefined) { if (m && !isMobileApp) request('full', m).promise.catch(() => {}); },
    /** Library opened or switched: drop caches, failures and queued work; ignore late results. */
    clearAll() {
      generation++;
      for (const v of ['thumb', 'full'] as const) {
        for (const j of queues[v]) j.reject(new ImageRequestCancelled());
        queues[v] = []; jobs[v].clear(); failures[v].clear(); caches[v].clear(); running[v] = 0;
      }
    },
    stats: () => ({
      thumbKeys: [...caches.thumb.map.keys()], fullKeys: [...caches.full.map.keys()], fullPixels: caches.full.total,
      running: { ...running }, queued: { thumb: queues.thumb.length, full: queues.full.length },
    }),
  };
}

export type ImageCache = ReturnType<typeof createImageCache>;

let shared: ImageCache | null = null;
export function imageCache(): ImageCache {
  if (!shared) shared = createImageCache(async () => (await import('../kernel')).getKernel());
  return shared;
}
