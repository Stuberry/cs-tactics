// P6-T2 标签: four groups; create, inline rename (duplicates rejected), colour, drag reorder, delete (K-11 now in the kernel).
import { useMemo, useState } from 'react';
import type { Tag } from '../../../src-tauri/bindings/Tag';
import type { TagDimension } from '../../../src-tauri/bindings/TagDimension';
import type { DeleteTagPreview } from '../../../src-tauri/bindings/DeleteTagPreview';
import { Button, Dialog, TextInput, toast } from '../../ui';
import { zh } from '../../text/zh';
import { checkTagName, nextOrder, reorderPlan, TAG_GROUPS, tagsOfGroup } from './logic';
import { TagRow } from './TagRow';
import { errorText, type LibraryApi, type LibraryData } from './useLibraryData';
import './Library.css';

const t = zh.library.tags;
const nameError = (r: 'empty' | 'duplicate' | 'unchanged') => (r === 'empty' ? t.emptyName : r === 'duplicate' ? t.duplicate : undefined);

export function TagsSection({ data, api }: { data: LibraryData; api: LibraryApi }) {
  const usage = useMemo(() => new Map(Object.entries(data.tagUsage)), [data.tagUsage]);
  const [removing, setRemoving] = useState<{ tag: Tag; preview: DeleteTagPreview } | null>(null);

  const rename = async (tag: Tag, raw: string): Promise<string | null> => {
    const c = checkTagName(data.tags, tag.dimension, raw, tag.id);
    if (!c.ok) return c.reason === 'unchanged' ? null : nameError(c.reason) ?? null;
    const ok = await api.write(t.rename, x => (tag.dimension === 'technique'
      ? x.kernel.renameTechniqueTag({ expectedRevision: x.revision, id: tag.id, name: c.name })
      : x.kernel.editTag({ expectedRevision: x.revision, tagId: tag.id, patch: { name: { op: 'set', value: c.name } } })), t.renamed);
    return ok ? null : '';
  };
  const recolor = (tag: Tag, color: string | null) => void api.write(t.color, x => x.kernel.editTag({ expectedRevision: x.revision, tagId: tag.id,
    patch: { color: color ? { op: 'set', value: color } : { op: 'clear' } } }), t.colorSaved);
  const reorder = (group: Tag[], fromId: string, toIndex: number) => {
    const plan = reorderPlan(group, fromId, toIndex);
    if (!plan.length) return;
    void api.write(t.drag, async x => {
      let rev = x.revision;
      for (const p of plan) rev = (await x.kernel.editTag({ expectedRevision: rev, tagId: p.id, patch: { order: { op: 'set', value: p.order } } })).revision;
    }, t.reordered);
  };
  const askRemove = async (tag: Tag) => {
    try { setRemoving({ tag, preview: await data.kernel.previewDeleteTag({ expectedRevision: data.revision, tagId: tag.id }) }); }
    catch (e) { toast(`${zh.library.failed(t.remove)}：${errorText(e)}`, 'error'); void api.reload(); }
  };
  const remove = () => {
    if (!removing) return;
    const { tag, preview } = removing;
    const used = preview.affectedRecipeIds.length + preview.affectedGroupIds.length + preview.affectedLocationIds.length + preview.affectedMapNotes.length > 0;
    setRemoving(null);
    // F-11 pattern: "reject" when nothing uses it, so a reference added meanwhile fails with IN_USE instead of being dropped silently.
    void api.write(t.remove, x => x.kernel.deleteTag({ expectedRevision: x.revision, tagId: tag.id, references: used ? 'remove' : 'reject', expectedMapNotes: preview.affectedMapNotes, updatedAt: Date.now() }), t.removed);
  };
  const p = removing?.preview;
  return (
    <div className="lib-section">
      <h1 className="lib-h1">{zh.library.section.tags}</h1>
      {TAG_GROUPS.map(dim => (
        <TagGroup key={dim} dim={dim} tags={data.tags} usage={usage} api={api} data={data} onRename={rename} onColor={recolor} onReorder={reorder} onRemove={tag => void askRemove(tag)} />
      ))}
      <Dialog open={!!removing} title={removing ? t.removeTitle(removing.tag.name) : ''} onCancel={() => setRemoving(null)} cancelLabel={zh.library.cancel}
        primary={{ label: t.remove, danger: true, onClick: remove }}>
        <p className="lib-hint">{p && (p.affectedRecipeIds.length + p.affectedGroupIds.length + p.affectedLocationIds.length
          ? t.removeUsed(p.affectedRecipeIds.length, p.affectedGroupIds.length, p.affectedLocationIds.length) : t.removeUnused)}</p>
      {!!p?.affectedMapNotes.length && <p className="lib-hint">另有 {p.affectedMapNotes.length} 处地图笔记或图层使用此标签。</p>}
      </Dialog>
    </div>
  );
}

