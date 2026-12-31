// 03 P3-T12: conflict / missing / protected / fatal handling as states + message keys (no UI).
// The committed-awaiting-refresh state itself is owned by features/knowledgeWrite.ts (not rewritten here).
import type { KernelError } from '../../kernel/errors';
import type { Attachment } from '../../../src-tauri/bindings/Attachment';
import type { KnowledgeWriteState } from '../knowledgeWrite';
import {
  type EditorModel, type LineupDraft, type OriginalObjects, type FieldName, type KindSet,
  FIELD_NAMES, createDraftEdit, draftFields, kindSet, emptyKindSet,
} from './draft';
import type { KindImages, ImageItem } from './slots';

export type SaveProblem =
  | { state: 'conflict'; message: 'conflict.changedElsewhere'; actions: ['reloadKeepMine', 'discardMine'] }
  | { state: 'stalePreview'; message: null; actions: ['silentRepreview'] }
  | { state: 'missing'; message: 'conflict.lineupDeleted'; actions: ['saveAsNew', 'discard'] }
  | { state: 'protected'; message: 'conflict.protectedLibrary'; actions: ['upgradeLibrary', 'dropProtectedFields'] }
  | { state: 'busy'; message: 'conflict.busy'; actions: [] }
  | { state: 'fatal'; message: 'conflict.saveFailed'; detail: string; actions: ['retry'] };

export function classifySaveError(e: KernelError): SaveProblem {
  if (e.code === 'STALE_PREVIEW') return { state: 'stalePreview', message: null, actions: ['silentRepreview'] };
  switch (e.kind) {
    case 'conflict': return { state: 'conflict', message: 'conflict.changedElsewhere', actions: ['reloadKeepMine', 'discardMine'] };
    case 'missing': return { state: 'missing', message: 'conflict.lineupDeleted', actions: ['saveAsNew', 'discard'] };
    case 'protected': return { state: 'protected', message: 'conflict.protectedLibrary', actions: ['upgradeLibrary', 'dropProtectedFields'] };
    case 'busy': return { state: 'busy', message: 'conflict.busy', actions: [] };
    default: return { state: 'fatal', message: 'conflict.saveFailed', detail: `${e.code}: ${e.message}`, actions: ['retry'] };
  }
}
/** Write succeeded but the re-read failed: banner + all writes disabled until a re-read succeeds. */
export const refreshBanner = (s: KnowledgeWriteState) => (s === 'committedAwaitingRefresh' ? { message: 'conflict.savedNotRefreshed' as const, action: 'reload' as const, writesDisabled: true } : null);

// ---- "重新读取并保留我的修改" ----

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const mediaKey = (a: Attachment | undefined) => (a ? `${a.purpose}:${a.media.hash}.${a.media.ext}` : '');
/** Image origins point into the OLD array; re-point them at the matching entry of the NEW one (or treat as added). */
function remap(images: KindImages, oldAtts: readonly Attachment[], newAtts: readonly Attachment[]): KindImages {
  const used = new Set<number>();
  const one = (it: ImageItem | null): ImageItem | null => {
    if (!it || it.origin === null) return it;
    const k = mediaKey(oldAtts[it.origin]);
    const j = newAtts.findIndex((a, i) => !used.has(i) && mediaKey(a) === k);
    if (j >= 0) used.add(j);
    return { media: it.media, origin: j >= 0 ? j : null };
  };
  return { move: one(images.move), aim: one(images.aim), detail: one(images.detail), timing: one(images.timing), effect: images.effect.map(one) as ImageItem[], extra: images.extra.map(one) as ImageItem[] };
}

