// Recent-input quick fill: the last few values typed per editor field (device-level, localStorage).
// Pure logic + a tiny storage layer; read once lazily, so nothing runs until a field is focused.
import type { WorkspaceModel } from '../../model/types';
import type { Location } from '../../../src-tauri/bindings/Location';
import type { LineupDraft } from '../editor/draft';
import { pointField } from '../editor/ui';

export type RecentField = 'pointName' | 'pointNote' | 'pointEffect' | 'notes' | 'howTo' | 'detail' | 'technique' | 'videoUrl' | 'source';
export interface StorageLike { getItem(k: string): string | null; setItem(k: string, v: string): void }
type Data = Partial<Record<RecentField, string[]>>;

export const KEY = 'cs2tb:recent:v1';
const KEEP = 5, SHOW = 3;
const defaultStorage = (): StorageLike | null => { try { return globalThis.localStorage ?? null; } catch { return null; } };

const uniq = (xs: Iterable<string>, exclude = ''): string[] => {
  const out: string[] = [], ex = exclude.trim();
  for (const x of xs) { const v = x.trim(); if (v && v !== ex && !out.includes(v)) out.push(v); }
  return out;
};

export function createRecent(storage: StorageLike | null = defaultStorage()) {
  let cache: Data | null = null;
  const load = (): Data => {
    if (cache) return cache;
    cache = {};
    try {
      const v: unknown = JSON.parse(storage?.getItem(KEY) ?? '{}');
      if (v && typeof v === 'object' && !Array.isArray(v))
        for (const [k, xs] of Object.entries(v)) if (Array.isArray(xs)) cache[k as RecentField] = uniq(xs.filter((x): x is string => typeof x === 'string')).slice(0, KEEP);
    } catch { /* corrupted → empty */ }
    return cache;
  };
  const persist = () => { try { storage?.setItem(KEY, JSON.stringify(cache)); } catch { /* quota / blocked: keep in memory */ } };
  const add = (field: RecentField, value: string) => {
    const v = value.trim();
    if (!v) return false;
    const d = load();
    d[field] = uniq([v, ...(d[field] ?? [])]).slice(0, KEEP);
    return true;
  };
  return {
    recentFor(field: RecentField, o: { exclude?: string | undefined; fallback?: (() => readonly string[]) | undefined } = {}): string[] {
      const own = uniq(load()[field] ?? [], o.exclude).slice(0, SHOW);
      return own.length >= SHOW || !o.fallback ? own : uniq([...own, ...o.fallback()], o.exclude).slice(0, SHOW);
    },
    remember(field: RecentField, value: string) { if (add(field, value)) persist(); },
    /** One write for many values; later entries end up newest. */
    rememberAll(entries: Iterable<readonly [RecentField, string]>) { let any = false; for (const [f, v] of entries) any = add(f, v) || any; if (any) persist(); },
  };
}

const store = createRecent();
export const recentFor = store.recentFor, remember = store.remember, rememberAll = store.rememberAll;

/** Fallback values from the current map's lineups (newest first); computed on first use, memoized per model object. */
export type Fallbacks = Record<RecentField, () => string[]>;
const fbCache = new WeakMap<WorkspaceModel, Fallbacks>();
export function fallbacks(model: WorkspaceModel): Fallbacks {
  let f = fbCache.get(model);
  if (f) return f;
  let sorted: WorkspaceModel['lineups'] | null = null;
  const byDate = () => (sorted ??= [...model.lineups].sort((a, b) => b.updatedAt - a.updatedAt));
  const lazy = (pick: (l: WorkspaceModel['lineups'][number]) => Iterable<string | null | undefined>) => {
    let memo: string[] | null = null;
    return () => (memo ??= uniq((function* () { for (const l of byDate()) for (const v of pick(l)) if (v) yield v; })()).slice(0, SHOW + 1));
  };
  const pts = (l: WorkspaceModel['lineups'][number]) => [l.stand, l.land].map(r => (r ? model.pointById.get(r.id) : undefined));
  f = {
    pointName: lazy(l => [l.stand?.name, l.land?.name]),
    pointNote: lazy(l => pts(l).map(p => p?.note)),
    pointEffect: lazy(l => pts(l).map(p => p?.effect)),
    notes: lazy(l => [l.notes]),
    howTo: lazy(l => [l.steps]),
    detail: lazy(l => [l.techniqueDetail]),
    technique: lazy(l => l.techniqueNames),
    videoUrl: lazy(l => [l.video?.url]),
    source: lazy(l => [l.source]),
  };
  fbCache.set(model, f);
  return f;
}

/** Records the title-independent fields of a saved editor draft (point names/notes/effects, texts, active kinds' techniques, video url, source). */
export function rememberDraft(d: LineupDraft, ctx: { location(id: string): Location | null; techName(id: string): string }) {
  const out: [RecentField, string][] = [];
  for (const p of [d.stand, d.land]) {
    if (p.mode === 'none') continue;
    const loc = p.mode === 'existing' ? ctx.location(p.pointId) : null;
    out.push(['pointName', pointField(p, loc, 'name')], ['pointNote', pointField(p, loc, 'note')], ['pointEffect', pointField(p, loc, 'effect')]);
  }
  out.push(['notes', d.notes], ['howTo', d.text], ['detail', d.detail], ['source', d.source]);
  for (const k of d.kinds) for (const id of d.perKind[k]?.techniqueIds ?? []) out.push(['technique', ctx.techName(id)]);
  if (d.video?.kind === 'url') out.push(['videoUrl', d.video.url]);
  // Reverse so the first field of each kind ends up newest — order within one save barely matters.
  rememberAll(out.reverse());
}
