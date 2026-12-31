// 03 P3-T7: the authoritative shared-impact preview. Pure request building + an injected-kernel runner.
// Existing lineups -> preview_edit_recipe; new lineups editing an existing point, direct point edits and drags ->
// preview_edit_location (a new lineup does not exist yet, so a recipe preview would say NOT_FOUND).
import type { Kernel } from '../../kernel/client';
import { toKernelError, type KernelError } from '../../kernel/errors';
import type { EditRecipeInput } from '../../../src-tauri/bindings/EditRecipeInput';
import type { EditLocationInput } from '../../../src-tauri/bindings/EditLocationInput';
import type { LocationPatch } from '../../../src-tauri/bindings/LocationPatch';
import type { EditorModel, LineupDraft } from './draft';
import { buildSavePlan, type IdGen } from './save';

export type PreviewRequest =
  | { command: 'none'; key: string }
  | { command: 'previewEditRecipe'; recipe: EditRecipeInput; locations: EditLocationInput[]; key: string }
  | { command: 'previewEditLocation'; locations: EditLocationInput[]; key: string };

/** Stable across retries of the same content: ids are placeholders and timestamps are ignored. */
const previewGen = (): IdGen => { let n = 0; return { uuid: () => `preview-${++n}`, now: () => 0 }; };
export const fingerprint = (v: unknown) => JSON.stringify(v, (k, x) => (k === 'updatedAt' || k === 'createdAt' ? undefined : x));
const keyOf = (revision: number, v: unknown) => `${revision}:${fingerprint(v)}`;

const hasPointEdits = (d: LineupDraft) => [d.stand, d.land].some(p => p.mode === 'existing' && p.edits && Object.keys(p.edits).length > 0);

export function previewRequest(draft: LineupDraft, model: EditorModel): PreviewRequest {
  if (!hasPointEdits(draft)) return { command: 'none', key: keyOf(model.revision, null) };
  const built = buildSavePlan({ ...draft, ids: null }, model, previewGen());
  if (!built.ok) return { command: 'none', key: keyOf(model.revision, built.issues) };
  const rev = model.revision;
  const locations = built.plan.commands.flatMap(c => (c.type === 'editLocation' ? [{ ...c.input, expectedRevision: rev }] : []));
  const main = built.plan.commands[built.plan.mainIndex];
  if (draft.origin.kind === 'edit' && main?.type === 'editRecipe') {
    const recipe = { ...main.input, expectedRevision: rev };
    return { command: 'previewEditRecipe', recipe, locations, key: keyOf(rev, [recipe, locations]) };
  }
  if (!locations.length) return { command: 'none', key: keyOf(rev, null) }; // independent copy: nobody else affected
  return { command: 'previewEditLocation', locations, key: keyOf(rev, locations) };
}
/** Direct point edit or a drag (P3-T15). */
export function pointEditPreview(locationId: string, patch: LocationPatch, revision: number): PreviewRequest {
  const locations = [{ expectedRevision: revision, locationId, patch, updatedAt: 0 }];
  return { command: 'previewEditLocation', locations, key: keyOf(revision, locations) };
}

export type PreviewResult =
  | { state: 'ok'; baseRevision: number; affectedRecipeIds: string[] }
  | { state: 'stale' }
  /** Failure is NOT "zero affected": show "暂时无法确认影响范围" and block saving. */
  | { state: 'unknown'; error: KernelError };

export async function runPreview(kernel: Kernel, req: PreviewRequest): Promise<PreviewResult> {
  if (req.command === 'none') return { state: 'ok', baseRevision: -1, affectedRecipeIds: [] };
  try {
    const out = new Set<string>(); let base = -1;
    if (req.command === 'previewEditRecipe') { const r = await kernel.previewEditRecipe(req.recipe); base = r.baseRevision; r.affectedRecipeIds.forEach(id => out.add(id)); }
    for (const l of req.locations) { const r = await kernel.previewEditLocation(l); base = r.baseRevision; r.affectedRecipeIds.forEach(id => out.add(id)); }
    return { state: 'ok', baseRevision: base, affectedRecipeIds: [...out] };
  } catch (e) {
    const err = toKernelError(e);
    return err.code === 'STALE_PREVIEW' || err.code === 'CONFLICT' ? { state: 'stale' } : { state: 'unknown', error: err };
  }
}
/** "另有 n 颗": the preview result minus the lineup being edited. */
export const othersAffected = (r: PreviewResult, selfIds: readonly string[]) => (r.state === 'ok' ? r.affectedRecipeIds.filter(id => !selfIds.includes(id)) : null);

/** Cache by revision + draft fingerprint; any change of either is a miss. */
export function createPreviewCache(max = 32) {
  const m = new Map<string, PreviewResult>();
  return {
    get: (key: string) => m.get(key),
    set(key: string, v: PreviewResult) { if (v.state !== 'ok') return; m.set(key, v); while (m.size > max) m.delete(m.keys().next().value!); },
    clear: () => m.clear(),
  };
}
/** Local count for immediate display (PointVM.asStand ∪ asLand minus the current lineup). */
export function localSharedCount(view: EditorModel['view'], pointId: string, selfId: string | null): number {
  return view.recipes.filter(r => r.recipe.id !== selfId && (r.recipe.standLocationId === pointId || r.recipe.landLocationId === pointId)).length;
}
