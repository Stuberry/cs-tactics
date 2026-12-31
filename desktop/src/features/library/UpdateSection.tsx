// 版本更新: check GitHub releases, show notes, download + install with progress.
import { useEffect, useRef, useState } from 'react';
import { Button } from '../../ui';
import { zh } from '../../text/zh';
import { zhUpdate as t } from '../../text/zhUpdate';
import type { UpdateCheck } from '../../../src-tauri/bindings/UpdateCheck';
import type { UpdateProgress } from '../../../src-tauri/bindings/UpdateProgress';
import { RELEASES_URL } from './logic';
import type { LibraryData } from './useLibraryData';
import './Library.css';

type State =
  | { s: 'idle' }
  | { s: 'checking' }
  | { s: 'checked'; check: UpdateCheck }
  | { s: 'error'; message: string; check: UpdateCheck | null; install: boolean };

const errText = (e: unknown, fallback: string) => {
  const code = (e as { code?: unknown } | null)?.code;
  return (typeof code === 'string' && t.errors[code]) || fallback;
};
const mb = (bytes: number) => (bytes / (1024 * 1024)).toFixed(1);
const date = (iso: string | null) => (iso ? iso.slice(0, 10) : '');
// Release notes are Markdown; shown as plain text, so drop heading, bold and code marks.
const plain = (md: string) => md.split('\n').map(l => l.replace(/^#{1,6}\s+/, '').replace(/\*\*(.+?)\*\*/g, '$1').replace(/`([^`]+)`/g, '$1')).join('\n').trim();

export function UpdateSection({ data }: { data: LibraryData }) {
  const kernel = data.kernel;
  const version = data.appVersion;
  const access = useRef<HTMLInputElement>(null);
  const [state, setState] = useState<State>({ s: 'idle' });
  const [progress, setProgress] = useState<UpdateProgress | null>(null);
  const [phase, setPhase] = useState<'none' | 'installing' | 'launched'>('none');
  const live = useRef(true);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);

  const check = async () => {
    setState({ s: 'checking' });
    try {
      const result = await kernel.checkUpdate(access.current?.value.trim());
      if (live.current) setState({ s: 'checked', check: result });
    } catch (e) {
      if (live.current) setState({ s: 'error', message: errText(e, t.failed), check: null, install: false });
    }
  };
  const install = async (target: UpdateCheck) => {
    if (!target.latest) return;
    setPhase('installing'); setProgress(null);
    const off = kernel.onUpdateProgress(p => { if (live.current) setProgress(p); });
    try {
      await kernel.installUpdate(target.latest.version, access.current?.value.trim());
      if (live.current) setPhase('launched');
    } catch (e) {
      if (live.current) { setPhase('none'); setState({ s: 'error', message: errText(e, t.installFailed), check: target, install: true }); }
    } finally { off(); }
  };
  const openReleases = (url?: string) => { void kernel.openExternalUrl(url ?? RELEASES_URL).catch(() => {}); };

  const checked = state.s === 'checked' ? state.check : null;
  const latest = checked?.available ? checked.latest : null;
  const busy = state.s === 'checking' || phase !== 'none';
  const pct = progress?.total ? Math.min(100, Math.round(progress.downloaded / progress.total * 100)) : null;

  return (
    <div className="lib-section">
      <h1 className="lib-h1">{zh.library.section.update}</h1>
      <div className="lib-panel">
        <div className="lib-row"><span className="lib-label">{t.current}</span><span className="lib-value">{checked?.current ?? version}</span></div>
        <details className="update-access">
          <summary>私有仓库访问设置</summary>
          <label>GitHub 只读令牌
            <input ref={access} type="password" autoComplete="off" spellCheck={false} maxLength={512} disabled={busy}
              onChange={() => setState({ s: 'idle' })} placeholder="仅本页有效" />
          </label>
          <p>仅需此仓库的 Contents 读取权限。令牌只发给 GitHub，离开本页后清除。</p>
        </details>
        <div className="lib-row">
          <Button disabled={busy} loading={state.s === 'checking'} onClick={() => void check()}>
            {state.s === 'checking' ? t.checking : state.s === 'idle' ? t.check : t.recheck}
          </Button>
          {checked && !checked.available && <span className="lib-value" role="status">{t.upToDate}</span>}
        </div>
        {state.s === 'error' && (
          <div className="lib-question" role="alert">
            <p className="lib-error">{state.message}</p>
            <div className="lib-row">
              <Button size="sm" disabled={busy} onClick={() => void (state.install && state.check ? install(state.check) : check())}>{t.retry}</Button>
              <button type="button" className="lib-link" onClick={() => openReleases(state.check?.latest?.htmlUrl)}>{t.releasePage}</button>
            </div>
          </div>
        )}
        <p className="lib-hint">{t.safety(t.snapshotWhere)}</p>
      </div>
      {latest && checked && (
        <div className="lib-panel">
          <h2 className="lib-h2">{t.available(latest.version)}</h2>
          {latest.publishedAt && <div className="lib-row"><span className="lib-label">{t.publishedAt}</span><span className="lib-value">{date(latest.publishedAt)}</span></div>}
          <div className="lib-field">{t.notes}
            <div className="lib-update-notes">{plain(latest.notes) || t.noNotes}</div>
          </div>
          <div className="lib-row">
            <Button variant="primary" disabled={busy} loading={phase === 'installing'} onClick={() => void install(checked)}>
              {phase === 'installing' ? t.installing : t.install}
            </Button>
            <button type="button" className="lib-link" onClick={() => openReleases(latest.htmlUrl)}>{t.releasePage}</button>
          </div>
          {phase === 'installing' && (
            <div className="lib-update-progress" role="status">
              <div className="lib-update-bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct ?? undefined}>
                <span style={{ width: `${pct ?? 0}%` }} />
              </div>
              <span className="lib-muted">{t.progress(mb(progress?.downloaded ?? 0), progress?.total ? mb(progress.total) : null)}</span>
            </div>
          )}
          {phase === 'launched' && <p className="lib-value" role="status">{t.launched}</p>}
          <p className="lib-hint">{t.restartNote}</p>
        </div>
      )}
    </div>
  );
}
