// P6-T1 资料库 section: path, format version, default library, open another, image import mode (F-3), sample link (F-5).
import type { ImageImportMode } from '../../../src-tauri/bindings/ImageImportMode';
import { Button, Segmented, toast } from '../../ui';
import { zh } from '../../text/zh';
import { effectiveImageMode, withImageImportMode } from './logic';
import type { LibraryApi, LibraryData } from './useLibraryData';
import './Library.css';

const t = zh.library.lib;

export function LibraryInfoSection({ data, api }: { data: LibraryData; api: LibraryApi }) {
  const mode = effectiveImageMode(data.prefs?.preferences);
  const setMode = (next: ImageImportMode) => {
    const prefs = data.prefs;
    if (!prefs || next === mode) return;
    // docs/kernel-image-import.md: the read revision, every other field preserved.
    void api.write(t.imageMode, d => d.kernel.saveLibraryPreferences({ expectedRevision: prefs.revision, preferences: withImageImportMode(prefs.preferences, next) }), t.imageModeSaved);
  };
  const openOther = async () => {
    const path = await data.kernel.chooseFolder().catch(() => null);
    if (path === null) { toast(t.noPicker, 'info'); return; }
    if (!path) return;
    let message = '';
    const ok = await api.write(t.openOtherWhat, async d => {
      const r = await d.kernel.openExistingLibrary({ path, remember: false });
      message = r.launchStatus === 'failed' ? t.openFailed(r.launchError ?? '') : t.openRequested;
    });
    if (ok && message) toast(message, message === t.openRequested ? 'success' : 'error');
  };
  return (
    <div className="lib-section">
      <h1 className="lib-h1">{zh.library.section.library}</h1>
      <div className="lib-panel">
        <div className="lib-row"><span className="lib-label">{t.path}</span><span className="lib-value lib-row-grow">{data.info?.path ?? ''}</span></div>
        <div className="lib-row"><span className="lib-label">{t.format}</span><span className="lib-value">{data.info ? t.formatValue(data.info.version) : ''}</span></div>
      </div>
      <div className="lib-panel">
        <h2 className="lib-h2">{t.defaultTitle}</h2>
        <p className="lib-hint">{t.defaultHint}</p>
        <div className="lib-row">
          <Button onClick={() => void api.write(t.setDefault, d => d.kernel.rememberCurrentLibrary(), t.defaultSet)}>{t.setDefault}</Button>
          <Button variant="ghost" onClick={() => void api.write(t.unsetDefault, d => d.kernel.forgetDefaultLibrary(), t.defaultUnset)}>{t.unsetDefault}</Button>
        </div>
      </div>
      <div className="lib-panel">
        <div className="lib-row"><Button icon="folder" onClick={() => void openOther()}>{t.openOther}</Button></div>
        <p className="lib-hint">{t.openOtherHint}</p>
      </div>
      <div className="lib-panel">
        <h2 className="lib-h2">{t.imageMode}</h2>
        <div className="lib-row">
          <Segmented label={t.imageMode} value={mode} disabled={!data.prefs} onChange={v => setMode(v === 'original' ? 'original' : 'webp')}
            options={[{ value: 'webp', label: t.webp }, { value: 'original', label: t.original }]} />
        </div>
        <p className="lib-hint">{t.imageModeHint}</p>
      </div>
    </div>
  );
}
