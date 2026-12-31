// New-UI root: startup check (P6-T3), then the workspace or the library page by app state (P6-T1, no router).
import { Activity, useEffect, useState } from 'react';
import { startupStatus } from '../kernel/startup';
import { getKernel, type Kernel } from '../kernel';
import type { StartupStatus } from '../../src-tauri/bindings/StartupStatus';
import { useApp } from '../features/app';
import { startupView } from '../features/library/logic';
import { Workspace } from './Workspace';
import { Startup } from './Startup';
import { Library } from './Library';
import { loadLibraryHeader } from '../features/library/useLibraryData';

type Boot = { kernel: Kernel | null; status: StartupStatus | null };
// If the kernel cannot report a startup status at all, the workspace shows its own load error.
const READY: StartupStatus = { ready: true, error: null, path: null, warning: null };

export function App() {
  const screen = useApp(s => s.screen);
  const [boot, setBoot] = useState<Boot>({ kernel: null, status: null });
  const [dismissed, setDismissed] = useState(false);
  useEffect(() => {
    let live = true;
    void getKernel().then(async kernel => {
      const status = await startupStatus(kernel).catch(() => READY);
      if (status.ready) void loadLibraryHeader(kernel);
      if (live) setBoot({ kernel, status });
    }).catch(() => { if (live) setBoot({ kernel: null, status: READY }); });
    return () => { live = false; };
  }, []);
  const view = startupView(boot.status, dismissed);
  if (view.kind === 'checking') return null;
  if (view.kind !== 'ready' && boot.kernel) return <Startup kernel={boot.kernel} view={view} onContinue={() => setDismissed(true)} />;
  const settingsKernel = screen === 'library' ? boot.kernel : null;
  return <>
    <Activity mode={settingsKernel ? 'hidden' : 'visible'}>
      <Workspace libraryPath={boot.status?.path} />
    </Activity>
    {settingsKernel && <Library kernel={settingsKernel} />}
  </>;
}
