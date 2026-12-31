// 03 P3-T10 video: link / local file / none, start & end times, composed link with copy.
import { useEffect, useState } from 'react';
import type { VideoDraft } from './draft';
import { extractStart, fileName, formatClock, isHttpUrl, parseClock, videoPlatform, withStart } from '../lineup/video';
import { Button, RecentMenu, Segmented, TextInput } from '../../ui';
import { recentFor } from '../recent/recent';
import { zh } from '../../text/zh';
import './VideoField.css';

const t = zh.editor;

export interface VideoFieldProps {
  value: VideoDraft | null;
  disabled: boolean;
  onChange(v: VideoDraft | null): void;
  onChooseFile(): Promise<string | null>;
  onCopied(): void;
  /** Fallback urls for the recent-input menu (lazy). */
  recent?: (() => string[]) | undefined;
}

function ClockInput({ value, label, error, disabled, onChange }: { value: number | null; label: string; error: boolean; disabled: boolean; onChange(v: number | null): void }) {
  const [text, setText] = useState(formatClock(value));
  const [bad, setBad] = useState(false);
  useEffect(() => { setText(formatClock(value)); }, [value]);
  return (
    <label className="ed-clock">
      <span>{label}</span>
      <TextInput value={text} placeholder={t.clockPh} aria-label={label} disabled={disabled} error={bad ? t.badTime : error ? t.endBeforeStart : undefined}
        onChange={setText}
        onBlur={() => {
          if (!text.trim()) { setBad(false); onChange(null); return; }
          const v = parseClock(text);
          setBad(v === null);
          if (v !== null) { onChange(v); setText(formatClock(v)); }
        }} />
    </label>
  );
}

export function VideoField({ value, disabled, onChange, onChooseFile, onCopied, recent }: VideoFieldProps) {
  const kind = value?.kind ?? 'none';
  const [urlText, setUrlText] = useState(value?.kind === 'url' ? value.url : '');
  useEffect(() => { if (value?.kind === 'url') setUrlText(value.url); }, [value?.kind === 'url' ? value.url : null]); // eslint-disable-line react-hooks/exhaustive-deps
  const start = value?.start ?? null, end = value?.end ?? null;
  const endBad = start !== null && end !== null && end <= start;
  const commitUrl = (raw: string, replacing = false) => {
    if (!value || value.kind !== 'url') return;
    const u = raw.trim();
    if (u && isHttpUrl(u) && (replacing || value.start === null)) {
      const x = extractStart(u);
      if (x.start !== null) { setUrlText(x.url); onChange({ ...value, url: x.url, start: x.start }); return; }
    }
    onChange({ ...value, url: u });
  };
  const urlBad = kind === 'url' && !!urlText.trim() && !isHttpUrl(urlText.trim());
  const composed = value?.kind === 'url' && value.url && isHttpUrl(value.url) ? withStart(value.url, value.start) : null;
  return (
    <div className="ed-video">
      <Segmented label={t.video} size="sm" value={kind} disabled={disabled}
        options={(['url', 'local', 'none'] as const).map(k => ({ value: k, label: t.videoSource[k] }))}
        onChange={k => onChange(k === 'none' ? null : k === 'url' ? { kind: 'url', url: urlText, start, end } : { kind: 'local', file: value?.kind === 'local' ? value.file : '', start, end })} />
      {kind === 'url' && (
        <RecentMenu disabled={disabled} items={() => recentFor('videoUrl', { exclude: urlText, fallback: recent })} onPick={v => { setUrlText(v); commitUrl(v, true); }}>
          <TextInput value={urlText} placeholder={t.videoUrlPh} aria-label={t.videoSource.url} disabled={disabled} error={urlBad ? t.badUrl : undefined}
            onChange={setUrlText} onBlur={() => commitUrl(urlText)} onPaste={e => { const v = e.clipboardData.getData('text'); if (v) { e.preventDefault(); setUrlText(v); commitUrl(v, true); } }} />
        </RecentMenu>
      )}
      {kind === 'local' && value?.kind === 'local' && (
        <div className="ed-video-local">
          <Button size="sm" disabled={disabled} onClick={() => void onChooseFile().then(f => { if (f) onChange({ ...value, file: f }); })}>{t.chooseFile}</Button>
          {value.file && <span className="ed-video-file" title={value.file}>{fileName(value.file)}</span>}
          <p className="ed-hint">{t.localHint}</p>
        </div>
      )}
      {value && (
        <div className="ed-video-times">
          <ClockInput label={t.start} value={start} error={false} disabled={disabled} onChange={v => onChange({ ...value, start: v })} />
          <ClockInput label={t.end} value={end} error={endBad} disabled={disabled} onChange={v => onChange({ ...value, end: v })} />
        </div>
      )}
      {composed && (
        <div className="ed-video-composed">
          <span className="ed-video-platform">{zh.lineup.platform[videoPlatform(composed)]}</span>
          <code title={composed}>{composed}</code>
          <button type="button" className="ed-link" onClick={() => { void navigator.clipboard?.writeText(composed).then(onCopied, () => undefined); }}>{t.copy}</button>
        </div>
      )}
    </div>
  );
}
