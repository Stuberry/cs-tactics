// 03 P3-T3..T13: the lineup editor card (580 wide, docked right under the top bar; a full-height sheet when narrow).
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { Kind } from '../../../src-tauri/bindings/Kind';
import type { Status } from '../../../src-tauri/bindings/Status';
import type { GroupKind } from '../../../src-tauri/bindings/GroupKind';
import type { Kernel } from '../../kernel/client';
import type { WorkspaceModel } from '../../model';
import { useWorkspace } from '../../query';
import { useApp } from '../app';
import { isWriteLocked } from '../../kernel/writeLock';
import {
  type LineupDraft, type PointDraft, kindSet, isDirty, toggleKind, setEditKind, autoTitles,
  isPendingTechnique, pendingTechnique, pendingTechniqueName,
} from './draft';
import { restAttachments, filledCount, type KindImages, type SlotId } from './slots';
import { LIMITS, type DraftIssue } from './save';
import { isFrozen } from './save';
import { saveBlock, isUploading, hasFailedUpload, pointStandImage, activeSection, byUsage, type SaveBlock } from './ui';
import { localSharedCount } from './preview';
import {
  useEditor, editorStore, update, repick, save, leave, answerLeave, answerReplace, addImages, clearSlot, retryUpload, removeUpload,
  select, removePrefill, abandon, reloadKeepMine, discardMine, saveAsNew, dropProtected, deleteLineup, closeEditor, type ImageSourceIn, type SelectedSlot,
} from './useEditor';
import { PointBlock } from './PointBlock';
import { SlotGrid } from './SlotGrid';
import { VideoField } from './VideoField';
import { ImpactFooter } from './ImpactFooter';
import { Button, Chip, ComboboxList, Dialog, IconButton, KindIcon, RecentMenu, Segmented, TextArea, TextInput, toast } from '../../ui';
import { TagChoices } from '../../ui/TagChoices';
import { fallbacks, recentFor, type Fallbacks, type RecentField } from '../recent/recent';
import { prefillLabels } from '../workspace/logic';
import { zh } from '../../text/zh';
import './EditorCard.css';

const t = zh.editor;
const MAIN: Kind[] = ['smoke', 'molotov', 'he', 'flash'];
const EXTRA: Kind[] = ['decoy', 'other'];
const SECTIONS = ['main', 'images', 'notes', 'more'] as const;
type Section = typeof SECTIONS[number];

function Counted({ value, max, children }: { value: string; max: number; children: ReactNode }) {
  return (
    <div className="ed-counted">
      {children}
      {value.length >= max * 0.8 && <span className="ed-counter" data-full={value.length >= max || undefined}>{t.counter(value.length, max)}</span>}
    </div>
  );
}
function Field({ label, hint, children }: { label: string; hint?: string | undefined; children: ReactNode }) {
  return (
    <div className="ed-field">
      <div className="ed-field-label"><span>{label}</span>{hint && <span className="ed-hint">{hint}</span>}</div>
      {children}
    </div>
  );
}
const issueText = (i: DraftIssue) => i.key === 'position' ? t.issue.position(i.role === 'stand' ? t.stand : t.land) : t.issue[i.key];
const blockText = (b: SaveBlock) => (b.reason === 'invalid' ? issueText(b.issue) : t.block[b.reason] ?? '');

export interface EditorCardProps { model: WorkspaceModel; kernel: Kernel; narrow: boolean }

export function EditorCard({ model, kernel, narrow }: EditorCardProps) {
  const draft = useEditor(s => s.draft);
  if (!draft) return null;
  return <EditorBody model={model} kernel={kernel} narrow={narrow} draft={draft} />;
}

