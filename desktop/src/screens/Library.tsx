// P6-T1 library page: "‹ 返回工作区", 220px nav, content max 760 centred. Navigation is app state (features/library/state).
import '../styles';
import { workspaceStore } from '../query';
import type { Kernel } from '../kernel';
import { Button, Icon, IconButton, ToastProvider } from '../ui';
import { zhCards2 } from '../text/zhCards2';
import { zh } from '../text/zh';
import { SECTIONS, type LibrarySection } from '../features/library/logic';
import { backToWorkspace, setLibrarySection, useLibraryNav } from '../features/library/state';
import { useLibraryData, type LibraryApi, type LibraryData } from '../features/library/useLibraryData';
import { LibraryInfoSection } from '../features/library/LibraryInfoSection';
import { MapsSection } from '../features/library/MapsSection';
import { TagsSection } from '../features/library/TagsSection';
import { PointsSection } from '../features/library/PointsSection';
import { AppearanceSection } from '../features/library/AppearanceSection';
import { AboutSection } from '../features/library/AboutSection';
import { AssetsSection } from '../features/library/AssetsSection';
import { BackupSection } from '../features/library/BackupSection';
import { ImportSection } from '../features/library/ImportSection';
import { UpdateSection } from '../features/library/UpdateSection';
import './Library.css';

const t = zh.library;

function Body({ section, data, api }: { section: LibrarySection; data: LibraryData; api: LibraryApi }) {
  switch (section) {
    case 'library': return <LibraryInfoSection data={data} api={api} />;
    case 'maps': return <MapsSection data={data} api={api} />;
    case 'tags': return <TagsSection data={data} api={api} />;
    case 'points': return <PointsSection data={data} api={api} initialMapId={workspaceStore().getState().mapId} />;
    case 'assets': return <AssetsSection data={data} />;
    case 'backup': return <BackupSection data={data} />;
    case 'import': return <ImportSection data={data} />;
    case 'update': return <UpdateSection data={data} />;
    case 'appearance': return <AppearanceSection />;
    default: return <AboutSection data={data} />;
  }
}

export function Library({ kernel }: { kernel: Kernel }) {
  const section = useLibraryNav(s => s.section);
  const api = useLibraryData(kernel, section);
  const back = () => backToWorkspace();
  return (
    <div className="libpage">
      <header className="libpage-top">
        <Button variant="ghost" onClick={back}><Icon name="chevronLeft" />{t.back}</Button>
        {/* Page-level close lives top-right (B2); same action as the back link. */}
        <span className="libpage-close"><IconButton icon="close" label={zhCards2.closeLibrary} onClick={back} /></span>
      </header>
      <div className="libpage-body">
        <nav className="libpage-nav" aria-label={t.navLabel}>
          {SECTIONS.map(s => (
            <button key={s} type="button" className="libpage-nav-item" aria-current={s === section ? 'page' : undefined} data-selected={s === section || undefined}
              onClick={() => setLibrarySection(s)}>{t.section[s]}</button>
          ))}
        </nav>
        <main className="libpage-content">
          <div className="libpage-inner">
            {api.state.s === 'loading' && <p className="lib-hint">{t.loading}</p>}
            {api.state.s === 'error' && (
              <div className="lib-panel" role="alert">
                <strong>{t.loadFailed}</strong>
                <p className="lib-hint">{zh.workspace.errorKind[api.state.error.kind]}</p>
                <div className="lib-row"><Button onClick={() => void api.reload()}>{t.retry}</Button></div>
              </div>
            )}
            {api.state.s === 'ready' && <Body section={section} data={api.state.data} api={api} />}
          </div>
        </main>
      </div>
      <ToastProvider />
    </div>
  );
}
