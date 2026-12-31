// P1-T9: instant search results (three groups, at most 5 each). Pure; no React.
// Lineups may be narrowed by the current filter; points and groups only follow the query.
import type { GroupVM, LineupVM, PointVM, WorkspaceModel } from '../../model/types';
import { normalizeSearch } from '../../model/build';
import { applyFilter, queryWords, type Filter } from './logic';

export const SEARCH_GROUP_LIMIT = 5;
export const SNIPPET_CONTEXT = 12;

/** `text` is an excerpt of the normalised field; `ranges` are [start, end) hits inside `text`. */
export interface Snippet {
  readonly text: string;
  readonly ranges: readonly (readonly [number, number])[];
  readonly clippedStart: boolean;
  readonly clippedEnd: boolean;
}

export interface LineupHit { readonly lineup: LineupVM; readonly titleHit: boolean; readonly snippet: Snippet }
export interface PointHit { readonly point: PointVM; readonly field: 'name' | 'effect' | 'note'; readonly snippet: Snippet; readonly lineupCount: number }
export interface GroupHit { readonly group: GroupVM; readonly field: 'name' | 'brief'; readonly snippet: Snippet }
export interface SearchResults {
  readonly words: readonly string[];
  readonly lineups: readonly LineupHit[];
  readonly points: readonly PointHit[];
  readonly groups: readonly GroupHit[];
}

const allIn = (text: string, words: readonly string[]) => words.every(w => text.includes(w));
const anyIn = (text: string, words: readonly string[]) => words.some(w => text.includes(w));

/**
 * Excerpt of `text` (already normalised) around the first hit, keeping `context` characters
 * (code points) on both sides; every word occurrence inside the excerpt is reported.
 */
export function makeSnippet(text: string, words: readonly string[], context = SNIPPET_CONTEXT): Snippet {
  const chars = [...text];
  // Map UTF-16 index -> code point index.
  const cpAt = (u16: number) => [...text.slice(0, u16)].length;
  let first = -1, firstLen = 0;
  for (const w of words) {
    const i = text.indexOf(w);
    if (i >= 0 && (first < 0 || i < first)) { first = i; firstLen = w.length; }
  }
  if (first < 0) return { text: chars.slice(0, context * 2).join(''), ranges: [], clippedStart: false, clippedEnd: chars.length > context * 2 };
  const hitStart = cpAt(first), hitEnd = cpAt(first + firstLen);
  const start = Math.max(0, hitStart - context), end = Math.min(chars.length, hitEnd + context);
  const excerpt = chars.slice(start, end).join('');
  const raw: [number, number][] = [];
  for (const w of words) {
    if (!w) continue;
    for (let i = excerpt.indexOf(w); i >= 0; i = excerpt.indexOf(w, i + 1)) raw.push([i, i + w.length]);
  }
  raw.sort((a, b) => a[0] - b[0] || b[1] - a[1]);
  const ranges: [number, number][] = [];
  for (const r of raw) {
    const last = ranges[ranges.length - 1];
    if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1]); else ranges.push([r[0], r[1]]);
  }
  return { text: excerpt, ranges, clippedStart: start > 0, clippedEnd: end < chars.length };
}

const byName = (a: string, b: string) => a.localeCompare(b, 'zh');

export function searchAll(model: WorkspaceModel, query: string, filter?: Filter): SearchResults {
  const words = queryWords(query);
  if (words.length === 0) return { words, lineups: [], points: [], groups: [] };

  // Lineups: all words in searchText (pass condition 7). Title hits first, then most recently updated.
  const pool = filter ? applyFilter(model, { ...filter, q: '' }) : model.lineups;
  const lineups = pool.filter(l => allIn(l.searchText, words))
    .map(l => {
      const title = normalizeSearch(l.title);
      const titleHit = anyIn(title, words);
      return { lineup: l, titleHit, snippet: makeSnippet(titleHit ? title : l.searchText, words) };
    })
    .sort((a, b) => Number(b.titleHit) - Number(a.titleHit) || b.lineup.updatedAt - a.lineup.updatedAt || (a.lineup.id < b.lineup.id ? -1 : a.lineup.id > b.lineup.id ? 1 : 0))
    .slice(0, SEARCH_GROUP_LIMIT);

  // Points: every word in name + effect + note; name hits first, then by name.
  const points: (PointHit & { rank: number })[] = [];
  for (const p of model.points) {
    const fields = { name: normalizeSearch(p.name), effect: normalizeSearch(p.effect ?? ''), note: normalizeSearch(p.note ?? '') };
    if (!allIn(`${fields.name} ${fields.effect} ${fields.note}`, words)) continue;
    const field = (['name', 'effect', 'note'] as const).find(f => anyIn(fields[f], words)) ?? 'name';
    points.push({ point: p, field, snippet: makeSnippet(fields[field], words), lineupCount: new Set([...p.asStand, ...p.asLand]).size, rank: field === 'name' ? 0 : 1 });
  }
  points.sort((a, b) => a.rank - b.rank || byName(a.point.name, b.point.name) || (a.point.id < b.point.id ? -1 : 1));

  const groups: (GroupHit & { rank: number })[] = [];
  for (const g of model.groups) {
    const fields = { name: normalizeSearch(g.name), brief: normalizeSearch(g.brief ?? '') };
    if (!allIn(`${fields.name} ${fields.brief}`, words)) continue;
    const field = anyIn(fields.name, words) ? 'name' : 'brief';
    groups.push({ group: g, field, snippet: makeSnippet(fields[field], words), rank: field === 'name' ? 0 : 1 });
  }
  groups.sort((a, b) => a.rank - b.rank || byName(a.group.name, b.group.name) || (a.group.id < b.group.id ? -1 : 1));

  const strip = <T extends { rank: number }>({ rank: _r, ...rest }: T) => rest;
  return {
    words, lineups,
    points: points.slice(0, SEARCH_GROUP_LIMIT).map(strip),
    groups: groups.slice(0, SEARCH_GROUP_LIMIT).map(strip),
  };
}
