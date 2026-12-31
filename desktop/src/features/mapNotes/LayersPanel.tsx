import { useState, type DragEvent, type ReactElement } from 'react';
import { ChevronDown, ChevronRight, Eye, EyeOff, Lock, LockOpen, MoreVertical, Play } from 'lucide-react';
import type { MapLayer } from '../../kernel/mapTools';
import type { TagVM } from '../../model/types';
import { BASE_LAYER } from '../../query/prefs';
import { zh } from '../../text/zh';
import { Button, Chip, Dialog, Icon, TextArea, TextInput, toast } from '../../ui';
import { LeadLine, TagPicker } from '../mapTools/NoteParts';
import { matchesTags, orderedTags, recordName } from '../mapTools/noteText';
import type { MapToolsSession } from '../mapTools/useMapTools';
import type { LineupGroupOption } from './LineupPanel';
import { anchorOf, type LineupIndex } from './lineupRefs';
import {
  LAYER_COLORS, MAX_LAYER_DEPTH, MAX_LAYERS, ancestorsOf, canMoveInto, countLayers, duplicateLayer, findLayer, insertLayer,
  lineupIdsOf, mapLayer, moveLayer, newLayer, placeOf, removeLayer, subtree,
} from './layers';
import type { LayerViewState } from './useLayerView';
import './LayersPanel.css';

const t = zh.mapTools.layers;
type SideFilter = 'all' | 'T' | 'CT';
type Drop = { id: string; zone: 'above' | 'below' | 'into' };

interface Props {
  tools: MapToolsSession;
  view: LayerViewState;
  tags: readonly TagVM[];
  lineups: LineupIndex;
  groups: readonly LineupGroupOption[];
  onPresent(lineupIds: string[]): void;
}

const layerName = (layer: MapLayer) => recordName(layer) || t.unnamed;
const refCount = (annotations: MapLayer['annotations']) => annotations.filter(a => a.kind === 'lineup').length;