interface GroupProps {
  dim: TagDimension; tags: Tag[]; usage: Map<string, number>; api: LibraryApi; data: LibraryData;
  onRename: (tag: Tag, name: string) => Promise<string | null>; onColor: (tag: Tag, c: string | null) => void;
  onReorder: (group: Tag[], fromId: string, toIndex: number) => void; onRemove: (tag: Tag) => void;
}
function TagGroup({ dim, tags, usage, api, onRename, onColor, onReorder, onRemove }: GroupProps) {
  const group = useMemo(() => tagsOfGroup(tags, dim), [tags, dim]);
  const [name, setName] = useState('');
  const [error, setError] = useState<string | undefined>();
  const [ids, setIds] = useState(() => crypto.randomUUID());
  const [drag, setDrag] = useState<{ id: string; over: number | null } | null>(null);
  const create = async () => {
    const c = checkTagName(tags, dim, name);
    if (!c.ok) { setError(nameError(c.reason)); return; }
    setError(undefined);
    const ok = await api.write(t.create, x => (dim === 'technique'
      ? x.kernel.createTechniqueTag({ expectedRevision: x.revision, id: ids, name: c.name })
      : x.kernel.createTag({ expectedRevision: x.revision, tag: { id: ids, name: c.name, dimension: dim, color: null, order: nextOrder(group) } })), t.created);
    if (ok) { setName(''); setIds(crypto.randomUUID()); }
  };
  return (
    <section className="lib-panel" aria-label={t.group[dim]}>
      <h2 className="lib-h2">{t.group[dim]}</h2>
      {group.length === 0 && <p className="lib-hint">{t.empty}</p>}
      <ul className="lib-list" onDragOver={e => { if (drag) e.preventDefault(); }}>
        {group.map((tag, i) => (
          <TagRow key={tag.id} tag={tag} uses={usage.get(tag.id) ?? 0} dragging={drag?.id === tag.id} dropHere={!!drag && drag.over === i && drag.id !== tag.id}
            first={i === 0} last={i === group.length - 1}
            onRename={n => onRename(tag, n)} onColor={c => onColor(tag, c)} onRemove={() => onRemove(tag)}
            onMove={delta => onReorder(group, tag.id, i + delta)}
            onDragStart={() => setDrag({ id: tag.id, over: null })} onDragEnter={() => setDrag(d => (d ? { ...d, over: i } : d))}
            onDragEnd={() => setDrag(null)} onDrop={() => { if (drag) onReorder(group, drag.id, i); setDrag(null); }} />
        ))}
      </ul>
      <div className="lib-row">
        <div className="lib-row-grow">
          <TextInput value={name} maxLength={40} placeholder={t.newName} aria-label={`${t.group[dim]} ${t.newName}`} error={error}
            onChange={v => { setName(v); setError(undefined); }} onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); void create(); } }} />
        </div>
        <Button icon="plus" onClick={() => void create()}>{t.add}</Button>
      </div>
    </section>
  );
}
