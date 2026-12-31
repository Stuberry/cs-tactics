// 03 P4-T3 group editor card: 580 wide, docked like the lineup editor, draft-protected. Members are occurrences
// (the same target twice = two rows, each with its own 用途); add / remove / drag or keyboard reorder.
import { useEffect, useRef, useState, type DragEvent, type KeyboardEvent } from 'react';
import type { WorkspaceModel } from '../../model/types';
import { Button, Dialog, Icon, IconButton, KindIcon, Segmented, Tag, TextArea, TextInput } from '../../ui';
import { zh } from '../../text/zh';
import { BRIEF_MAX, canAddGroup, changedGroupFields, moveRow, NAME_MAX, occurrences, searchCandidates, type MemberRow } from './editLogic';
import {
  askDeleteGroup, cancelDeleteGroup, deleteGroupNow, leaveGroupEdit, rowKey, saveGroupEdit, updateForm, useGroupEdit,
} from './editStore';
import '../editor/EditorCard.css';
import './GroupEditCard.css';

const t = zh.groupEdit;

export function GroupEditCard({ model, narrow }: { model: WorkspaceModel; narrow: boolean }) {
  const o = useGroupEdit(s => s.open);
  const [q, setQ] = useState('');
  const [addOpen, setAddOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [drag, setDrag] = useState<number | null>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  useEffect(() => { if (o && !o.original) nameRef.current?.focus(); }, [o?.groupId]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!o) return null;
  const f = o.form, busy = o.saving;
  const dirty = changedGroupFields(f, o.original).length > 0;
  const cands = searchCandidates(model, q, o.groupId);
  const flat: MemberRow['target'][] = [...cands.lineups.map(l => ({ type: 'recipe' as const, id: l.id })), ...cands.groups.map(g => ({ type: 'group' as const, id: g.id }))];
  const add = (target: MemberRow['target']) => {
    // Cycle prevention is the candidate list's job; the kernel's CYCLE is the last line (message on save).
    if (target.type === 'group' && !canAddGroup(model, o.groupId, target.id)) return;
    updateForm(x => ({ ...x, rows: [...x.rows, { key: rowKey(), target, note: null, label: null }] }));
  };
  const setRows = (fn: (rows: readonly MemberRow[]) => MemberRow[]) => updateForm(x => ({ ...x, rows: fn(x.rows) }));
  const onAddKey = (e: KeyboardEvent) => {
    if (e.nativeEvent.isComposing) return;
    if (e.key === 'ArrowDown') { e.preventDefault(); setActive(a => Math.min(flat.length - 1, a + 1)); setAddOpen(true); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setActive(a => Math.max(0, a - 1)); }
    else if (e.key === 'Enter') { e.preventDefault(); const c = flat[Math.min(active, flat.length - 1)]; if (c) add(c); }
    else if (e.key === 'Escape' && addOpen) { e.preventDefault(); e.stopPropagation(); setAddOpen(false); }
  };
  const onCardKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape' && !e.defaultPrevented && !document.querySelector('.dialog-backdrop')) { e.preventDefault(); void leaveGroupEdit(); }
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); void saveGroupEdit(); }
  };
  const rowName = (r: MemberRow) => r.target.type === 'recipe' ? model.lineupById.get(r.target.id)?.title ?? null : model.groupById.get(r.target.id)?.name ?? null;
  const onDrop = (to: number) => (e: DragEvent) => { e.preventDefault(); if (drag !== null) setRows(rows => moveRow(rows, drag, to)); setDrag(null); };
  let flatIndex = -1;
  const option = (target: MemberRow['target'], label: string, lead: React.ReactNode) => {
    flatIndex++;
    const i = flatIndex, n = occurrences(f.rows, target);
    return (
      <button key={`${target.type}:${target.id}`} type="button" role="option" className="ge-opt" aria-selected={i === active} data-target={`${target.type}:${target.id}`}
        onMouseDown={e => e.preventDefault()} onMouseEnter={() => setActive(i)} onClick={() => add(target)}>
        {lead}<span className="ge-opt-name">{label}</span>{n > 0 && <span className="ge-opt-in">{t.already(n)}</span>}
      </button>
    );
  };

  return (
    <aside className="ed card ge" role="dialog" aria-modal="false" aria-label={o.original ? t.titleEdit : t.titleNew} data-narrow={narrow || undefined} onKeyDown={onCardKey}>
      <header className="ed-head">
        <h2 className="ed-title">{o.original ? t.titleEdit : t.titleNew}</h2>
        {dirty && <span className="ed-dirty"><span className="ed-dirty-dot" aria-hidden="true" />{t.unsaved}</span>}
        <IconButton icon="close" size="sm" label={t.close} onClick={() => void leaveGroupEdit()} />
      </header>
      {o.error && <div className="ed-banner" data-tone="danger" role="alert"><span className="ed-banner-text">{o.error}</span></div>}
      <div className="ed-body ge-body">
        <section className="ed-sec">
          <label className="ge-field"><span className="ge-label">{t.name}</span>
            <TextInput ref={nameRef} value={f.name} maxLength={NAME_MAX} placeholder={t.namePh} aria-label={t.name} disabled={busy} onChange={v => updateForm(x => ({ ...x, name: v }))} />
          </label>
          <div className="ge-row2">
            <div className="ge-field"><span className="ge-label">{t.kind}</span>
              <Segmented size="sm" label={t.kind} disabled={busy} value={f.kind} options={(['variant', 'combo'] as const).map(k => ({ value: k, label: t.kindOpt[k] }))}
                onChange={v => updateForm(x => ({ ...x, kind: v as typeof x.kind }))} />
              <span className="ge-help">{t.kindHelp[f.kind]}</span>
            </div>
            <div className="ge-field"><span className="ge-label">{t.side}</span>
              <Segmented size="sm" label={t.side} disabled={busy} value={f.side} options={(['T', 'CT', 'both'] as const).map(s => ({ value: s, label: t.sides[s] }))}
                onChange={v => updateForm(x => ({ ...x, side: v as typeof x.side }))} />
            </div>
          </div>
          <label className="ge-field"><span className="ge-label">{t.brief}</span>
            <TextArea value={f.brief} maxLength={BRIEF_MAX} minRows={2} placeholder={t.briefPh} aria-label={t.brief} disabled={busy} onChange={v => updateForm(x => ({ ...x, brief: v }))} />
          </label>
        </section>
        <section className="ed-sec">
          <h3 className="ge-label">{t.members(f.rows.length)}</h3>
          {f.rows.length === 0 ? <p className="ge-empty">{t.membersEmpty}</p> : (
            <ol className="ge-rows" aria-label={t.members(f.rows.length)}>
              {f.rows.map((r, i) => {
                const name = rowName(r);
                const l = r.target.type === 'recipe' ? model.lineupById.get(r.target.id) : null;
                const g = r.target.type === 'group' ? model.groupById.get(r.target.id) : null;
                return (
                  <li key={r.key} className="ge-member" data-target={`${r.target.type}:${r.target.id}`} data-dragging={drag === i || undefined}
                    draggable={!busy} onDragStart={e => { setDrag(i); e.dataTransfer.effectAllowed = 'move'; }} onDragEnd={() => setDrag(null)}
                    onDragOver={e => { if (drag !== null) e.preventDefault(); }} onDrop={onDrop(i)}>
                    <span className="ge-grip" aria-hidden="true" title={t.drag}><Icon name="grip" size={14} /></span>
                    <span className="ge-n">{f.kind === 'combo' ? i + 1 : ''}</span>
                    {l ? <span className="ge-kind" style={{ ['--k' as string]: `var(--kind-${l.kind})` }}><KindIcon kind={l.kind} size={14} /></span>
                      : g ? <Tag tone={g.kind}>{zh.filter.groupKind[g.kind]}</Tag> : null}
                    <span className="ge-name" data-missing={name === null || undefined}>{name ?? t.missing}</span>
                    <input className="ge-note" type="text" value={r.note ?? ''} placeholder={t.notePh} aria-label={t.note} maxLength={80} disabled={busy}
                      onChange={e => { const v = e.target.value; setRows(rows => rows.map(x => (x.key === r.key ? { ...x, note: v || null } : x))); }} />
                    <span className="ge-tools">
                      <IconButton icon="chevronUp" size="sm" label={t.moveUp} disabled={busy || i === 0} onClick={() => setRows(rows => moveRow(rows, i, i - 1))} />
                      <IconButton icon="chevronDown" size="sm" label={t.moveDown} disabled={busy || i === f.rows.length - 1} onClick={() => setRows(rows => moveRow(rows, i, i + 1))} />
                      <IconButton icon="close" size="sm" label={t.remove(name ?? t.missing)} disabled={busy} onClick={() => setRows(rows => rows.filter(x => x.key !== r.key))} />
                    </span>
                  </li>
                );
              })}
            </ol>
          )}
          <div className="ge-add">
            <span className="ge-add-box"><Icon name="plus" size={14} />
              <input type="text" className="ge-add-input" value={q} placeholder={t.addPh} aria-label={t.add} role="combobox" aria-expanded={addOpen} disabled={busy}
                onFocus={() => setAddOpen(true)} onBlur={() => setAddOpen(false)} onChange={e => { setQ(e.target.value); setActive(0); setAddOpen(true); }} onKeyDown={onAddKey} />
            </span>
            {addOpen && (
              <div className="ge-results" role="listbox" aria-label={t.add}>
                {flat.length === 0 && <p className="ge-empty">{t.addNone}</p>}
                {cands.lineups.length > 0 && <div className="ge-results-h">{t.addLineups}</div>}
                {cands.lineups.map(l => option({ type: 'recipe', id: l.id }, l.title, <span className="ge-kind" style={{ ['--k' as string]: `var(--kind-${l.kind})` }}><KindIcon kind={l.kind} size={14} /></span>))}
                {cands.groups.length > 0 && <div className="ge-results-h">{t.addGroups}</div>}
                {cands.groups.map(g => option({ type: 'group', id: g.id }, g.name, <Tag tone={g.kind}>{zh.filter.groupKind[g.kind]}</Tag>))}
              </div>
            )}
          </div>
        </section>
      </div>
      <footer className="ed-foot ge-foot">
        {o.original && <Button size="sm" variant="ghost" icon="trash" className="ge-del" disabled={busy} onClick={() => askDeleteGroup(model)}>{t.del}</Button>}
        <span className="ge-foot-gap" />
        <Button size="sm" disabled={busy} onClick={() => void leaveGroupEdit()}>{t.cancel}</Button>
        <Button size="sm" variant="primary" disabled={busy} onClick={() => void saveGroupEdit()}>{busy ? t.saving : t.save}</Button>
      </footer>
      <Dialog open={!!o.deleteAsk} title={t.delTitle(o.original?.name ?? '')} cancelLabel={t.cancel} onCancel={cancelDeleteGroup}
        primary={{ label: t.del, danger: true, onClick: () => void deleteGroupNow() }}>
        <p>{t.delBody}{o.deleteAsk && o.deleteAsk.parents > 0 ? t.delParents(o.deleteAsk.parents) : ''}</p>
      </Dialog>
    </aside>
  );
}
