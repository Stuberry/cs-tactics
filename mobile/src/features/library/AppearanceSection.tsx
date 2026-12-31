// P6-T1 外观: theme (light / dark / system) and "恢复全部提示". The kind palette is fixed to soft (no switch).
import { useState } from 'react';
import { Button, Segmented, toast } from '../../ui';
import { zh } from '../../text/zh';
import { createDevicePrefs, type Theme } from '../../query/prefs';
import { setTheme } from '../app/theme';
import './Library.css';

const t = zh.library.look;

export function AppearanceSection() {
  const prefs = createDevicePrefs();
  const [theme, setLocal] = useState<Theme>(() => prefs.theme() ?? 'system');
  const change = (v: string) => {
    const next: Theme = v === 'light' || v === 'dark' ? v : 'system';
    setLocal(next);
    // C-9: theme is a device preference (local storage), applied at once.
    setTheme(next);
  };
  const resetHints = () => { prefs.setCardHintViews(0); toast(t.hintsReset, 'success'); };
  return (
    <div className="lib-section">
      <h1 className="lib-h1">{zh.library.section.appearance}</h1>
      <div className="lib-panel">
        <h2 className="lib-h2">{t.theme}</h2>
        <div className="lib-row">
          <Segmented label={t.theme} value={theme} onChange={change}
            options={[{ value: 'light', label: t.light }, { value: 'dark', label: t.dark }, { value: 'system', label: t.system }]} />
        </div>
      </div>
      <div className="lib-panel">
        <h2 className="lib-h2">{t.hints}</h2>
        <p className="lib-hint">{t.hintsHint}</p>
        <div className="lib-row"><Button icon="undo" onClick={resetHints}>{t.resetHints}</Button></div>
      </div>
    </div>
  );
}
