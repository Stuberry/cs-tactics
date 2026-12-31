import { useCallback, useEffect, useMemo, useState } from 'react';
import type { MapLayer } from '../../kernel/mapTools';
import { BASE_LAYER, type DevicePrefs, type LayerView } from '../../query/prefs';
import { ancestorsOf, findLayer, isShown, subtree } from './layers';

const EMPTY: LayerView = { hidden: [], active: null, collapsed: [] };

/** Per-machine layer visibility, active layer and folded rows for one library and map. */
export function useLayerView(prefs: DevicePrefs, libKey: string, mapId: string | null, layers: readonly MapLayer[]) {
  const read = useCallback(() => (libKey && mapId ? prefs.layerView(libKey, mapId) : null) ?? EMPTY, [prefs, libKey, mapId]);
  const [view, setView] = useState<LayerView>(read);
  useEffect(() => setView(read()), [read]);
  const update = useCallback((change: (v: LayerView) => LayerView) => setView(v => {
    const next = change(v);
    if (libKey && mapId) prefs.setLayerView(libKey, mapId, next.hidden.length || next.active || next.collapsed.length ? next : null);
    return next;
  }), [prefs, libKey, mapId]);

  const hidden = useMemo(() => new Set(view.hidden), [view.hidden]);
  const active = view.active && findLayer(layers, view.active) ? view.active : null;
  const allIds = useMemo(() => [BASE_LAYER, ...layers.flatMap(subtree).map(l => l.id)], [layers]);
  const shown = (id: string) => (id === BASE_LAYER ? !hidden.has(BASE_LAYER) : isShown(layers, id, hidden));
  const anyShown = allIds.some(shown);

  return {
    active, hidden, collapsed: useMemo(() => new Set(view.collapsed), [view.collapsed]), shown, anyShown,
    setActive: (id: string | null) => update(v => ({ ...v, active: id })),
    toggle: (id: string) => update(v => ({ ...v, hidden: v.hidden.includes(id) ? v.hidden.filter(x => x !== id) : [...v.hidden, id] })),
    /** Shows only `id` (with its ancestors and sub-canvases); calling it again on the same layer shows everything. */
    solo: (id: string) => update(v => {
      const keep = new Set(id === BASE_LAYER ? [BASE_LAYER] : [id, ...(ancestorsOf(layers, id) ?? []).map(l => l.id), ...subtree(findLayer(layers, id)!).map(l => l.id)]);
      const others = allIds.filter(x => !keep.has(x));
      const already = others.every(x => v.hidden.includes(x)) && [...keep].every(x => !v.hidden.includes(x));
      return { ...v, hidden: already ? [] : others };
    }),
    /** One-click hide: hides every layer and the base canvas, or shows them all again. */
    toggleAll: () => update(v => ({ ...v, hidden: allIds.some(id => id === BASE_LAYER ? !v.hidden.includes(BASE_LAYER) : isShown(layers, id, new Set(v.hidden))) ? allIds : [] })),
    toggleCollapsed: (id: string) => update(v => ({ ...v, collapsed: v.collapsed.includes(id) ? v.collapsed.filter(x => x !== id) : [...v.collapsed, id] })),
  };
}

export type LayerViewState = ReturnType<typeof useLayerView>;
