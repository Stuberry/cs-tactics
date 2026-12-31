import { Chip } from './Chip';

export function TagChoices({ options, selected, onChange, disabled }: {
  options: readonly { id: string; name: string }[];
  selected: readonly string[];
  onChange(ids: string[]): void;
  disabled?: boolean;
}) {
  return options.map(({ id, name }) => {
    const checked = selected.includes(id);
    return <Chip key={id} variant={checked ? 'on' : 'outline'} pressed={checked} disabled={disabled}
      onClick={() => onChange(checked ? selected.filter(value => value !== id) : [...selected, id])}>{name}</Chip>;
  });
}
