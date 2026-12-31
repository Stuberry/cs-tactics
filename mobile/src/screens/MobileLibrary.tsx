import { useMobileBack } from '../platform/mobileBack';
import { useEffect, useState } from 'react';
import { getKernel } from '../kernel';
import { cancelMobileImport, importMobileBackup, type ImportProgress } from '../kernel/mobile';
import { toKernelError } from '../kernel/errors';
import { currentTheme, setTheme } from '../features/app/theme';
import { backToWorkspace } from '../features/library/state';
import { Button, IconButton } from '../ui';

const phases = {
  reading: '正在读取备份',
  verifying: '正在核对归档',
  saving: '正在保存资料库',
  finishing: '正在打开地图',
};

function megabytes(bytes: number) {
  return (bytes / 1_000_000).toFixed(1) + ' MB';
}

function ImportStatus({ progress, cancelling }: { progress: ImportProgress; cancelling: boolean }) {
  const { phase, bytes, total } = progress;
  const known = phase === 'reading' && total != null && total > 0 && total >= bytes;
  return (
    <div className="mobile-import-progress">
      <strong role="status">{cancelling ? '正在取消…' : phases[phase]}</strong>
      {known && <span>{Math.floor(100 * bytes / total)}%</span>}
      <progress aria-label={phases[phase]} value={known ? bytes : undefined} max={known ? total : 1} />
      <span>{phase === 'reading' ? '已读取 ' : '已读完 '}{megabytes(bytes)}{known && ' / ' + megabytes(total)}</span>
    </div>
  );
}

export function MobileLibrary({ ready, startupError }: { ready: boolean; startupError?: string | null | undefined }) {
  const [busy, setBusy] = useState(false);
  useMobileBack('library', ready || busy, () => { if (!busy && ready) backToWorkspace(); });
  const [progress, setProgress] = useState<ImportProgress | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const [cancelled, setCancelled] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [dark, setDark] = useState(() => currentTheme() === 'dark');

  const [summary, setSummary] = useState<string | null>(null);

  useEffect(() => {
    if (!ready) return;
    let live = true;
    void getKernel().then(kernel => kernel.settingsCatalog()).then(catalog => {
      const count = Object.values(catalog.pointCounts).reduce((total, n) => total + n, 0);
      if (live) setSummary(`${catalog.maps.length} 张地图 · ${count} 个点位 · ${catalog.tags.length} 个标签`);
    }).catch(() => { if (live) setSummary(null); });
    return () => { live = false; };
  }, [ready]);

  async function restore() {
    setProgress(null);
    setCancelling(false);
    setCancelled(false);
    setBusy(true);
    setError(null);
    try {
      if (await importMobileBackup(setProgress)) window.location.reload();
      else setCancelled(true);
    } catch (cause) {
      setError(toKernelError(cause).message);
    } finally {
      setBusy(false);
    }
  }

  async function cancel() {
    setCancelling(true);
    try { if (!await cancelMobileImport()) setCancelling(false); }
    catch (cause) {
      setCancelling(false);
      setError(toKernelError(cause).message);
    }
  }

  return (
    <main className="mobile-library" aria-labelledby="mobile-library-title">
      <header>
        {ready && <IconButton icon="chevronLeft" label="返回地图" onClick={() => backToWorkspace()} disabled={busy} />}
        {!ready && <img src="/tactics.svg" width="40" height="40" alt="" />}
        <h1 id="mobile-library-title">资料库</h1>
        <IconButton icon={dark ? 'sun' : 'moon'} label={dark ? '切换浅色主题' : '切换深色主题'}
          onClick={() => { setTheme(dark ? 'light' : 'dark'); setDark(!dark); }} />
      </header>
      <section>
        {summary && <p aria-label="当前资料库">{summary}</p>}
        <h2>从文件导入</h2>
        <p>选择桌面端导出的 .cs2backup 文件。校验通过后会自动打开地图。</p>
        {busy && progress ? (
          <>
            <ImportStatus progress={progress} cancelling={cancelling} />
            {progress.phase !== 'finishing' && (
              <Button disabled={cancelling} onClick={() => void cancel()}>取消导入</Button>
            )}
          </>
        ) : (
          <Button icon="folder" variant="primary" loading={busy} disabled={busy} onClick={() => void restore()}>
            {busy ? '等待选择文件…' : '选择备份文件'}
          </Button>
        )}
        {!busy && cancelled && <p role="status">已取消，当前资料库未更改。</p>}
        {(error || startupError) && <p role="alert" className="mobile-import-error">{error || startupError}</p>}
      </section>
    </main>
  );
}
