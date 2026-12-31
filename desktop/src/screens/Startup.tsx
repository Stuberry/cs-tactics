// P6-T3 startup page: first use / default library cannot open / opened with a warning. Three actions + "记住这个选择".
import { useEffect, useRef, useState } from 'react';
import '../styles';
import type { Kernel } from '../kernel/client';
import { Button, Icon, ToastProvider } from '../ui';
import { zh } from '../text/zh';
import { startupErrorCode, type StartupView } from '../features/library/logic';
import { toKernelError } from '../kernel/errors';
import { reopenStartupLibrary, runStartupAction, type StartupAction, type StartupEffects } from '../features/library/startupActions';
import './Startup.css';

const t = zh.startup;
// Never show raw host text as the reason: a leading error code maps to the shared Chinese classification.
const reason = (raw: string) => { const code = startupErrorCode(raw); return code && code !== 'STORAGE' && code !== 'INTERNAL' ? zh.workspace.errorKind[toKernelError({ code, message: '' }).kind] : t.brokenGeneric; };
type Shown = Exclude<StartupView, { kind: 'ready' } | { kind: 'checking' }>;

export function Startup({ kernel, view, onContinue }: { kernel: Kernel; view: Shown; onContinue: () => void }) {
  const guard = useRef({ locked: false, generation: 0 });
  const [busy, setBusy] = useState(false);
  const [remember, setRemember] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [openable, setOpenable] = useState<string | null>(null);
  useEffect(() => () => { guard.current.generation++; }, []);
  const fx: StartupEffects = { busy: setBusy, clearError: () => { setError(''); setNotice(''); }, error: setError, notice: m => { if (m) setNotice(m); }, openable: setOpenable };
  const run = (a: StartupAction) => void runStartupAction(kernel, guard.current, a, remember, fx);
  const reopen = (p: string) => void reopenStartupLibrary(kernel, guard.current, p, remember, fx);
  return (
    <div className="startup">
      <main className="startup-box" aria-labelledby="startup-title">
        <h1 id="startup-title" className="startup-title">{t.title}</h1>
        {view.kind === 'first' && <p className="startup-text">{t.first}</p>}
        {view.kind === 'broken' && (
          <div className="startup-alert" role="alert">
            <Icon name="alert" />
            <div>
              <p className="startup-text">{t.broken}<code className="startup-path">{view.path}</code></p>
              <p className="startup-muted">{t.brokenReason}：{reason(view.error)}</p>
              {view.error && <details className="startup-details"><summary>{t.details}</summary><code>{view.error}</code></details>}
            </div>
          </div>
        )}
        {view.kind === 'warning' && (
          <div className="startup-alert" data-kind="warning" role="alert">
            <Icon name="info" />
            <div>
              <p className="startup-text">{t.warningTitle}</p>
              <p className="startup-muted">{t.warningGeneric}</p>
              <details className="startup-details"><summary>{t.details}</summary><code>{view.warning}</code></details>
              {view.path && <p className="startup-muted">{t.path}：<code className="startup-path">{view.path}</code></p>}
            </div>
          </div>
        )}
        <div className="startup-actions">
          {view.kind === 'warning' && <Button variant="primary" disabled={busy} onClick={onContinue}>{t.continue}</Button>}
          <Button variant={view.kind === 'warning' ? 'default' : 'primary'} icon="folder" disabled={busy} onClick={() => run('open')}>{t.openExisting}</Button>
          <Button icon="plus" disabled={busy} onClick={() => run('create')}>{t.createNew}</Button>
          <Button icon="undo" disabled={busy} onClick={() => run('restore')}>{t.restore}</Button>
        </div>
        <label className="startup-check"><input type="checkbox" checked={remember} disabled={busy} onChange={e => setRemember(e.target.checked)} />{t.remember}</label>
        {notice && <p className="startup-notice" role="status">{notice}</p>}
        {openable && <div className="startup-actions"><Button icon="folder" disabled={busy} onClick={() => reopen(openable)}>{t.openIt}</Button></div>}
        {error && <p className="startup-error" role="alert">{error}</p>}
      </main>
      <ToastProvider />
    </div>
  );
}
