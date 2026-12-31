import type { MapAnnotation, MapLayer } from '../../kernel/mapTools';

/** Mirrors the backend limits in `map_tools.rs`. */
export const MAX_LAYER_DEPTH = 4;
export const MAX_LAYERS = 256;
export const LAYER_COLORS = ['#FFCD70', '#69D9FF', '#FF83A7', '#9BE37B', '#C59BFF', '#FFFFFF'] as const;

export function newLayer(existing: readonly MapLayer[]): MapLayer {
  return {
    id: crypto.randomUUID(), title: '', text: '', tagIds: [], side: 'both',
    color: LAYER_COLORS[countLayers(existing) % LAYER_COLORS.length]!, locked: false, annotations: [], children: [],
  };
}

export function findLayer(layers: readonly MapLayer[], id: string): MapLayer | null {
  for (const layer of layers) {
    if (layer.id === id) return layer;
    const found = findLayer(layer.children, id);
    if (found) return found;
  }
  return null;
}

/** The chain of ancestors of `id`, outermost first, not including the layer itself; null when absent. */
export function ancestorsOf(layers: readonly MapLayer[], id: string, trail: MapLayer[] = []): MapLayer[] | null {
  for (const layer of layers) {
    if (layer.id === id) return trail;
    const found = ancestorsOf(layer.children, id, [...trail, layer]);
    if (found) return found;
  }
  return null;
}

export function mapLayer(layers: readonly MapLayer[], id: string, change: (layer: MapLayer) => MapLayer): MapLayer[] {
  return layers.map(layer => layer.id === id ? change(layer) : { ...layer, children: mapLayer(layer.children, id, change) });
}

export const countLayers = (layers: readonly MapLayer[]): number => layers.reduce((n, l) => n + 1 + countLayers(l.children), 0);
/** Levels of the subtree rooted at `layer`, counting itself. */
export const heightOf = (layer: MapLayer): number => 1 + Math.max(0, ...layer.children.map(heightOf));
/** The layer and its descendants, parents first. */
export const subtree = (layer: MapLayer): MapLayer[] => [layer, ...layer.children.flatMap(subtree)];

export function removeLayer(layers: readonly MapLayer[], id: string): MapLayer[] {
  return layers.filter(l => l.id !== id).map(l => ({ ...l, children: removeLayer(l.children, id) }));
}

/** Inserts `layer` into `parentId` (null: top level) at `index` (default: the end). */
export function insertLayer(layers: readonly MapLayer[], parentId: string | null, layer: MapLayer, index?: number): MapLayer[] {
  const put = (list: readonly MapLayer[]) => {
    const at = index === undefined ? list.length : Math.max(0, Math.min(index, list.length));
    return [...list.slice(0, at), layer, ...list.slice(at)];
  };
  return parentId === null ? put(layers) : mapLayer(layers, parentId, p => ({ ...p, children: put(p.children) }));
}

/** Whether `id` may move into `parentId` without a cycle or going past the depth limit. */
export function canMoveInto(layers: readonly MapLayer[], id: string, parentId: string | null): boolean {
  const layer = findLayer(layers, id);
  if (!layer) return false;
  if (parentId === null) return true;
  if (parentId === id || subtree(layer).some(l => l.id === parentId)) return false;
  const chain = ancestorsOf(layers, parentId);
  return chain !== null && chain.length + 1 + heightOf(layer) <= MAX_LAYER_DEPTH;
}

/** Moves `id` into `parentId` at `index`, or returns the tree unchanged when not allowed. */
export function moveLayer(layers: readonly MapLayer[], id: string, parentId: string | null, index?: number): MapLayer[] {
  const layer = findLayer(layers, id);
  if (!layer || !canMoveInto(layers, id, parentId)) return [...layers];
  const siblings = parentId === null ? layers : findLayer(layers, parentId)!.children;
  const from = siblings.findIndex(l => l.id === id);
  const at = index !== undefined && from >= 0 && from < index ? index - 1 : index;
  return insertLayer(removeLayer(layers, id), parentId, layer, at);
}

/** The parent of `id` (null: top level) and its index there. */
export function placeOf(layers: readonly MapLayer[], id: string): { parentId: string | null; index: number } | null {
  const chain = ancestorsOf(layers, id);
  if (!chain) return null;
  const parent = chain[chain.length - 1] ?? null;
  return { parentId: parent?.id ?? null, index: (parent?.children ?? layers).findIndex(l => l.id === id) };
}

/** A copy with fresh ids for the layer, its descendants and every annotation. */
export function duplicateLayer(layer: MapLayer): MapLayer {
  const copy = (l: MapLayer): MapLayer => ({
    ...l, id: crypto.randomUUID(),
    annotations: l.annotations.map((a: MapAnnotation) => ({ ...a, id: crypto.randomUUID() })),
    children: l.children.map(copy),
  });
  return copy(layer);
}

/** Lineups referenced on a layer and its sub-canvases, in drawing order, each once. */
export const lineupIdsOf = (layer: MapLayer) => [...new Set(subtree(layer).flatMap(l => l.annotations.flatMap(a => a.kind === 'lineup' && a.recipeId ? [a.recipeId] : [])))];

/** A layer is shown when it and every ancestor are visible. */
export function isShown(layers: readonly MapLayer[], id: string, hidden: ReadonlySet<string>): boolean {
  const chain = ancestorsOf(layers, id);
  return chain !== null && !hidden.has(id) && chain.every(l => !hidden.has(l.id));
}
