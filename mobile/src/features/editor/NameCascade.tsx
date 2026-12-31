// 03 P3-T5: level-by-level point naming. A row of Comboboxes; the saved name is the plain concatenation.
import { useEffect, useMemo, useRef, useState } from 'react';
import { Combobox } from '../../ui';
import { rootOptions, nextOptions, openLevels, joinLevels } from './naming';
import { zh } from '../../text/zh';

const t = zh.editor;

export interface NameCascadeProps {
  value: string;
  names: readonly string[];
  onChange(name: string): void;
  disabled?: boolean | undefined;
  label: string;
}

export function NameCascade({ value, names, onChange, disabled, label }: NameCascadeProps) {
  const [levels, setLevels] = useState<string[]>(() => openLevels(value));
  const [nonce, setNonce] = useState(0);
  const focusNext = useRef<number | null>(null);
  const refs = useRef<(HTMLInputElement | null)[]>([]);
  // External changes (reuse, repick) show the new name as one level (P3-T5); our own commits already match.
  useEffect(() => {
    if (joinLevels(levels) !== value) { setLevels(openLevels(value)); setNonce(n => n + 1); }
  }, [value]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const i = focusNext.current;
    if (i === null) return;
    focusNext.current = null;
    const el = refs.current[i];
    if (el) { el.focus(); el.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })); }
  }, [levels]);
  const options = useMemo(() => levels.map((_, i) => (i === 0 ? rootOptions(names) : nextOptions(names, joinLevels(levels.slice(0, i))))), [levels, names]);
  const commit = (i: number, v: string, advance: boolean) => {
    let next = [...levels.slice(0, i), v];
    // Cleared level: drop every later level.
    if (!v) next = levels.slice(0, i).length ? levels.slice(0, i) : [''];
    else if (advance && nextOptions(names, joinLevels(next)).length) { next.push(''); focusNext.current = next.length - 1; }
    setLevels(next);
    const name = joinLevels(next);
    if (name !== value) onChange(name);
  };
  return (
    <div className="ed-cascade" role="group" aria-label={label}>
      {levels.map((lv, i) => (
        <span key={`${nonce}:${i}:${levels.slice(0, i).join('|')}`} className="ed-cascade-level">
          {i > 0 && <span className="ed-cascade-sep" aria-hidden="true">›</span>}
          <Combobox options={options[i] ?? []} value={lv} disabled={disabled} clearable placeholder={i === 0 ? t.pointNamePh : t.nextLevel}
            ariaLabel={`${label} ${i + 1}`} inputRef={el => { refs.current[i] = el; }} onCommit={(v, info) => commit(i, v, info.advance)} />
        </span>
      ))}
    </div>
  );
}
