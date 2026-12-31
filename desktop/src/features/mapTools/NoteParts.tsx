import type { TagVM } from '../../model/types';
import { zh } from '../../text/zh';
import { ComboboxList, Tag } from '../../ui';
import { TagChoices } from '../../ui/TagChoices';
import { oneLine, orderedTags, tagsByDimension } from './noteText';

const t = zh.mapTools;

/** List row and detail heading: `**加粗** > 正文`, either part may be missing. */
export function LeadLine({ title, text }: { title: string; text: string }) {
  const body = oneLine(text);
  return <span className="map-tools-lead">
    {title && <strong>{title}</strong>}
    {title && body && <span className="map-tools-lead-sep" aria-hidden="true"> &gt; </span>}
    {body && <span className="map-tools-lead-body">{body}</span>}
  </span>;
}

export const TagList = ({ tags, ids }: { tags: readonly TagVM[]; ids: readonly string[] }) => {
  const shown = orderedTags(tags, ids);
  return shown.length > 0 ? <span className="map-tools-tags">{shown.map(tag => <Tag key={tag.id}>{tag.name}</Tag>)}</span> : null;
};

/** Same grouping as the lineup editor: technique as a strict combobox, other dimensions as chips. */
export function TagPicker({ tags, selected, disabled, onChange }: { tags: readonly TagVM[]; selected: readonly string[]; disabled: boolean; onChange(ids: string[]): void }) {
  return tagsByDimension(tags).map(({ dimension, tags: options }) => {
    const label = t.tagGroups[dimension] ?? dimension;
    if (dimension === 'technique') {
      const names = options.filter(tag => selected.includes(tag.id)).map(tag => tag.name);
      const others = selected.filter(id => !options.some(tag => tag.id === id));
      return <div key={dimension} className="map-tools-field">{label}
        {disabled ? <span className="map-tools-tags">{names.map(name => <Tag key={name}>{name}</Tag>)}</span>
          : <ComboboxList strict options={options.map(tag => tag.name)} values={names} placeholder={t.techniquePlaceholder} ariaLabel={label}
            onChange={values => onChange([...others, ...values.map(name => options.find(tag => tag.name === name)?.id).filter((id): id is string => !!id)])} />}
      </div>;
    }
    return <fieldset key={dimension} className="map-tools-tag-field" disabled={disabled}>
      <legend>{label}</legend>
      <div className="map-tools-tags">
        <TagChoices options={options} selected={selected.filter(id => options.some(tag => tag.id === id))} disabled={disabled}
          onChange={ids => onChange([...selected.filter(id => !options.some(tag => tag.id === id)), ...ids])} />
      </div>
    </fieldset>;
  });
}

