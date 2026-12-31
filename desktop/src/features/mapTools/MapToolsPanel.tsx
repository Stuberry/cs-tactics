import { useId, useRef, useState, type ReactNode } from 'react';
import type { Coordinate } from '../../../src-tauri/bindings/Coordinate';
import type { Kernel } from '../../kernel/client';
import type { MapNote } from '../../kernel/mapTools';
import type { TagVM } from '../../model/types';
import { zh } from '../../text/zh';
import { Button, Chip, ComboboxList, Dialog, Icon, IconButton, Segmented, TextArea, TextInput, Thumb, toast } from '../../ui';
import type { VideoDraft } from '../editor/draft';
import { VideoField } from '../editor/VideoField';
import { openViewer } from '../lineup/viewer';
import { isHttpUrl, withStart } from '../lineup/video';
import { thumbLoader } from '../list/thumbs';
import type { MapPick, MapToolsSession, ToolSection } from './useMapTools';
import type { LineupIndex } from '../mapNotes/lineupRefs';
import { KindIcon } from '../../ui';
import { matchesTags, orderedTags, recordName } from './noteText';
import { LeadLine, TagList, TagPicker } from './NoteParts';
import './MapTools.css';

const t = zh.mapTools;

const formatCoordinate = (c: Coordinate) => `${(c.x * 100).toFixed(1)}%, ${(c.y * 100).toFixed(1)}%`;

function Position({ role, value, tools }: { role: MapPick; value: Coordinate | null; tools: MapToolsSession }) {
  return (
    <div className="map-tools-position">
      <span>{t.positions[role]} <small>{value ? formatCoordinate(value) : t.noPosition}</small></span>
      <Button size="sm" disabled={tools.busy} aria-pressed={tools.pick === role} onClick={() => tools.setPick(tools.pick === role ? null : role)}>
        {tools.pick === role ? t.cancelPick : value ? t.repick : t.pick}
      </Button>
      {role === 'coordinate' && value && <IconButton icon="close" size="sm" label={t.removePosition} disabled={tools.busy} onClick={() => {
        tools.setPick(null);
        tools.updateDraft({ coordinate: null });
      }} />}
    </div>
  );
}

function toVideoDraft(video: MapNote['video']): VideoDraft | null {
  if (video?.kind === 'url') return { kind: 'url', url: video.url ?? '', start: video.start, end: video.end };
  if (video?.kind === 'local') return { kind: 'local', file: video.file ?? '', start: video.start, end: video.end };
  return null;
}

function NoteImages({ note, tools, kernel }: { note: MapNote; tools: MapToolsSession; kernel: Kernel }) {
  const fileInput = useRef<HTMLInputElement>(null);
  const images = note.attachments.map((attachment, index) => ({ media: attachment.media, name: attachment.label ?? t.image(index + 1) }));
  const choose = async () => {
    const paths = await kernel.chooseFiles('image', true).catch(() => {
      toast(t.imageImportFailed, 'error');
      return [];
    });
    if (paths === null) { fileInput.current?.click(); return; }
    if (paths.length) await tools.addImages(note.id, paths.map(path => ({ kind: 'path', path })));
  };
  return (
    <div className="map-tools-field">
      <div className="map-tools-images">
        {images.map((image, index) => (
          <div className="map-tools-image" key={index}>
            <button type="button" aria-label={image.name} onClick={() => openViewer(images, index, 'other')}>
              <Thumb width={80} height={54} kind="other" load={thumbLoader(image.media)} alt={image.name} />
            </button>
            {tools.draft?.kind === 'notes' && <IconButton icon="close" size="sm" disabled={tools.busy} label={t.removeImage(image.name)}
              onClick={() => tools.updateDraft({ attachments: note.attachments.filter((_, i) => index !== i) })} />}
          </div>
        ))}
      </div>
      {tools.draft?.kind === 'notes' && <>
        <Button size="sm" disabled={tools.busy} onClick={() => void choose()}>{t.addImages}</Button>
        <input ref={fileInput} type="file" accept="image/*" multiple hidden onChange={event => {
          const sources = Array.from(event.target.files ?? [], file => ({ kind: 'file' as const, file }));
          event.target.value = '';
          if (sources.length) void tools.addImages(note.id, sources);
        }} />
      </>}
    </div>
  );
}

/** Unique labels for the lineup combobox; repeated titles get a running number. */
function lineupLabels(index: LineupIndex) {
  const seen = new Map<string, number>(), byLabel = new Map<string, string>(), byId = new Map<string, string>();
  for (const info of [...index.values()].sort((a, b) => a.title.localeCompare(b.title))) {
    const n = (seen.get(info.title) ?? 0) + 1;
    seen.set(info.title, n);
    const label = n > 1 ? `${info.title}（${n}）` : info.title;
    byLabel.set(label, info.id); byId.set(info.id, label);
  }
  return { byLabel, byId };
}

