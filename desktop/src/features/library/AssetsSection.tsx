// P6-T2 素材: preview → list count/size → tick → confirm → execute → report success / failure counts.
import { useState } from 'react';
import type { CleanupPreview } from '../../../src-tauri/bindings/CleanupPreview';
import type { CleanupResult } from '../../../src-tauri/bindings/CleanupResult';
import { Button, Dialog, toast } from '../../ui';
import { zh } from '../../text/zh';
import { toKernelError } from '../../kernel/errors';
import { runWrite } from '../../kernel/writeLock';
import { cleanupGate, formatBytes, totalBytes } from './maintenanceLogic';
import { errorText, type LibraryData } from './useLibraryData';
import './Library.css';

const t = zh.library.assets;

export function AssetsSection({ data }: { data: LibraryData }) {
  const gate = cleanupGate(data.info);
  const [preview, setPreview] = useState<CleanupPreview | null>(null);
  const [checked, setChecked] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [ask, setAsk] = useState(false);
  const [result, setResult] = useState<CleanupResult | null>(null);
  const fail = (e: unknown) => toast(toKernelError(e).kind === 'conflict' ? t.stale : `${zh.library.failed(t.title)}：${errorText(e)}`, 'error');
  const load = async () => {
    setBusy(true); setResult(null); setPreview(null); setChecked([]);
    try { const p = await data.kernel.previewCleanup(); setPreview(p); setChecked(p.candidates.map(c => c.hash)); }
    catch (e) { fail(e); } finally { setBusy(false); }
  };
  const run = async () => {
    if (!preview) return;
    setAsk(false); setBusy(true);
    // The preview token is single-use: drop it before the write whatever happens.
    const input = { token: preview.token, hashes: checked };
    setPreview(null); setChecked([]);
    try { setResult(await runWrite(() => data.kernel.confirmCleanup(input))); }
    catch (e) { fail(e); } finally { setBusy(false); }
  };
  const chosen = preview?.candidates.filter(c => checked.includes(c.hash)) ?? [];
  return (
    <div className="lib-section">
      <h1 className="lib-h1">{zh.library.section.assets}</h1>
      <div className="lib-panel" data-disabled={!gate.ok || undefined} aria-disabled={!gate.ok || undefined}>
        <h2 className="lib-h2">{t.title}</h2>
        <p className="lib-hint">{t.intro}</p>
        {!gate.ok && <p className="lib-error" role="note">{t.unavailable}{gate.reason === 'oldFormat' ? t.oldFormat : t.genericReason}</p>}
        <div className="lib-row"><Button icon="search" disabled={!gate.ok || busy} loading={busy && !preview} onClick={() => void load()}>{busy && !preview ? t.previewing : t.preview}</Button></div>
        {preview && (preview.candidates.length === 0 ? <p className="lib-hint" role="status">{t.none}</p> : (
          <>
            <p className="lib-value" role="status">{t.found(preview.candidates.length, formatBytes(totalBytes(preview.candidates)))}</p>
            <ul className="lib-list">
              <li className="lib-item"><label className="lib-check"><input type="checkbox" checked={checked.length === preview.candidates.length}
                onChange={e => setChecked(e.target.checked ? preview.candidates.map(c => c.hash) : [])} />{t.selectAll}</label></li>
              {preview.candidates.map(c => (
                <li key={c.hash} className="lib-item">
                  <label className="lib-check lib-row-grow"><input type="checkbox" checked={checked.includes(c.hash)}
                    onChange={e => setChecked(x => (e.target.checked ? [...x, c.hash] : x.filter(h => h !== c.hash)))} />
                    <span className="lib-value">{`${c.hash.slice(0, 12)}….${c.ext}`}</span></label>
                  <span className="lib-muted">{`${c.w} × ${c.h}`}</span><span className="lib-count">{formatBytes(c.bytes)}</span>
                </li>
              ))}
            </ul>
            <div className="lib-row"><Button variant="danger" icon="trash" disabled={busy || !checked.length} onClick={() => setAsk(true)}>{t.confirm}</Button></div>
          </>
        ))}
        {result && (
          <div role="status">
            <p className="lib-value">{t.result(result.deleted.length, result.failed.length)}</p>
            {result.failed.map(f => <p key={f.hash} className="lib-error">{`${f.hash.slice(0, 12)}… ${t.failedItem}：${errorText(f.error)}`}</p>)}
          </div>
        )}
      </div>
      <Dialog open={ask} title={t.confirmTitle(chosen.length)} onCancel={() => setAsk(false)} cancelLabel={zh.library.cancel}
        primary={{ label: t.confirm, danger: true, onClick: () => void run() }}>
        <p className="lib-hint">{`${t.confirmBody}（${formatBytes(totalBytes(chosen))}）`}</p>
      </Dialog>
    </div>
  );
}