/** The tactic layers of a map: a tree like image-editor layer groups, top row drawn on top. */
export function LayersPanel({ tools, view, tags, lineups, groups, onPresent }: Props) {
  const layers = tools.layerDraft;
  const [editing, setEditing] = useState<string | null>(null);
  const [menu, setMenu] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [pickGroup, setPickGroup] = useState(false);
  const [tagFilter, setTagFilter] = useState<string[]>([]);
  const [side, setSide] = useState<SideFilter>('all');
  const [drag, setDrag] = useState<string | null>(null);
  const [drop, setDrop] = useState<Drop | null>(null);
  const busy = tools.busy || !tools.snapshot;
  const total = countLayers(layers);
  const usedTags = orderedTags(tags, [...new Set(layers.flatMap(subtree).flatMap(l => l.tagIds))]);
  const activeTags = tagFilter.filter(id => usedTags.some(tag => tag.id === id));
  const filtering = activeTags.length > 0 || side !== 'all';
  const matches = (l: MapLayer) => matchesTags(l.tagIds, activeTags) && (side === 'all' || l.side === side || l.side === 'both');
  const relevant = (l: MapLayer): boolean => matches(l) || l.children.some(relevant);
  const active = view.active;
  const activeLayer = active ? findLayer(layers, active) : null;
  const depthOf = (id: string) => (ancestorsOf(layers, id)?.length ?? 0) + 1;

  const add = (parentId: string | null, seed?: Partial<MapLayer>) => {
    if (total >= MAX_LAYERS) { toast(t.tooMany, 'info'); return; }
    if (parentId && depthOf(parentId) >= MAX_LAYER_DEPTH) { toast(t.tooDeep, 'info'); return; }
    const layer = { ...newLayer(layers), ...seed };
    tools.editLayers(list => insertLayer(list, parentId, layer));
    if (parentId && view.collapsed.has(parentId)) view.toggleCollapsed(parentId);
    view.setActive(layer.id);
    if (!seed) setEditing(layer.id);
  };
  const edit = (id: string, change: Partial<MapLayer>) => tools.editLayers(list => mapLayer(list, id, l => ({ ...l, ...change })));
  const move = (id: string, parentId: string | null, index?: number) => {
    if (!canMoveInto(layers, id, parentId)) { if (parentId) toast(t.tooDeep, 'info'); return; }
    tools.editLayers(list => moveLayer(list, id, parentId, index));
  };
  const fromGroup = (group: LineupGroupOption) => {
    setPickGroup(false);
    const annotations = group.lineupIds.flatMap(id => {
      const info = lineups.get(id), at = info && anchorOf(info);
      return at ? [{ id: crypto.randomUUID(), kind: 'lineup' as const, recipeId: id, color: '#FFCD70', width: 0.0035, points: [at] }] : [];
    });
    add(null, { title: group.name, annotations });
  };

  function onDragOver(event: DragEvent<HTMLElement>, target: MapLayer) {
    if (!drag || drag === target.id) return;
    const box = event.currentTarget.getBoundingClientRect();
    const y = (event.clientY - box.top) / box.height;
    const zone: Drop['zone'] = y < 0.28 ? 'above' : y > 0.72 ? 'below' : 'into';
    const place = placeOf(layers, target.id);
    if (!place || !canMoveInto(layers, drag, zone === 'into' ? target.id : place.parentId)) { setDrop(null); return; }
    event.preventDefault();
    if (drop?.id !== target.id || drop.zone !== zone) setDrop({ id: target.id, zone });
  }
  function onDrop(event: DragEvent<HTMLElement>) {
    event.preventDefault();
    const id = drag, at = drop;
    setDrag(null); setDrop(null);
    if (!id || !at) return;
    const place = placeOf(layers, at.id);
    if (!place) return;
    // Rows show the top of the stack first, so "above" means after it in the array.
    if (at.zone === 'into') move(id, at.id);
    else move(id, place.parentId, at.zone === 'above' ? place.index + 1 : place.index);
  }

  const menuItems = (layer: MapLayer) => {
    const place = placeOf(layers, layer.id)!;
    const siblings = place.parentId ? findLayer(layers, place.parentId)!.children : layers;
    const below = siblings[place.index - 1];
    return [
      { label: t.edit, run: () => setEditing(layer.id) },
      { label: t.addChild, run: () => add(layer.id), disabled: depthOf(layer.id) >= MAX_LAYER_DEPTH },
      { label: t.duplicate, run: () => { if (total + subtree(layer).length > MAX_LAYERS) { toast(t.tooMany, 'info'); return; } tools.editLayers(list => insertLayer(list, place.parentId, duplicateLayer(layer), place.index + 1)); } },
      { label: t.moveUp, run: () => move(layer.id, place.parentId, place.index + 2), disabled: place.index >= siblings.length - 1 },
      { label: t.moveDown, run: () => move(layer.id, place.parentId, place.index - 1), disabled: place.index === 0 },
      { label: t.indent, run: () => below && move(layer.id, below.id), disabled: !below || !canMoveInto(layers, layer.id, below.id) },
      { label: t.outdent, run: () => { const up = placeOf(layers, place.parentId!)!; move(layer.id, up.parentId, up.index + 1); }, disabled: !place.parentId },
      { label: t.delete, run: () => setConfirmDelete(layer.id), danger: true },
    ];
  };

  const eye = (id: string, name: string) => {
    const shown = view.shown(id);
    return <button type="button" className="map-layer-eye" aria-pressed={!view.hidden.has(id)} aria-label={view.hidden.has(id) ? t.show(name) : t.hide(name)}
      title={t.soloHint} disabled={busy && !tools.snapshot} onClick={event => (event.altKey ? view.solo(id) : view.toggle(id))}>
      {shown ? <Eye size={15} aria-hidden="true" /> : <EyeOff size={15} aria-hidden="true" />}
    </button>;
  };

  const rows = (list: readonly MapLayer[], depth: number): ReactElement[] => [...list].reverse().flatMap(layer => {
    if (filtering && !relevant(layer)) return [];
    const name = layerName(layer);
    const folded = view.collapsed.has(layer.id) && !filtering;
    const lineupsHere = refCount(layer.annotations);
    const row = (
      <li key={layer.id} className="map-layer-row" data-layer-row={layer.id} data-active={active === layer.id || undefined}
        data-drop={drop?.id === layer.id ? drop.zone : undefined} data-dim={(filtering && !matches(layer)) || !view.shown(layer.id) || undefined}
        style={{ paddingInlineStart: `${4 + depth * 16}px` }}
        draggable={!busy} onDragStart={event => { setDrag(layer.id); setMenu(null); event.dataTransfer.effectAllowed = 'move'; event.dataTransfer.setData('text/plain', layer.id); }}
        onDragEnd={() => { setDrag(null); setDrop(null); }} onDragOver={event => onDragOver(event, layer)} onDragLeave={() => setDrop(d => (d?.id === layer.id ? null : d))} onDrop={onDrop}>
        {eye(layer.id, name)}
        {layer.children.length > 0
          ? <button type="button" className="map-layer-caret" aria-expanded={!folded} aria-label={folded ? t.expand(name) : t.collapse(name)} disabled={filtering}
            onClick={() => view.toggleCollapsed(layer.id)}>{folded ? <ChevronRight size={14} aria-hidden="true" /> : <ChevronDown size={14} aria-hidden="true" />}</button>
          : <span className="map-layer-caret" aria-hidden="true" />}
        <span className="map-layer-swatch" style={{ backgroundColor: layer.color }} aria-hidden="true" />
        <button type="button" className="map-layer-name" aria-pressed={active === layer.id} aria-label={name} onClick={() => view.setActive(layer.id)}>
          <LeadLine title={layer.title} text={layer.text || (layer.title ? '' : t.unnamed)} />
          {lineupsHere > 0 && <small>{t.lineupCount(lineupsHere)}</small>}
        </button>
        <button type="button" className="map-layer-lock" aria-pressed={layer.locked} aria-label={layer.locked ? t.unlock(name) : t.lock(name)} disabled={busy}
          onClick={() => edit(layer.id, { locked: !layer.locked })}>{layer.locked ? <Lock size={14} aria-hidden="true" /> : <LockOpen size={14} aria-hidden="true" />}</button>
        <button type="button" className="map-layer-more" aria-label={t.more(name)} aria-expanded={menu === layer.id} aria-haspopup="menu" disabled={busy}
          onClick={() => setMenu(menu === layer.id ? null : layer.id)}><MoreVertical size={15} aria-hidden="true" /></button>
        {menu === layer.id && <div className="map-layer-menu" role="menu" aria-label={t.more(name)} onKeyDown={event => { if (event.key === 'Escape') setMenu(null); }}
          onBlur={event => { const next = event.relatedTarget as Node | null; if (!event.currentTarget.contains(next) && !event.currentTarget.parentElement?.querySelector('.map-layer-more')?.contains(next)) setMenu(null); }}>
          {menuItems(layer).map((item, index) => <button key={item.label} type="button" role="menuitem" disabled={item.disabled} data-danger={item.danger || undefined} autoFocus={index === 0}
            onClick={() => { setMenu(null); item.run(); }}>{item.label}</button>)}
        </div>}
      </li>
    );
    return [row, ...(folded ? [] : rows(layer.children, depth + 1))];
  });

  const editingLayer = editing ? findLayer(layers, editing) : null;
  const deleting = confirmDelete ? findLayer(layers, confirmDelete) : null;
  const present = (layer: MapLayer | null) => {
    const ids = (layer ? lineupIdsOf(layer) : [...new Set(tools.annotationDraft.flatMap(a => a.kind === 'lineup' && a.recipeId ? [a.recipeId] : []))]).filter(id => lineups.has(id));
    if (!ids.length) { toast(t.presentEmpty, 'info'); return; }
    onPresent(ids);
  };
  const baseCount = refCount(tools.annotationDraft);
  const placeable = groups.map(g => ({ group: g, count: g.lineupIds.filter(id => { const info = lineups.get(id); return !!info && !!anchorOf(info); }).length })).filter(x => x.count > 0);

  return (
    <div className="map-layers">
      <div className="map-layers-bar">
        <Button size="sm" onClick={view.toggleAll} aria-pressed={!view.anyShown}>{view.anyShown ? t.hideAll : t.showAll}</Button>
        <Button size="sm" variant="ghost" onClick={() => view.solo(active ?? BASE_LAYER)}>{t.soloActive}</Button>
        <span className="map-layers-hint"><kbd>H</kbd></span>
      </div>
      {(usedTags.length > 0 || layers.some(l => subtree(l).some(x => x.side !== 'both'))) && <div className="map-tools-filter" role="group" aria-label={zh.mapTools.tagFilter}>
        <span role="group" aria-label={t.sideFilter} className="map-layers-sides">
          {(['all', 'T', 'CT'] as const).map(s => <Chip key={s} variant={side === s ? 'on' : 'outline'} pressed={side === s} onClick={() => setSide(s)}>
            {s === 'all' ? zh.filter.sideAll : s}</Chip>)}
        </span>
        {usedTags.map(tag => {
          const on = activeTags.includes(tag.id);
          return <Chip key={tag.id} variant={on ? 'on' : 'outline'} pressed={on}
            onClick={() => setTagFilter(on ? activeTags.filter(id => id !== tag.id) : [...activeTags, tag.id])}>{tag.name}</Chip>;
        })}
        {filtering && <Button size="sm" variant="ghost" onClick={() => { setTagFilter([]); setSide('all'); }}>{zh.mapTools.clearTagFilter}</Button>}
      </div>}
      <ul className="map-layer-list" aria-label={t.list}>
        {rows(layers, 0)}
        <li className="map-layer-row map-layer-base" data-active={active === null || undefined} data-dim={!view.shown(BASE_LAYER) || undefined}>
          {eye(BASE_LAYER, t.base)}
          <span className="map-layer-caret" aria-hidden="true" />
          <span className="map-layer-swatch" aria-hidden="true" />
          <button type="button" className="map-layer-name" aria-pressed={active === null} aria-label={t.base} onClick={() => view.setActive(null)}>
            <span className="map-tools-lead">{t.base}</span>{baseCount > 0 && <small>{t.lineupCount(baseCount)}</small>}
          </button>
        </li>
      </ul>
      {layers.length === 0 && <p className="map-tools-empty">{t.empty}</p>}
      <div className="map-layers-actions">
        <Button size="sm" variant="primary" disabled={busy} onClick={() => add(null)}><Icon name="plus" size={16} />{t.create}</Button>
        <Button size="sm" disabled={busy || !activeLayer || depthOf(activeLayer.id) >= MAX_LAYER_DEPTH} onClick={() => activeLayer && add(activeLayer.id)}>
          <Icon name="plus" size={16} />{t.createChild}</Button>
        {placeable.length > 0 && <Button size="sm" disabled={busy} onClick={() => setPickGroup(true)}>{t.fromGroup}</Button>}
        <Button size="sm" onClick={() => present(activeLayer)}><Play size={14} aria-hidden="true" />{t.present}</Button>
      </div>
      {editingLayer && <form className="map-tools-detail map-layer-edit" aria-label={t.edit} onSubmit={event => { event.preventDefault(); setEditing(null); }}>
        <div className="map-tools-compose">
          <TextInput value={editingLayer.title} maxLength={100} disabled={busy} aria-label={zh.mapTools.title} placeholder={zh.mapTools.title}
            onChange={title => edit(editingLayer.id, { title })} />
          <TextArea value={editingLayer.text} maxLength={8000} disabled={busy} aria-label={zh.mapTools.text} placeholder={zh.mapTools.text}
            onChange={text => edit(editingLayer.id, { text })} />
          <small>{zh.mapTools.titleHint}</small>
        </div>
        <div className="map-tools-field">{t.side}
          <span className="map-layers-sides" role="group" aria-label={t.side}>
            {(['both', 'T', 'CT'] as const).map(s => <Chip key={s} variant={editingLayer.side === s ? 'on' : 'outline'} pressed={editingLayer.side === s}
              onClick={() => edit(editingLayer.id, { side: s })}>{s === 'both' ? zh.filter.sideBoth : s}</Chip>)}
          </span>
        </div>
        <div className="map-tools-field">{t.color}
          <span className="map-layer-colors" role="group" aria-label={t.color}>
            {LAYER_COLORS.map(c => <button key={c} type="button" aria-label={c} aria-pressed={editingLayer.color.toUpperCase() === c}
              onClick={() => edit(editingLayer.id, { color: c })}><span style={{ backgroundColor: c }} /></button>)}
          </span>
        </div>
        {tags.length > 0 && <TagPicker tags={tags} selected={editingLayer.tagIds} disabled={busy} onChange={tagIds => edit(editingLayer.id, { tagIds })} />}
        <div className="map-tools-actions"><Button type="submit" size="sm">{t.done}</Button></div>
      </form>}
      {deleting && <Dialog open title={t.deleteTitle} cancelLabel={zh.authoring.cancel} onCancel={() => setConfirmDelete(null)}
        primary={{ label: t.delete, danger: true, onClick: () => {
          const gone = new Set(subtree(deleting).map(l => l.id));
          tools.editLayers(list => removeLayer(list, deleting.id));
          if (active && gone.has(active)) view.setActive(null);
          if (editing && gone.has(editing)) setEditing(null);
          setConfirmDelete(null);
        } }}>
        <p>{layerName(deleting)}</p>
        {deleting.children.length > 0 && <p>{t.deleteChildren(subtree(deleting).length - 1)}</p>}
        <p>{t.deleteNote}</p>
      </Dialog>}
      {pickGroup && <Dialog open title={t.fromGroupTitle} cancelLabel={zh.authoring.cancel} onCancel={() => setPickGroup(false)}>
        <ul className="map-layer-groups">
          {placeable.map(({ group, count }) => <li key={group.id}><button type="button" onClick={() => fromGroup(group)}>{group.name}<small>{t.lineupCount(count)}</small></button></li>)}
        </ul>
      </Dialog>}
    </div>
  );
}