type Setter = (mine: LineupDraft, theirs: LineupDraft) => void;
const perKind = (pick: keyof KindSet): Setter => (mine, theirs) => {
  for (const k of mine.kinds) mine.perKind[k] = { ...(mine.perKind[k] ?? emptyKindSet()), [pick]: structuredClone(kindSet(theirs, k)[pick]) };
};
const SETTERS: Record<FieldName, Setter> = {
  title: (m, t) => { m.title = t.title; m.titleAuto = t.titleAuto; },
  kinds: (m, t) => { m.kinds = [...t.kinds]; m.activeKind = t.activeKind; m.perKind = { ...t.perKind, ...m.perKind }; },
  side: (m, t) => { m.sideT = t.sideT; m.sideCT = t.sideCT; },
  stand: (m, t) => { m.stand = structuredClone(t.stand); },
  land: (m, t) => { m.land = structuredClone(t.land); },
  techniques: perKind('techniqueIds'), effects: perKind('effects'), images: perKind('images'),
  aim: (m, t) => { m.aim = structuredClone(t.aim); },
  text: (m, t) => { m.text = t.text; }, detail: (m, t) => { m.detail = t.detail; }, notes: (m, t) => { m.notes = t.notes; }, source: (m, t) => { m.source = t.source; },
  video: (m, t) => { m.video = structuredClone(t.video); },
  tags: (m, t) => { m.tagIds = [...t.tagIds]; },
  groups: (m, t) => { m.groupIds = [...t.groupIds]; },
  status: (m, t) => { m.status = t.status; },
};

/**
 * Rebase an edit draft on the newly read original: fields only I changed stay mine, fields only they changed
 * are taken, fields both changed keep my value and are reported as overlaps for a second confirmation.
 */
export function rebaseDraft(draft: LineupDraft, fresh: OriginalObjects, model: EditorModel): { draft: LineupDraft; overlaps: FieldName[] } {
  if (draft.origin.kind !== 'edit') return { draft, overlaps: [] };
  const theirs = createDraftEdit(fresh, model);
  const base = draft.origin.baseline, mineF = draftFields(draft), theirF = theirs.origin.baseline;
  const out: LineupDraft = structuredClone(draft);
  const overlaps: FieldName[] = [];
  for (const f of FIELD_NAMES) {
    const mineChanged = !same(mineF[f], base[f]), theirsChanged = !same(theirF[f], base[f]);
    if (!mineChanged) SETTERS[f](out, theirs);
    else if (theirsChanged && !same(mineF[f], theirF[f])) overlaps.push(f);
  }
  const oldAtts = draft.origin.original.recipe.attachments, newAtts = fresh.recipe.attachments;
  for (const k of out.kinds) { const s = out.perKind[k]; if (s) s.images = remap(s.images, oldAtts, newAtts); }
  out.origin = { ...theirs.origin };
  return { draft: out, overlaps };
}

/** "另存为新道具": the deleted lineup's content becomes a new draft (images re-added, ids fresh). */
export function draftAsNew(draft: LineupDraft): LineupDraft {
  const out: LineupDraft = structuredClone(draft);
  for (const k of out.kinds) {
    const s = out.perKind[k];
    if (!s) continue;
    const z = (it: ImageItem | null) => (it ? { media: it.media, origin: null } : null);
    s.images = { move: z(s.images.move), aim: z(s.images.aim), detail: z(s.images.detail), timing: z(s.images.timing), effect: s.images.effect.map(i => ({ media: i.media, origin: null })), extra: s.images.extra.map(i => ({ media: i.media, origin: null })) };
  }
  const empty: LineupDraft = { ...out, title: '', titleAuto: true, perKind: {}, text: '', detail: '', notes: '', source: '', video: null, tagIds: [], groupIds: [], pendingGroups: [], aim: null, stand: { mode: 'none' }, land: { mode: 'none' } };
  return { ...out, ids: null, groupIds: [], origin: { kind: 'new', prefill: {}, baseline: draftFields(empty) } };
}

/** "去掉这两项再保存": 投掷细节 and 道具效果 go back to what was stored (empty for new drafts). */
export function dropProtectedFields(draft: LineupDraft): LineupDraft {
  const out: LineupDraft = structuredClone(draft);
  const o = draft.origin.kind === 'edit' ? draft.origin.original.recipe : null;
  out.detail = o?.techniqueDetail ?? '';
  for (const k of out.kinds) {
    const s = out.perKind[k];
    if (s) s.effects = o ? (o.effects?.length ? [...o.effects] : o.effect?.trim() ? [o.effect.trim()] : []) : [];
  }
  return out;
}
