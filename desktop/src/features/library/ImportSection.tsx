// P6-T2 导入旧数据: fixed header, first-version import (ImportV5) and the old-format library copy.
import { useState } from 'react';
import type { PreviewCopyV1Result } from '../../../src-tauri/bindings/PreviewCopyV1Result';
import type { CopyV1LibraryResult } from '../../../src-tauri/bindings/CopyV1LibraryResult';
import { Button, Icon, TextInput, toast } from '../../ui';
import { zh } from '../../text/zh';
import { runWrite } from '../../kernel/writeLock';
import { formatBytes, joinPath, validFolderName } from './maintenanceLogic';
import { ImportV5 } from './ImportV5';
import { errorText, type LibraryData } from './useLibraryData';
import './Library.css';

const t = zh.library.imp;

export function ImportSection({ data }: { data: LibraryData }) {
  return (
    <div className="lib-section">
      <h1 className="lib-h1">{zh.library.section.import}</h1>
      <p className="imp-header" role="note"><Icon name="info" />{t.header}</p>
      <ImportV5 kernel={data.kernel} />
      <CopyV1 data={data} />
    </div>
  );
}

function CopyV1({ data }: { data: LibraryData }) {
  const k = data.kernel;
  const [src, setSrc] = useState<string | null>(null);
  const [preview, setPreview] = useState<PreviewCopyV1Result | null>(null);
  const [parent, setParent] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [closed, setClosed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<CopyV1LibraryResult | null>(null);
  const folder = async () => { const p = await k.chooseFolder().catch(() => null); if (p === null) toast(zh.library.lib.noPicker, 'info'); return p || null; };
  const doPreview = async () => {
    if (!src) return;
    setBusy(true); setPreview(null); setDone(null);
    try { setPreview(await k.previewCopyV1({ sourcePath: src, sourceWritersStopped: true })); }
    catch (e) { toast(`${zh.library.failed(t.v1Preview)}：${errorText(e)}`, 'error'); }
    finally { setBusy(false); }
  };
  const copy = async () => {
    if (!src || !preview || !parent || !validFolderName(name.trim()) || !closed) return;
    const token = preview.token;
    setPreview(null); setBusy(true);
    try { setDone(await runWrite(() => k.copyV1({ sourcePath: src, targetPath: joinPath(parent, name), sourceWritersStopped: true, previewToken: token }))); }
    catch (e) { toast(`${zh.library.failed(t.v1Copy)}：${errorText(e)}`, 'error'); }
    finally { setBusy(false); }
  };
  return (
    <div className="lib-panel">
      <h2 className="lib-h2">{t.v1Title}</h2>
      <p className="lib-hint">{t.v1Intro}</p>
      <div className="lib-row"><Button size="sm" icon="folder" disabled={busy} onClick={() => void folder().then(p => { if (p) { setSrc(p); setPreview(null); setDone(null); } })}>{t.v1Choose}</Button><span className="lib-muted lib-row-grow">{src ?? t.noSource}</span></div>
      <div className="lib-row"><Button disabled={!src || busy} loading={busy && !preview} onClick={() => void doPreview()}>{t.v1Preview}</Button></div>
      {preview && (
        <>
          <p className="lib-value" role="status">{t.v1Summary(preview.fileCount, formatBytes(preview.totalBytes))}</p>
          {preview.excludedPaths.length > 0 && <p className="lib-hint">{t.v1Excluded}{preview.excludedPaths.join('、')}</p>}
          <div className="lib-row"><Button size="sm" icon="folder" onClick={() => void folder().then(p => { if (p) setParent(p); })}>{t.chooseParent}</Button><span className="lib-muted lib-row-grow">{parent ?? t.noSource}</span></div>
          <label className="lib-field">{t.folderName}<TextInput value={name} maxLength={80} aria-label={`${t.v1Title} ${t.folderName}`} onChange={setName} /></label>
          <label className="lib-check"><input type="checkbox" checked={closed} onChange={e => setClosed(e.target.checked)} />{t.closedOld}</label>
          <div className="lib-row"><Button variant="primary" disabled={busy || !parent || !validFolderName(name.trim()) || !closed} onClick={() => void copy()}>{t.v1Copy}</Button></div>
        </>
      )}
      {done && <p className="lib-value" role="status">{t.v1Done(done.targetPath)}</p>}
    </div>
  );
}
