// New-UI root: startup check (P6-T3), then the workspace or the library page by app state (P6-T1, no router).
import { lazy, Suspense, useEffect, useState } from 'react';
import { startupStatus } from '../kernel/startup';
import { getKernel, type Kernel } from '../kernel';
import type { StartupStatus } from '../../src-tauri/bindings/StartupStatus';
import { useApp } from '../features/app';
import { startupView } from '../features/library/logic';
import { Workspace } from './Workspace';
import { Startup } from './Startup';
import { isMobileApp } from '../platform/mobilePlatform';
import './Mobile.css';

// P7-T3: load the settings chunk only when opening settings.
function LibraryScreen() {
  const [result, setResult] = useState<{ Library: typeof import('./Library').Library } | { error: unknown } | null>(null);
  useEffect(() => {
    let live = true;
    void import('./Library').then(
      ({ Library }) => { if (live) setResult({ Library }); },
      error => { if (live) setResult({ error }); },
    );
    return () => { live = false; };
  }, []);
  if (!result) return null;
  if ('error' in result) throw result.error;
  return <result.Library />;
}

const MobileLibrary = lazy(() => import('./MobileLibrary').then(m => ({ default: m.MobileLibrary })));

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
      if (live) setBoot({ kernel, status });
    }).catch(() => { if (live) setBoot({ kernel: null, status: READY }); });
    return () => { live = false; };
  }, []);
  const view = startupView(boot.status, dismissed);
  if (view.kind === 'checking') return null;
  if (isMobileApp) return (
    <div className="mobile-app">
      {boot.status?.ready && (
        <div inert={screen === 'library'}>
          <Workspace mobile emptyLibrary={
            <Suspense fallback={null}><MobileLibrary ready={false} /></Suspense>
          } />
        </div>
      )}
      {(screen === 'library' || !boot.status?.ready) && (
        <Suspense fallback={null}>
          <MobileLibrary ready={boot.status?.ready ?? false} startupError={boot.status?.error} />
        </Suspense>
      )}
    </div>
  );
  if (view.kind !== 'ready' && boot.kernel) return <Startup kernel={boot.kernel} view={view} onContinue={() => setDismissed(true)} />;
  return screen === 'library' ? <LibraryScreen /> : <Workspace />;
}
