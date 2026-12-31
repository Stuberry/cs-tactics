// P6-T2 备份与恢复.
// Restore: backup → location + new folder → execute → "已恢复到 xx，要现在打开它吗？". The current library is never overwritten.
import { useState } from 'react';
import { create } from 'zustand';
import type { RestoreLibraryResult } from '../../../src-tauri/bindings/RestoreLibraryResult';
import { Button, TextInput, toast } from '../../ui';
import { zh } from '../../text/zh';
import { runWrite } from '../../kernel/writeLock';
import { toKernelError } from '../../kernel/errors';
import { backupFileName, backupFolderName, validFolderName } from './maintenanceLogic';
import { errorText, type LibraryData } from './useLibraryData';
import './Library.css';

const t = zh.library.backup;
type ExportState = {
  phase: 'idle' | 'choosing' | 'exporting' | 'cancelling';
  path: string | null;
  failure: string | null;
};
const useBackupExport = create<ExportState>()(() => ({ phase: 'idle', path: null, failure: null }));

export function BackupSection({ data }: { data: LibraryData }) {
  const k = data.kernel;
  const [restoring, setRestoring] = useState(false);
  const { phase, path: exported, failure } = useBackupExport();
  const exporting = phase === 'exporting' || phase === 'cancelling';
  const busy = phase !== 'idle' || restoring;
  const [backup, setBackup] = useState<string | null>(null);
  const [parent, setParent] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [tried, setTried] = useState(false);
  const [restored, setRestored] = useState<RestoreLibraryResult | null>(null);
  const exportable = data.info?.completeBackup.available !== false;
  const noPicker = () => toast(zh.library.lib.noPicker, 'info');

  const doExport = async () => {
    if (useBackupExport.getState().phase !== 'idle') return;
    useBackupExport.setState({ phase: 'choosing' });
    const path = await k.chooseSaveFile(backupFileName(new Date())).catch(() => null);
    if (!path) useBackupExport.setState({ phase: 'idle' });
    if (path === null) { noPicker(); return; }
    if (!path) return;
    useBackupExport.setState({ phase: 'exporting', path: null, failure: null });
    try { await runWrite(() => k.exportBackup(path)); useBackupExport.setState({ path }); }
    catch (e) {
      const error = toKernelError(e);
      if (error.code === 'BACKUP_CANCELLED') toast(t.exportCancelled, 'info');
      else {
        const message = `${zh.library.failed(t.exportTitle)}：${error.message.trim() || errorText(error)}`;
        useBackupExport.setState({ failure: message });
        toast(zh.library.failed(t.exportTitle), 'error');
      }
    } finally { useBackupExport.setState({ phase: 'idle' }); }
  };
  const cancelExport = async () => {
    if (useBackupExport.getState().phase !== 'exporting') return;
    useBackupExport.setState({ phase: 'cancelling' });
    const accepted = await k.cancelBackup().catch(() => false);
    if (!accepted && useBackupExport.getState().phase === 'cancelling') {
      useBackupExport.setState({ phase: 'exporting' });
    }
  };
  const pickBackup = async () => {
    const files = await k.chooseFiles('backup', false).catch(() => null);
    if (files === null) { noPicker(); return; }
    if (files[0]) { setBackup(files[0]); setRestored(null); if (!name) setName(backupFolderName(files[0])); }
  };
  const pickParent = async () => {
    const p = await k.chooseFolder().catch(() => null);
    if (p === null) { noPicker(); return; }
    if (p) { setParent(p); setRestored(null); }
  };
  const restore = async () => {
    setTried(true);
    if (!backup || !parent || !validFolderName(name.trim())) return;
    setRestoring(true); setRestored(null);
    try { setRestored(await runWrite(() => k.restoreToNewLibrary({ backupPath: backup, parentPath: parent, folderName: name.trim(), openAfterRestore: false }))); }
    catch (e) { toast(`${zh.library.failed(t.restoreTitle)}：${errorText(e)}`, 'error'); }
    finally { setRestoring(false); }
  };
  const openRestored = async () => {
    if (!restored) return;
    try {
      const r = await k.openExistingLibrary({ path: restored.targetPath, remember: false });
      toast(r.launchStatus === 'failed' ? zh.library.lib.openFailed(r.launchError ?? '') : zh.library.lib.openRequested, r.launchStatus === 'failed' ? 'error' : 'success');
      setRestored(null);
    } catch (e) { toast(`${zh.library.failed(zh.library.lib.openOtherWhat)}：${errorText(e)}`, 'error'); }
  };

  return (
    <div className="lib-section">
      <h1 className="lib-h1">{zh.library.section.backup}</h1>
      <div className="lib-panel">
        <h2 className="lib-h2">{t.exportTitle}</h2>
        <p className="lib-hint">{t.exportNote}</p>
        {!exportable && <p className="lib-error">{t.unavailable}{zh.library.assets.genericReason}</p>}
        <div className="lib-row">
          <Button icon="folder" disabled={!exportable || busy} loading={exporting} onClick={() => void doExport()}>{exporting ? t.exporting : t.export}</Button>
          {exporting && <Button variant="ghost" disabled={phase === 'cancelling'} onClick={() => void cancelExport()}>{t.cancelExport}</Button>}
        </div>
        {exported && <p className="lib-value" role="status">{t.exported(exported)}</p>}
        {failure && <p className="lib-error" role="alert">{failure}</p>}
      </div>
      <div className="lib-panel">
        <h2 className="lib-h2">{t.restoreTitle}</h2>
        <p className="lib-hint">{t.restoreNote}</p>
        <div className="lib-row"><Button size="sm" disabled={!!busy} onClick={() => void pickBackup()}>{t.chooseBackup}</Button><span className="lib-muted lib-row-grow">{backup ?? t.noBackup}</span></div>
        <div className="lib-row"><Button size="sm" disabled={!!busy} onClick={() => void pickParent()}>{t.chooseParent}</Button><span className="lib-muted lib-row-grow">{parent ?? t.noParent}</span></div>
        <label className="lib-field">{t.folderName}
          <TextInput value={name} maxLength={80} aria-label={t.folderName} error={tried && !validFolderName(name.trim()) ? t.nameRequired : undefined} onChange={setName} />
        </label>
        <p className="lib-hint">{t.needEmpty}</p>
        <div className="lib-row"><Button variant="primary" disabled={busy || !backup || !parent} loading={restoring} onClick={() => void restore()}>{restoring ? t.restoring : t.restore}</Button></div>
        {restored && (
          <div className="lib-question" role="status">
            <strong>{t.restored(restored.targetPath)}</strong>
            {restored.warning && <p className="lib-hint">{t.oldBackup}</p>}
            <div className="lib-row"><Button variant="primary" onClick={() => void openRestored()}>{t.openNow}</Button><Button variant="ghost" onClick={() => setRestored(null)}>{t.later}</Button></div>
          </div>
        )}
      </div>
    </div>
  );
}
