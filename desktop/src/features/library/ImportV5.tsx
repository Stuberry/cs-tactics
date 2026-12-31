// P6-T2 导入第一版数据: 选择旧数据目录 → 预览 → 诊断 → 确认 → 执行 → 完成. Blockers stop the flow; the old data is only read.
import { useState } from 'react';
import { Button, Icon, TextInput, toast } from '../../ui';
import { zh } from '../../text/zh';
import type { Kernel } from '../../kernel/client';
import { runWrite } from '../../kernel/writeLock';
import { canContinue, canExecute, COUNT_KEYS, countTable, groupDiagnostics, IMPORT_STEPS, imageCount, joinPath, stepIndex, type ImportState } from './maintenanceLogic';
import { errorText } from './useLibraryData';
import './Library.css';

const t = zh.library.imp;

export function ImportV5({ kernel }: { kernel: Kernel }) {
  const [s, set] = useState<ImportState>({ step: 'source', source: null });
  const [busy, setBusy] = useState(false);
  const noPicker = () => toast(zh.library.lib.noPicker, 'info');
  const folder = async () => { const p = await kernel.chooseFolder().catch(() => null); if (p === null) noPicker(); return p || null; };

  const chooseSource = async () => { const p = await folder(); if (p) set({ step: 'source', source: p }); };
  const preview = async () => {
    if (s.step !== 'source' || !s.source) return;
    setBusy(true);
    try { set({ step: 'preview', source: s.source, preview: await kernel.previewLegacyV5({ sourcePath: s.source, sourceWritersStopped: true }) }); }
    catch (e) { toast(`${zh.library.failed(t.preview)}：${errorText(e)}`, 'error'); }
    finally { setBusy(false); }
  };
  const execute = async () => {
    if (s.step !== 'confirm' || !canExecute(s) || !s.parent) return;
    const target = joinPath(s.parent, s.name), { source, preview: p } = s;
    // The preview ticket is single-use: once sent, a retry needs a new preview.
    set({ step: 'execute', source, preview: p, target });
    try { set({ step: 'done', preview: p, result: await runWrite(() => kernel.executeLegacyV5({ token: p.ticket, targetPath: target, sourceWritersStopped: true })) }); }
    catch (e) { set({ step: 'failed', source, target }); toast(`${zh.library.failed(t.execute)}：${errorText(e)}`, 'error'); }
  };
  const openNew = async (path: string) => {
    try { const r = await kernel.openExistingLibrary({ path, remember: false }); toast(r.launchStatus === 'failed' ? zh.library.lib.openFailed(r.launchError ?? '') : zh.library.lib.openRequested, r.launchStatus === 'failed' ? 'error' : 'success'); }
    catch (e) { toast(`${zh.library.failed(t.openNew)}：${errorText(e)}`, 'error'); }
  };

  const at = stepIndex(s.step);
  return (
    <div className="lib-panel imp" data-step={s.step}>
      <h2 className="lib-h2">{t.v5Title}</h2>
      <ol className="imp-steps" aria-label={t.v5Title}>
        {IMPORT_STEPS.map((k, i) => <li key={k} className="imp-step" data-state={i < at ? 'done' : i === at ? 'current' : 'todo'} aria-current={i === at ? 'step' : undefined}>{t.steps[i]}</li>)}
      </ol>
      {s.step === 'source' && (
        <>
          <div className="lib-row"><Button size="sm" icon="folder" onClick={() => void chooseSource()}>{t.chooseSource}</Button><span className="lib-muted lib-row-grow">{s.source ?? t.noSource}</span></div>
          <div className="lib-row"><Button variant="primary" disabled={!s.source || busy} loading={busy} onClick={() => void preview()}>{busy ? t.previewing : t.preview}</Button></div>
        </>
      )}
      {s.step === 'preview' && (
        <>
          <p className="lib-value">{t.willImport}</p>
          <table className="lib-table imp-counts"><tbody>
            {COUNT_KEYS.map(k => <tr key={k}><td>{t.counts[k]}</td><td className="lib-num">{s.preview[k]}</td></tr>)}
            <tr><td>{t.counts.images}</td><td className="lib-num">{imageCount(s.preview)}</td></tr>
          </tbody></table>
          <div className="lib-row"><Button variant="ghost" onClick={() => set({ step: 'source', source: s.source })}>{t.back}</Button><Button variant="primary" onClick={() => set({ ...s, step: 'diagnose' })}>{t.next}</Button></div>
        </>
      )}
      {s.step === 'diagnose' && (
        <>
          {canContinue(s.preview) ? <p className="lib-value" role="status"><Icon name="success" /> {t.noProblems}</p> : (
            <div role="alert">
              <p className="lib-error">{t.blockers(s.preview.diagnostics.length)}</p>
              {groupDiagnostics(s.preview.diagnostics).map(g => (
                <div key={`${g.severity}:${g.code}`} className="imp-diag" data-severity={g.severity}>
                  <p className="lib-value"><span className="imp-sev">{t.severity[g.severity]}</span>{t.diag[g.code] ?? t.diag.other}（{g.items.length}）</p>
                  <ul className="imp-diag-list">{g.items.map((d, i) => <li key={i}><span className="lib-muted">{t.where}：</span><code>{d.path}</code></li>)}</ul>
                </div>
              ))}
            </div>
          )}
          <div className="lib-row">
            <Button variant="ghost" onClick={() => set({ ...s, step: 'preview' })}>{t.back}</Button>
            <Button variant="primary" disabled={!canContinue(s.preview)} onClick={() => set({ step: 'confirm', source: s.source, preview: s.preview, parent: null, name: '', closed: false })}>{t.next}</Button>
          </div>
        </>
      )}
      {s.step === 'confirm' && (
        <>
          <div className="lib-row"><Button size="sm" icon="folder" onClick={() => void folder().then(p => { if (p) set({ ...s, parent: p }); })}>{t.chooseParent}</Button><span className="lib-muted lib-row-grow">{s.parent ?? t.noSource}</span></div>
          <label className="lib-field">{t.folderName}<TextInput value={s.name} maxLength={80} aria-label={t.folderName} onChange={v => set({ ...s, name: v })} /></label>
          <label className="lib-check"><input type="checkbox" checked={s.closed} onChange={e => set({ ...s, closed: e.target.checked })} />{t.closedOld}</label>
          <div className="lib-row"><Button variant="ghost" onClick={() => set({ ...s, step: 'diagnose' })}>{t.back}</Button><Button variant="primary" disabled={!canExecute(s)} onClick={() => void execute()}>{t.execute}</Button></div>
        </>
      )}
      {s.step === 'execute' && <p className="lib-value" role="status"><Icon name="spinner" className="imp-spin" /> {t.executing}</p>}
      {s.step === 'failed' && (
        <div role="alert">
          <p className="lib-error">{t.failedTitle}</p>
          <p className="lib-hint">{t.failedBody}</p>
          <p className="lib-muted"><code>{s.target}</code></p>
          <div className="lib-row"><Button onClick={() => set({ step: 'source', source: s.source })}>{t.restart}</Button></div>
        </div>
      )}
      {s.step === 'done' && (
        <>
          <p className="lib-value" role="status">{t.doneTitle}：<code>{s.result.targetPath}</code></p>
          <table className="lib-table imp-counts">
            <thead><tr><th>{t.table.item}</th><th className="lib-num">{t.table.before}</th><th className="lib-num">{t.table.after}</th></tr></thead>
            <tbody>{countTable(s.preview, s.result).map(r => <tr key={r.key} data-diff={!r.same || undefined}><td>{t.counts[r.key]}</td><td className="lib-num">{r.before}</td><td className="lib-num">{r.after}</td></tr>)}</tbody>
          </table>
          <div className="lib-row"><Button variant="primary" onClick={() => void openNew(s.result.targetPath)}>{t.openNew}</Button><Button variant="ghost" onClick={() => set({ step: 'source', source: null })}>{t.restart}</Button></div>
        </>
      )}
    </div>
  );
}
