import type { TagDimension } from '../../../src-tauri/bindings/TagDimension';
import type { TagVM } from '../../model/types';

/** Separator users may type on the first body line to write `加粗 > 正文` in one go. */
const LEAD_SEPARATOR = /^(.+?)\s+>\s+(.*)$/s;

/**
 * Splits `加粗 > 正文` typed on the first body line into the bold lead and the body.
 * Only applies when no lead was entered, so a `>` inside ordinary text is left alone
 * once a lead exists.
 */
export function splitLead(title: string, text: string): { title: string; text: string } {
  const lead = title.trim();
  if (lead) return { title: lead, text };
  const [first = '', ...rest] = text.split('\n');
  const match = LEAD_SEPARATOR.exec(first.trim());
  if (!match) return { title: '', text };
  return { title: match[1]!.trim(), text: [match[2]!.trim(), ...rest].join('\n').trim() };
}

/** Body text on one line, for list rows. */
export const oneLine = (text: string) => text.replace(/\s+/g, ' ').trim();

/** Accessible name of a record whose lead may be empty. */
export function recordName(record: { title: string; text: string }) {
  const body = oneLine(record.text);
  if (!record.title) return body;
  return body ? `${record.title} > ${body}` : record.title;
}

/** Same order as the lineup card: technique, area, nature, then custom tags. */
export const TAG_DIMENSIONS: readonly TagDimension[] = ['technique', 'area', 'nature', 'custom'];

export function tagsByDimension(tags: readonly TagVM[]) {
  return TAG_DIMENSIONS.map(dimension => ({
    dimension,
    tags: tags.filter(tag => tag.dimension === dimension),
  })).filter(group => group.tags.length > 0);
}

/** Selected tags in lineup-card order. */
export function orderedTags(tags: readonly TagVM[], ids: readonly string[]) {
  const chosen = new Set(ids);
  return TAG_DIMENSIONS.flatMap(dimension => tags.filter(tag => tag.dimension === dimension && chosen.has(tag.id)));
}

/** Every selected tag must be on the record (AND, same rule as the lineup filter). */
export const matchesTags = (tagIds: readonly string[], selected: readonly string[]) =>
  selected.every(id => tagIds.includes(id));