function EditorBody({ model, kernel, narrow, draft }: EditorCardProps & { draft: LineupDraft }) {
  const view = useWorkspace(s => s.view)!;
  const revision = useWorkspace(s => s.revision);
  const em = useMemo(() => ({ revision, view }), [revision, view]);
  const st = useEditor(s => s);
  const write = useApp(s => s.write);
  const picking = !!st.pick;
  const frozen = isFrozen(st.progress) || !!st.saving;
  const dirty = isDirty(draft, em);
  const k = draft.activeKind;
  const ks = kindSet(draft, k);
  const isNew = draft.origin.kind === 'new';
  const selfId = draft.origin.kind === 'edit' ? draft.origin.lineupId : null;

  // ---- derived lists ----
  const names = useMemo(() => [...new Set(view.locations.filter(l => l.mapId === view.map.id).map(l => l.name.trim()).filter(Boolean))], [view]);
  const techTags = useMemo(() => model.tags.filter(x => x.dimension === 'technique'), [model]);
  const fb = useMemo(() => fallbacks(model), [model]);
  const techOptions = useMemo(() => {
    const counts = new Map<string, number>();
    for (const l of model.lineups) for (const n of l.techniqueNames) counts.set(n, (counts.get(n) ?? 0) + 1);
    // Recently used techniques first; the rest by usage. Read once per model, not per keystroke.
    return [...new Set([...recentFor('technique', { fallback: fb.technique }), ...byUsage(counts, techTags.map(x => x.name))])];
  }, [model, techTags, fb]);
  // `items` thunk for RecentMenu: runs only when a field opens its menu.
  const recent = (f: RecentField, value: string) => () => recentFor(f, { exclude: value, fallback: fb[f] });
  const effectOptions = useMemo(() => {
    const counts = new Map<string, number>();
    for (const l of model.lineups) if (l.id !== selfId) for (const e of l.effects) counts.set(e, (counts.get(e) ?? 0) + 1);
    return byUsage(counts, counts.keys());
  }, [model, selfId]);
  const techName = (id: string) => (isPendingTechnique(id) ? pendingTechniqueName(id) : model.tagById.get(id)?.name ?? id);
  const issues = st.issues;
  const block = saveBlock({
    dirty, uploading: isUploading(st.uploads), failedUploads: hasFailedUpload(st.uploads), issues, writeLocked: isWriteLocked() || write === 'writing',
    awaitingRefresh: st.refreshFailed || write === 'committedAwaitingRefresh', previewUnknown: st.preview.state === 'unknown', saving: !!st.saving, frozen: isFrozen(st.progress),
  });
  const standLoc = draft.stand.mode === 'existing' ? view.locations.find(l => l.id === (draft.stand as Extract<PointDraft, { mode: 'existing' }>).pointId) ?? null : null;
  const standImage = pointStandImage(draft.stand, standLoc);
  const counts = filledCount(ks.images, !!standImage);
  const rest = draft.origin.kind === 'edit' && draft.kinds[0] === draft.origin.original.recipe.kind ? restAttachments(draft.origin.original.recipe.attachments).map(r => r.attachment) : [];

  // ---- scroll spy ----
  const bodyRef = useRef<HTMLDivElement>(null);
  const secRefs = useRef<Record<Section, HTMLElement | null>>({ main: null, images: null, notes: null, more: null });
  const [active, setActive] = useState<Section>('main');
  const onScroll = () => {
    const b = bodyRef.current;
    if (!b) return;
    const top = b.getBoundingClientRect().top;
    const tops = SECTIONS.map(s => secRefs.current[s]?.getBoundingClientRect().top ?? Infinity);
    setActive(SECTIONS[activeSection(tops, top)]!);
  };
  const goTo = (s: Section) => {
    const el = secRefs.current[s], b = bodyRef.current;
    if (el && b) b.scrollTo({ top: b.scrollTop + el.getBoundingClientRect().top - b.getBoundingClientRect().top - 8 });
    setActive(s);
  };
  const [showMoreKinds, setShowMoreKinds] = useState(() => draft.kinds.some(x => EXTRA.includes(x)));
  const [groupAsk, setGroupAsk] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const titleRef = useRef<HTMLInputElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const fileTarget = useRef<SelectedSlot | null>(null);
  const cardRef = useRef<HTMLElement>(null);

  // Focus the title (first field) after each pick completes.
  useEffect(() => { if (!picking) titleRef.current?.focus({ preventScroll: true }); }, [st.focusNonce, picking]);

  // ---- keyboard / paste / unload ----
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      const s = editorStore.getState();
      // Workspace handles Escape during picking in capture, before this listener.
      if (e.defaultPrevented || s.leaveAsk || s.replaceAsk || s.pick) return;
      if (document.querySelector('.dialog-backdrop')) return;
      if (e.key === 'Escape') {
        const a = document.activeElement as HTMLElement | null;
        const inDropdown = a?.getAttribute('aria-expanded') === 'true';
        if (inDropdown) return;
        e.preventDefault();
        void leave('escape');
      } else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); void save(); }
    };
    const paste = (e: ClipboardEvent) => {
      const s = editorStore.getState();
      if (!s.draft || s.pick || !e.clipboardData) return;
      const target = e.target as HTMLElement | null;
      const inCard = !!target && (cardRef.current?.contains(target) || target === document.body || target === document.documentElement);
      if (!inCard) return;
      const files = Array.from(e.clipboardData.files).filter(f => f.type.startsWith('image/'));
      if (!files.length) return;
      const textField = target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target?.isContentEditable;
      if (textField && e.clipboardData.getData('text')) return;
      e.preventDefault();
      void addImages(files.map(file => ({ kind: 'file', file })));
    };
    const unload = (e: BeforeUnloadEvent) => {
      const s = editorStore.getState();
      if (s.draft && (isDirty(s.draft, null) || s.saving || isFrozen(s.progress))) { e.preventDefault(); e.returnValue = ''; }
    };
    document.addEventListener('keydown', key);
    document.addEventListener('paste', paste);
    window.addEventListener('beforeunload', unload);
    return () => { document.removeEventListener('keydown', key); document.removeEventListener('paste', paste); window.removeEventListener('beforeunload', unload); };
  }, []);

  // ---- actions ----
  const setKs = (patch: Partial<ReturnType<typeof kindSet>>) => update(d => ({ ...d, perKind: { ...d.perKind, [d.activeKind]: { ...kindSet(d, d.activeKind), ...patch } } }));
  const setPoint = (role: 'stand' | 'land', p: PointDraft) => update(d => ({ ...d, [role]: p }));
  const pickFiles = async (target: SelectedSlot) => {
    select(target);
    const paths = await kernel.chooseFiles('image', true).catch(() => null);
    if (paths === null) { fileTarget.current = target; fileRef.current?.click(); return; }
    if (paths.length) void addImages(paths.map(path => ({ kind: 'path', path })), paths.length === 1 ? target : null);
  };
  const onFiles = (list: FileList | null) => {
    const files: ImageSourceIn[] = Array.from(list ?? []).map(file => ({ kind: 'file', file }));
    const target = fileTarget.current; fileTarget.current = null;
    if (files.length) void addImages(files, files.length === 1 ? target : null);
    if (fileRef.current) fileRef.current.value = '';
  };
  const pointShared = (p: PointDraft) => (p.mode === 'existing'
    ? (st.preview.state === 'ok' && p.edits && p.scope === 'shared' ? st.preview.others.length : localSharedCount(view, p.pointId, selfId)) : 0);
  const nearbyLoc = (id: string | null) => (id ? view.locations.find(l => l.id === id) ?? null : null);
  const reuse = (role: 'stand' | 'land', pointId: string) => setPoint(role, { mode: 'existing', pointId, edits: null, scope: 'shared' });

  const kindOptions = (showMoreKinds ? [...MAIN, ...EXTRA] : MAIN).map(x => ({ value: x, label: <span className="ed-kind-opt"><KindIcon kind={x} size={14} />{zh.kinds[x].short}</span>, ariaLabel: zh.kinds[x].name }));
  const kindBar = draft.kinds.length > 1 && (
    <div className="ed-kindbar">
      <Segmented size="sm" label={t.kindsLabel} value={k} options={draft.kinds.map(x => ({ value: x, label: <span className="ed-kind-opt"><KindIcon kind={x} size={14} />{zh.kinds[x].short}</span> }))}
        onChange={v => update(d => ({ ...d, activeKind: v as Kind }))} />
      <span className="ed-hint">{t.perKindNote}</span>
    </div>
  );
  const prefillChips = isNew && st.prefillItems.length > 0 ? prefillLabels({ kinds: [], side: 'both', tagIds: [], techniqueIds: [], status: 'new', groupIds: [], items: st.prefillItems }, model) : [];
  const areaTags = model.tags.filter(x => x.dimension === 'area'), natureTags = model.tags.filter(x => x.dimension === 'nature');
  const groupNames = model.groups.map(g => g.name);
  const groupValues = [...draft.groupIds.map(id => model.groupById.get(id)?.name ?? id), ...draft.pendingGroups.map(g => g.name)];
  const titleAuto = draft.titleAuto;
  const textDisabled = frozen;

  const banner = st.banner;
  const bannerEl = banner && (
    <div className="ed-banner" data-tone={banner.type === 'overlaps' ? 'warn' : banner.problem.state === 'conflict' || banner.partial ? 'warn' : 'danger'} role="alert">
      {banner.type === 'overlaps' ? <span>{t.overlaps(banner.fields.map(f => t.field[f]).join('、'))}</span> : (
        <>
          <span className="ed-banner-text">
            {banner.message ? messageText(banner.message) : banner.problem.message ? (t as Record<string, unknown>)[banner.problem.message] as string : ''}
            {banner.problem.state === 'fatal' && !banner.partial && <details><summary>{t.details}</summary><code>{banner.problem.detail}</code></details>}
          </span>
          <span className="ed-banner-actions">
            {banner.partial ? (<>
              <Button size="sm" variant="primary" onClick={() => void save()}>{banner.groupsOnly ? t.retryGroups : t.retryRest}</Button>
              <Button size="sm" onClick={() => void abandon()}>{t.leaveAsIs}</Button>
            </>) : banner.problem.state === 'conflict' ? (<>
              <Button size="sm" variant="primary" onClick={() => void reloadKeepMine()}>{t.reloadKeep}</Button>
              <Button size="sm" onClick={discardMine}>{t.discardMine}</Button>
            </>) : banner.problem.state === 'missing' ? (<>
              <Button size="sm" variant="primary" onClick={saveAsNew}>{t.saveAsNew}</Button>
              <Button size="sm" onClick={discardMine}>{t.discard}</Button>
            </>) : banner.problem.state === 'protected' ? (<>
              <Button size="sm" onClick={() => toast(zh.workspace.libraryTodo, 'info')}>{t.upgrade}</Button>
              <Button size="sm" variant="primary" onClick={dropProtected}>{t.dropProtected}</Button>
            </>) : banner.problem.state === 'fatal' ? <Button size="sm" variant="primary" onClick={() => void save()}>{t.retry}</Button> : null}
          </span>
        </>
      )}
    </div>
  );

  return (
    <aside ref={cardRef} className="ed card" role="dialog" aria-modal="false" aria-label={isNew ? t.titleNew : t.titleEdit}
      data-narrow={narrow || undefined} data-collapsed={(narrow && picking) || undefined} data-picking={picking || undefined}>
      <header className="ed-head">
        <h2 className="ed-title">{isNew ? t.titleNew : t.titleEdit}</h2>
        {dirty && <span className="ed-dirty"><span className="ed-dirty-dot" aria-hidden="true" />{t.unsaved}</span>}
        {narrow && picking && <span className="ed-hint">{t.collapsedPicking}</span>}
        <IconButton icon="close" size="sm" label={t.close} onClick={() => void leave('closeCard')} />
      </header>
      <div className="ed-fields" inert={narrow && picking}>
        {bannerEl}
        {st.saving && <div className="ed-progress" role="status">{t.savingStep(Math.min(st.saving.done + 1, st.saving.total), st.saving.total)}</div>}
        {prefillChips.length > 0 && (
          <div className="ed-prefill">
            <span className="ed-hint">{t.prefillFrom}</span>
            {st.prefillItems.map((it, i) => <Chip key={i} variant="outline" clearLabel={t.removePrefill(prefillChips[i] ?? '')} onClear={() => removePrefill(it)}>{prefillChips[i]}</Chip>)}
          </div>
        )}
        <nav className="ed-tabs" role="tablist">
          {SECTIONS.map(s => (
            <button key={s} type="button" role="tab" className="ed-tab" aria-selected={active === s} onClick={() => goTo(s)}>
              {t.tabs[s]}
              {s === 'images' && <span className="ed-tab-sub">{t.imagesCount(counts.filled, counts.total)}</span>}
              {s === 'more' && <span className="ed-tab-sub">{t.tabsMoreSub}</span>}
            </button>
          ))}
        </nav>
        <div className="ed-body" ref={bodyRef} onScroll={onScroll}>
          {/* 要点 */}
          <section ref={el => { secRefs.current.main = el; }} className="ed-sec" aria-label={t.tabs.main}>
            <div className="ed-titlebox">
              <Counted value={draft.title} max={LIMITS.title}>
                <input ref={titleRef} className="ed-title-input" value={draft.title} maxLength={LIMITS.title} aria-label={t.titleLabel} disabled={textDisabled}
                  onChange={e => { const v = e.target.value; update(d => ({ ...d, title: v, titleAuto: false })); }} />
              </Counted>
              {titleAuto ? <span className="ed-auto">{t.autoNamed}</span>
                : <button type="button" className="ed-link" disabled={textDisabled} onClick={() => update(d => ({ ...d, titleAuto: true, title: autoTitles(d, em)[d.kinds[0]!] ?? '' }))}>{t.restoreAuto}</button>}
            </div>
            <div className="ed-row">
              <Segmented size="md" label={t.kindsLabel} disabled={frozen}
                {...(isNew
                  ? { mode: 'multi' as const, value: draft.kinds, onChange: (v: string[]) => update(d => { const add = v.find(x => !d.kinds.includes(x as Kind)); const rm = d.kinds.find(x => !v.includes(x)); return toggleKind(d, (add ?? rm) as Kind); }) }
                  : { value: draft.kinds[0]!, onChange: (v: string) => update(d => setEditKind(d, v as Kind)) })}
                options={kindOptions} />
              {!showMoreKinds && <button type="button" className="ed-link" onClick={() => setShowMoreKinds(true)}>{t.kindsMore}</button>}
              <Segmented size="md" mode="multi" label={t.sideLabel} disabled={frozen} value={[...(draft.sideT ? ['T'] : []), ...(draft.sideCT ? ['CT'] : [])]}
                options={[{ value: 'T', label: 'T' }, { value: 'CT', label: 'CT' }]}
                onChange={v => update(d => ({ ...d, sideT: v.includes('T'), sideCT: v.includes('CT') }))} />
              <span className="ed-hint">{isNew ? t.kindsHintNew : t.kindsHintEdit}</span>
            </div>
            {kindBar}
            <div className="ed-field-label"><span>{t.pointsLabel}</span><span className="ed-hint">{t.pointsHint}</span></div>
            <div className="ed-points">
              {(['stand', 'land'] as const).map(role => (
                <PointBlock key={role} role={role} point={st.pick ? st.pick[role] : draft[role]} locations={view.locations} names={names} mapId={view.map.id}
                  shared={pointShared(st.pick ? st.pick[role] : draft[role])} picking={st.pick?.step === role} nearby={nearbyLoc(st.nearby[role])} disabled={frozen}
                  onChange={p => setPoint(role, p)} onRepick={() => repick(role)} onClear={() => setPoint(role, { mode: 'none' })} onReuse={id => reuse(role, id)} fallbacks={fb} />
              ))}
            </div>
            <div className="ed-row ed-row-combos">
              <Field label={t.techniques}>
                <ComboboxList options={techOptions} values={ks.techniqueIds.map(techName)} placeholder={t.techniquesPh} ariaLabel={t.techniques}
                  onChange={vals => setKs({ techniqueIds: vals.map(n => techTags.find(x => x.name === n)?.id ?? pendingTechnique(n)) })} />
              </Field>
              <Field label={t.effects}>
                <ComboboxList options={effectOptions} values={ks.effects} placeholder={t.effectsPh} ariaLabel={t.effects} onChange={vals => setKs({ effects: vals })} />
              </Field>
            </div>
            {st.showIssues && issues.length > 0 && <p className="ed-issue" role="alert">{issueText(issues[0]!)}</p>}
          </section>

          {/* 图片 */}
          <section ref={el => { secRefs.current.images = el; }} className="ed-sec" aria-label={t.tabs.images}>
            <div className="ed-field-label"><span>{t.imagesLabel}</span><span className="ed-hint">{t.imagesHint}</span></div>
            {kindBar}
            <SlotGrid kind={k} images={ks.images} standImage={standImage} standEnabled={draft.stand.mode !== 'none'} rest={rest} uploads={st.uploads}
              selected={st.selected} disabled={frozen} onSelect={select} onAdd={(f, target) => void addImages(f, target)} onPick={target => void pickFiles(target)}
              onClear={(slot: SlotId, i: number) => clearSlot(slot, i)} onImages={(images: KindImages) => setKs({ images })} onRetry={retryUpload} onRemove={removeUpload} />
          </section>

          {/* 说明 */}
          <section ref={el => { secRefs.current.notes = el; }} className="ed-sec" aria-label={t.tabs.notes}>
            <Field label={t.howTo} hint={t.howToHint}>
              <Counted value={draft.text} max={LIMITS.text}>
                <RecentMenu disabled={textDisabled} items={recent('howTo', draft.text)} onPick={v => update(d => ({ ...d, text: v }))}>
                  <TextArea value={draft.text} maxLength={LIMITS.text} minRows={3} aria-label={t.howTo} disabled={textDisabled} onChange={v => update(d => ({ ...d, text: v }))} />
                </RecentMenu>
              </Counted>
            </Field>
            <Field label={t.detail}>
              <Counted value={draft.detail} max={LIMITS.detail}>
                <RecentMenu disabled={textDisabled} items={recent('detail', draft.detail)} onPick={v => update(d => ({ ...d, detail: v }))}>
                  <TextInput value={draft.detail} maxLength={LIMITS.detail} aria-label={t.detail} disabled={textDisabled} onChange={v => update(d => ({ ...d, detail: v }))} />
                </RecentMenu>
              </Counted>
            </Field>
            <div className="ed-row ed-row-2">
              {(['stand', 'land'] as const).map(role => <PointNote key={role} role={role} draft={draft} view={view} disabled={textDisabled || draft[role].mode === 'none'} onChange={p => setPoint(role, p)} fallback={fb.pointNote} />)}
            </div>
            <Field label={t.notes}>
              <Counted value={draft.notes} max={LIMITS.notes}>
                <RecentMenu disabled={textDisabled} items={recent('notes', draft.notes)} onPick={v => update(d => ({ ...d, notes: v }))}>
                  <TextArea value={draft.notes} maxLength={LIMITS.notes} minRows={2} aria-label={t.notes} disabled={textDisabled} onChange={v => update(d => ({ ...d, notes: v }))} />
                </RecentMenu>
              </Counted>
            </Field>
          </section>

          {/* 更多 */}
          <section ref={el => { secRefs.current.more = el; }} className="ed-sec" aria-label={t.tabs.more}>
            <div className="ed-more-head">{t.tabs.more}</div>
              <Field label={t.video}>
                <VideoField value={draft.video} disabled={frozen} recent={fb.videoUrl} onChange={v => update(d => ({ ...d, video: v }))} onCopied={() => toast(t.copied)}
                  onChooseFile={async () => { const r = await kernel.chooseFiles('video', false).catch(() => null); return r?.[0] ?? null; }} />
              </Field>
              {[[t.nature, natureTags], [t.area, areaTags]].map(([label, tags]) => (
                <Field key={label as string} label={label as string}>
                  <div className="ed-chips">
                    <TagChoices options={tags as typeof areaTags} selected={draft.tagIds} disabled={frozen}
                      onChange={tagIds => update(d => ({ ...d, tagIds }))} />
                  </div>
                </Field>
              ))}
              <Field label={t.groups}>
                <ComboboxList options={groupNames} values={groupValues} placeholder={t.groupsPh} ariaLabel={t.groups}
                  onChange={vals => {
                    const added = vals.find(v => !groupValues.includes(v));
                    if (added && !model.groups.some(g => g.name === added)) { setGroupAsk(added); return; }
                    update(d => ({
                      ...d,
                      groupIds: vals.map(v => model.groups.find(g => g.name === v)?.id).filter((x): x is string => !!x),
                      pendingGroups: d.pendingGroups.filter(g => vals.includes(g.name)),
                    }));
                  }} />
                {groupAsk && (
                  <div className="ed-groupask" role="group">
                    <span>{t.newGroupAs(groupAsk)}</span>
                    {(['variant', 'combo'] as GroupKind[]).map(kind => (
                      <Button key={kind} size="sm" onClick={() => { const name = groupAsk; setGroupAsk(null); update(d => ({ ...d, pendingGroups: [...d.pendingGroups, { key: `g-${Date.now()}`, name, kind }] })); }}>{t.groupKind[kind]}</Button>
                    ))}
                    <Button size="sm" variant="ghost" onClick={() => setGroupAsk(null)}>{t.cancel}</Button>
                  </div>
                )}
              </Field>
              <Field label={t.status}>
                <Segmented size="sm" label={t.status} value={draft.status} disabled={frozen}
                  options={(['new', 'learning', 'mastered'] as Status[]).map(s => ({ value: s, label: zh.filter.status[s] }))}
                  onChange={v => update(d => ({ ...d, status: v as Status }))} />
              </Field>
              <Field label={t.source}>
                <Counted value={draft.source} max={LIMITS.source}>
                  <RecentMenu disabled={textDisabled} items={recent('source', draft.source)} onPick={v => update(d => ({ ...d, source: v }))}>
                    <TextInput value={draft.source} maxLength={LIMITS.source} aria-label={t.source} disabled={textDisabled} onChange={v => update(d => ({ ...d, source: v }))} />
                  </RecentMenu>
                </Counted>
              </Field>
          </section>
        </div>
        <footer className="ed-foot">
          {!isNew ? <Button variant="ghost" icon="trash" className="ed-del" disabled={frozen} onClick={() => setConfirmDelete(true)}>{t.del}</Button> : <span />}
          <ImpactFooter draft={draft} preview={st.preview} model={em} />
          <span className="ed-foot-actions">
            <Button onClick={() => void leave('closeCard')}>{t.cancel}</Button>
            <Button variant="primary" loading={!!st.saving} disabled={!!block} title={block ? blockText(block) : undefined} shortcut={t.saveKey}
              onClick={() => void save()}>{st.saving ? t.saving : t.save}</Button>
          </span>
        </footer>
      </div>
      <input ref={fileRef} type="file" accept="image/*" multiple hidden onChange={e => onFiles(e.target.files)} />
      <Dialog open={!!st.leaveAsk} title={t['leave.title']} cancelLabel={t.leaveContinue} onCancel={() => answerLeave('continue')}
        secondary={{ label: t.leaveDiscard, danger: true, onClick: () => answerLeave('discard') }} primary={{ label: t.leaveSave, onClick: () => answerLeave('save') }}>
        {st.leaveAsk && (
          <>
            <p>{st.leaveAsk.items.map(f => t.field[f]).join('、')}{st.leaveAsk.more ? ` ${t.leaveMore(st.leaveAsk.items.length + st.leaveAsk.more)}` : ''}</p>
            {st.leaveAsk.remaining ? <p>{t.leaveRemaining(st.leaveAsk.remaining)}</p> : null}
            <p>{t.leaveBody}</p>
          </>
        )}
      </Dialog>
      <Dialog open={!!st.replaceAsk} title={t.replaceConfirm(st.replaceAsk?.count ?? 0)} cancelLabel={t.keepEditing} onCancel={() => answerReplace(false)}
        primary={{ label: t.replaceOk, onClick: () => answerReplace(true) }}>
        <p>{t.replaceBody}</p>
      </Dialog>
      <Dialog open={confirmDelete} title={t.deleteTitle(draft.origin.kind === 'edit' ? draft.origin.original.recipe.title : '')} cancelLabel={t.cancel}
        onCancel={() => setConfirmDelete(false)} primary={{ label: t.del, danger: true, onClick: () => { setConfirmDelete(false); void deleteLineup().then(ok => { if (ok) toast(t.deleted); }); } }}>
        {t.deleteBody}
      </Dialog>
    </aside>
  );
}

