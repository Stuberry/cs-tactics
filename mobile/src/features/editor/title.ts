// 03 P3-T4: auto title (port of v1 `suggestTitle`). Pure.
import type { Kind } from '../../../src-tauri/bindings/Kind';
import type { WorkspaceView } from '../../../src-tauri/bindings/WorkspaceView';
import { zh } from '../../text/zh';

export const kindWord = (k: Kind): string => zh.kinds[k]?.titleWord ?? zh.kinds.other.titleWord;

export interface TitleParts { stand: string; land: string; kind: Kind; effects: readonly string[] }

/** `[投掷位] [效果串+类型字] [效果点]`; taken -> ` 1`..` 99`. */
export function autoTitle(parts: TitleParts, taken: readonly string[]): string {
  const eff = parts.effects.map(e => e.trim()).join('');
  const base = [parts.stand.trim(), `${eff}${kindWord(parts.kind)}`, parts.land.trim()].filter(Boolean).join(' ');
  const used = new Set(taken.map(t => t.trim()));
  if (!used.has(base)) return base;
  for (let i = 1; i <= 99; i++) { const c = `${base} ${i}`; if (!used.has(c)) return c; }
  return base;
}

/** Titles already on the map; an edit excludes itself. */
export function existingTitles(view: WorkspaceView, excludeRecipeId: string | null): string[] {
  return view.recipes.filter(r => r.recipe.id !== excludeRecipeId && r.recipe.mapId === view.map.id).map(r => r.recipe.title.trim());
}

/** Multi-kind new drafts: one title per kind, each later one avoiding the earlier ones. */
export function autoTitlesFor(kinds: readonly Kind[], parts: Omit<TitleParts, 'kind' | 'effects'>, effects: (k: Kind) => readonly string[], taken: readonly string[]): string[] {
  const used = [...taken], out: string[] = [];
  for (const k of kinds) { const t = autoTitle({ ...parts, kind: k, effects: effects(k) }, used); out.push(t); used.push(t); }
  return out;
}
