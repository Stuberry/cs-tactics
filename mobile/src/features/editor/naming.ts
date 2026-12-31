// 03 P3-T5: level-by-level point naming (port of v1 `spotRootOptions` / `spotNextOptions`). Pure.
// K-3: levels are only an input aid; the saved name is the plain concatenation.
import type { Location } from '../../../src-tauri/bindings/Location';
import type { Coordinate } from '../../../src-tauri/bindings/Coordinate';

const collator = new Intl.Collator('zh');
const sortZh = (xs: Iterable<string>) => [...new Set(xs)].sort((a, b) => collator.compare(a, b));
export const pointNames = (locations: readonly Location[], mapId?: string) =>
  sortZh(locations.filter(l => !mapId || l.mapId === mapId).map(l => l.name.trim()).filter(Boolean));

/** Proper prefixes (length >= 2) shared by >= 2 names, minus those starting with a shorter kept one. */
export function motherPrefixes(names: readonly string[]): string[] {
  const count = new Map<string, number>();
  for (const n of new Set(names)) for (let i = 2; i < n.length; i++) { const p = n.slice(0, i); count.set(p, (count.get(p) ?? 0) + 1); }
  const shared = [...count].filter(([, c]) => c >= 2).map(([p]) => p);
  return sortZh(shared.filter(p => !shared.some(q => q.length < p.length && p.startsWith(q))));
}
/** Level 1 candidates: mother prefixes plus every full name. */
export const rootOptions = (names: readonly string[]) => sortZh([...motherPrefixes(names), ...names.map(n => n.trim()).filter(Boolean)]);

/** Level k: remainders of longer names starting with `prefix`; with several, their longest common prefix first. */
export function nextOptions(names: readonly string[], prefix: string): string[] {
  const p = prefix.trim();
  if (!p) return [];
  const rest = [...new Set(names.filter(n => n.length > p.length && n.startsWith(p)).map(n => n.slice(p.length)))];
  if (rest.length <= 1) return rest;
  let lcp = rest[0]!;
  for (const r of rest) { let i = 0; while (i < lcp.length && i < r.length && lcp[i] === r[i]) i++; lcp = lcp.slice(0, i); }
  const out: string[] = lcp ? [lcp] : [];
  for (const r of rest) if (!out.includes(r)) out.push(r);
  return out;
}
export const joinLevels = (levels: readonly string[]) => levels.join('');

/**
 * Splits a saved name back into levels for display. Each level is the longest candidate that is a PROPER
 * prefix of what is left (so an existing full name is not swallowed as one level); the rest is the last level.
 */
export function splitName(name: string, names: readonly string[]): string[] {
  if (!name) return [''];
  const levels: string[] = [];
  let done = '', rest = name;
  const pick = (opts: string[]) => opts.filter(o => o && o.length < rest.length && rest.startsWith(o)).sort((a, b) => b.length - a.length)[0];
  let opt = pick(rootOptions(names));
  while (opt) {
    levels.push(opt); done += opt; rest = rest.slice(opt.length);
    opt = pick(nextOptions(names, done));
  }
  levels.push(rest);
  return levels;
}

/** P3-T5: an existing name opens as ONE level; levels only serve new input (auto-splitting made "VI"+"P"). */
export const openLevels = (name: string): string[] => [name];

export const FAR_DISTANCE = 0.12;
export interface SameNameHint { pointId: string; distance: number | null; far: boolean }
/** Same-name warning (only for `new` ends or renames). Never merges. */
export function sameNameHint(name: string, at: Coordinate | null, locations: readonly Location[], selfId: string | null, mapId: string): SameNameHint | null {
  const n = name.trim();
  if (!n) return null;
  const hit = locations.find(l => l.mapId === mapId && l.id !== selfId && l.name.trim() === n);
  if (!hit) return null;
  const distance = at && hit.coordinate ? Math.hypot(at.x - hit.coordinate.x, at.y - hit.coordinate.y) : null;
  return { pointId: hit.id, distance, far: distance !== null && distance > FAR_DISTANCE };
}