function PointNote({ role, draft, view, disabled, onChange, fallback }: { role: 'stand' | 'land'; draft: LineupDraft; view: { locations: readonly import('../../../src-tauri/bindings/Location').Location[] }; disabled: boolean; onChange(p: PointDraft): void; fallback: Fallbacks['pointNote'] }) {
  const p = draft[role];
  const loc = p.mode === 'existing' ? view.locations.find(l => l.id === p.pointId) ?? null : null;
  const value = p.mode === 'new' ? p.note : p.mode === 'existing' ? (p.edits?.note ?? loc?.note ?? '') : '';
  const label = role === 'stand' ? t.standNote : t.landNote;
  const setNote = (v: string) => {
    if (p.mode === 'new') onChange({ ...p, note: v });
    else if (p.mode === 'existing') {
      const edits = { ...(p.edits ?? {}) };
      if (v.trim() === (loc?.note ?? '').trim()) delete edits.note; else edits.note = v;
      onChange({ ...p, edits: Object.keys(edits).length ? edits : null });
    }
  };
  return (
    <Field label={label}>
      <div className="ed-note">
        <span className="ed-point-glyph" data-role={role} aria-hidden="true" />
        <Counted value={value} max={LIMITS.pointNote}>
          <RecentMenu disabled={disabled} items={() => recentFor('pointNote', { exclude: value, fallback })} onPick={setNote}>
            <TextInput value={value} maxLength={LIMITS.pointNote} aria-label={label} disabled={disabled}
              onChange={setNote} />
          </RecentMenu>
        </Counted>
      </div>
    </Field>
  );
}

function messageText(m: import('./save').SaveMessage): string {
  switch (m.key) {
    case 'save.techniqueFailed': return t['save.techniqueFailed'](m.name);
    case 'save.techniquesSavedLineupNot': return t['save.techniquesSavedLineupNot'](m.names);
    case 'save.pointSavedLineupNot': return t['save.pointSavedLineupNot'](m.name, m.affected);
    case 'save.lineupSavedGroupFailed': return t['save.lineupSavedGroupFailed'](m.name);
    case 'save.lineupSavedPointFailed': return t['save.lineupSavedPointFailed'](m.name);
    default: return t[m.key];
  }
}
export { closeEditor };