function LineupRefList({ ids, index, onOpen }: { ids: readonly string[]; index: LineupIndex; onOpen(id: string): void }) {
  if (!ids.length) return null;
  return <div className="map-tools-field">{t.lineupRefs}
    <ul className="map-tools-lineups">
      {ids.map(id => {
        const info = index.get(id);
        return <li key={id}>{info
          ? <button type="button" onClick={() => onOpen(id)}><span style={{ color: `var(--kind-${info.kind})` }}><KindIcon kind={info.kind} size={14} /></span>{info.title}</button>
          : <span className="map-tools-missing">{t.lineupMissing}</span>}</li>;
      })}
    </ul>
  </div>;
}

interface Props {
  section: ToolSection;
  tools: MapToolsSession;
  kernel: Kernel;
  tags: readonly TagVM[];
  mapId: string;
  locate(coordinate: Coordinate): void;
  lineups: LineupIndex;
  onOpenLineup(id: string): void;
  /** Notes section: the canvas layers list, shown on its own tab. */
  layers?: ReactNode;
}

export function MapToolsPanel({ section, tools, kernel, tags, mapId, locate, lineups, onOpenLineup, layers }: Props) {
  const formId = useId();
  const [tab, setTab] = useState<'notes' | 'layers'>('notes');
  const showLayers = !!layers && tab === 'layers';
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [tagFilter, setTagFilter] = useState<string[]>([]);
  const allItems = tools.data[section];
  const usedTags = section === 'notes' ? orderedTags(tags, [...new Set(tools.data.notes.flatMap(note => note.tagIds))]) : [];
  const activeFilter = tagFilter.filter(id => usedTags.some(tag => tag.id === id));
  const items = activeFilter.length ? allItems.filter(item => 'tagIds' in item && matchesTags(item.tagIds, activeFilter)) : allItems;
  const selected = items.find(item => item.id === tools.selection);
  const draft = tools.draft;
  const video = selected && 'video' in selected ? selected.video : null;
  const handleVideo = async () => {
    try {
      if (video?.kind === 'local' && selected && tools.snapshot) await kernel.openMapNoteVideo(mapId, selected.id, tools.snapshot.revision);
      else if (video?.url && isHttpUrl(video.url)) await kernel.openExternalUrl(withStart(video.url, video.start));
    } catch { toast(zh.lineup.videoFailed, 'error'); }
  };

  return (
    <aside className="map-tools-panel" aria-label={t.panel[section]}>
      <header className="map-tools-head">
        {layers ? <Segmented label={t.noteTabs} size="sm" value={tab} options={[{ value: 'notes', label: t.tabs.notes }, { value: 'layers', label: t.tabs.layers }]}
          onChange={v => void (async () => { if (v === 'layers' && !await tools.leave(true)) return; setTab(v as 'notes' | 'layers'); })()} /> : <h2>{t.panel[section]}</h2>}
        {!showLayers && <Button size="sm" variant="primary" disabled={!tools.snapshot || tools.busy} onClick={() => void tools.start(section)}>
          <Icon name="plus" size={16} />{t.create[section]}
        </Button>}
      </header>
      {!tools.snapshot ? (
        tools.loadFailed
          ? <div className="map-tools-empty" role="alert">{t.loadFailed}<Button size="sm" onClick={() => void tools.load()}>{zh.workspace.retry}</Button></div>
          : <p className="map-tools-empty" role="status">{zh.ui.loading}</p>
      ) : <>
        {showLayers ? <div className="map-tools-body">{layers}</div> : <div className="map-tools-body">
          {usedTags.length > 0 && <div className="map-tools-filter" role="group" aria-label={t.tagFilter}>
            {usedTags.map(tag => {
              const on = activeFilter.includes(tag.id);
              return <Chip key={tag.id} variant={on ? 'on' : 'outline'} pressed={on}
                onClick={() => setTagFilter(on ? activeFilter.filter(id => id !== tag.id) : [...activeFilter, tag.id])}>{tag.name}</Chip>;
            })}
            {activeFilter.length > 0 && <Button size="sm" variant="ghost" onClick={() => setTagFilter([])}>{t.clearTagFilter}</Button>}
          </div>}
          {items.length > 0 && <ul className="map-tools-records" aria-label={t.panel[section]}>
            {items.map(item => (
              <li key={item.id}><button type="button" aria-pressed={tools.selection === item.id} aria-label={recordName(item)} disabled={tools.busy} onClick={() => void tools.select(item.id)}>
                <LeadLine title={item.title} text={item.text} />
                {'tagIds' in item && <TagList tags={tags} ids={item.tagIds} />}
              </button></li>
            ))}
          </ul>}
          {!selected && !draft && allItems.length === 0 && <p className="map-tools-empty">{t.empty[section]}</p>}
          {!selected && !draft && allItems.length > 0 && items.length === 0 && <p className="map-tools-empty">{t.noMatch}</p>}
          {draft ? (
            <form id={formId} className="map-tools-detail" onSubmit={event => { event.preventDefault(); void tools.save(); }}>
              <div className="map-tools-compose">
                <TextInput value={draft.value.title} maxLength={100} disabled={tools.busy} aria-label={t.title}
                  placeholder={t.title} onChange={title => tools.updateDraft({ title })} />
                <TextArea value={draft.value.text} disabled={tools.busy} maxLength={8000} aria-label={t.text} placeholder={t.text} onChange={text => tools.updateDraft({ text })} />
                <small>{t.titleHint}</small>
              </div>
              {draft.kind === 'wallbangs' ? <>
                <Position role="attack" value={draft.value.attack} tools={tools} />
                <Position role="target" value={draft.value.target} tools={tools} />
              </> : <>
                <Position role="coordinate" value={draft.value.coordinate} tools={tools} />
                {lineups.size > 0 && (() => {
                  const { byLabel, byId } = lineupLabels(lineups);
                  const ids = draft.value.recipeIds ?? [];
                  return <div className="map-tools-field">{t.lineupRefs}
                    <ComboboxList strict options={[...byLabel.keys()]} values={ids.map(id => byId.get(id) ?? t.lineupMissing)} placeholder={t.lineupRefsPlaceholder} ariaLabel={t.lineupRefs}
                      onChange={labels => {
                        const next = labels.map(label => byLabel.get(label) ?? ids.find(id => !byId.has(id))).filter((id): id is string => !!id);
                        tools.updateDraft(next.length ? { recipeIds: [...new Set(next)] } : { recipeIds: undefined });
                      }} />
                  </div>;
                })()}
                {tags.length > 0 && <TagPicker tags={tags} selected={draft.value.tagIds} disabled={tools.busy} onChange={tagIds => tools.updateDraft({ tagIds })} />}
                <NoteImages note={draft.value} tools={tools} kernel={kernel} />
                <div className="map-tools-field">{zh.editor.video}
                  <VideoField key={draft.value.id} value={toVideoDraft(draft.value.video)} disabled={tools.busy} onCopied={() => toast(zh.editor.copied)}
                    onChooseFile={async () => (await kernel.chooseFiles('video', false).catch(() => null))?.[0] ?? null}
                    onChange={value => tools.updateDraft({ video: value ? {
                      kind: value.kind, url: value.kind === 'url' ? value.url : null, file: value.kind === 'local' ? value.file : null,
                      start: value.start, end: value.end, title: draft.value.video?.title ?? null,
                    } : null }, draft.value.id)} />
                </div>
              </>}
            </form>
          ) : selected && (
            <section className="map-tools-detail">
              {selected.title && <h3>{selected.title}</h3>}
              {selected.text && <p className="map-tools-text">{selected.text}</p>}
              {'attack' in selected ? <>
                <div className="map-tools-position">
                  <span>{t.positions.attack} <small>{formatCoordinate(selected.attack)}</small></span>
                  <Button size="sm" onClick={() => locate(selected.attack)}>{t.locate}</Button>
                </div>
                <div className="map-tools-position">
                  <span>{t.positions.target} <small>{formatCoordinate(selected.target)}</small></span>
                  <Button size="sm" onClick={() => locate(selected.target)}>{t.locate}</Button>
                </div>
              </> : <>
                {selected.coordinate && <div className="map-tools-position">
                  <span>{t.positions.coordinate} <small>{formatCoordinate(selected.coordinate)}</small></span>
                  <Button size="sm" onClick={() => locate(selected.coordinate!)}>{t.locate}</Button>
                </div>}
                <TagList tags={tags} ids={selected.tagIds} />
                <LineupRefList ids={selected.recipeIds ?? []} index={lineups} onOpen={onOpenLineup} />
                {selected.attachments.length > 0 && <NoteImages note={selected} tools={tools} kernel={kernel} />}
                {video && <Button size="sm" onClick={() => void handleVideo()}>{t.openVideo}</Button>}
              </>}
              <div className="map-tools-actions">
                <Button size="sm" variant="danger" disabled={tools.busy} onClick={() => setConfirmDelete(selected.id)}>{t.delete}</Button>
                <Button size="sm" disabled={tools.busy} onClick={() => void tools.start(section, selected.id)}>{t.edit}</Button>
              </div>
            </section>
          )}
        </div>}
        {(draft || (section === 'notes' && tools.boardDirty)) && (
          <footer className="map-tools-footer">
            {tools.boardDirty && <span>{t.drawingUnsaved}</span>}
            <div className="map-tools-actions">
              {draft ? <>
                <Button size="sm" disabled={tools.busy} onClick={() => void tools.leave(true)}>{zh.authoring.cancel}</Button>
                <Button type="submit" form={formId} size="sm" variant="primary" disabled={tools.busy || tools.boardPending}>{zh.authoring.save}</Button>
              </> : <Button size="sm" variant="primary" disabled={tools.busy || tools.boardPending} onClick={() => void tools.save()}>{t.saveDrawing}</Button>}
            </div>
          </footer>
        )}
      </>}
      {confirmDelete && <Dialog open title={t.deleteTitle} cancelLabel={zh.authoring.cancel} onCancel={() => setConfirmDelete(null)}
        primary={{ label: t.delete, danger: true, onClick: () => { void tools.remove(section, confirmDelete); setConfirmDelete(null); } }}>
        <p>{(() => { const item = allItems.find(row => row.id === confirmDelete); return item ? recordName(item) : null; })()}</p>
      </Dialog>}
    </aside>
  );
}
