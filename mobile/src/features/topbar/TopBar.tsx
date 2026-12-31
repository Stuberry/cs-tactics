// P1-T1 top bar (wide: one row; narrow P5-T3 rule 1: two rows with the tray alone on row 2).
import { useRef, useState, type ReactNode } from 'react';
import type { GameMap } from '../../../src-tauri/bindings/GameMap';
import { Icon, IconButton, Popover, Segmented } from '../../ui';
import { zh } from '../../text/zh';
import type { Layout } from '../workspace/logic';
import type { Mode } from '../app/state.logic';
import './TopBar.css';

const t = zh.topbar;

export interface TopBarProps {
  mobile?: boolean;
  layout: Layout;
  /** Very narrow (< 700): hide the brand word and the map's English name. */
  tight: boolean;
  maps: readonly GameMap[];
  mapId: string | null;
  onSwitchMap: (mapId: string) => void;
  onManageMaps: () => void;
  tray: ReactNode;
  search: ReactNode;
  mode: Mode;
  onMode: (m: Mode) => void;
  allTraces: boolean;
  onAllTraces: (on: boolean) => void;
  onLibrary: () => void;
  dark: boolean;
  onTheme: () => void;
}

const englishName = (m: GameMap) => (m.referenceId ? m.referenceId.charAt(0).toUpperCase() + m.referenceId.slice(1) : '');

export function TopBar(p: TopBarProps) {
  const mapBtn = useRef<HTMLButtonElement>(null);
  const moreBtn = useRef<HTMLSpanElement>(null);
  const [mapsOpen, setMapsOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const narrow = p.layout === 'narrow';
  const current = p.maps.find(m => m.id === p.mapId) ?? null;

  const modeSeg = (
    <Segmented label={t.mode} value={p.mode} onChange={v => p.onMode(v === 'present' ? 'present' : 'author')}
      options={[
        { value: 'author', label: <><Icon name="edit" size={15} />{!narrow && t.modeAuthor}</>, ariaLabel: t.modeAuthor },
        { value: 'present', label: <><Icon name="eye" size={15} />{!narrow && t.modePresent}</>, ariaLabel: t.modePresent },
      ]} />
  );
  const tools = (
    <>
      <IconButton icon="layers" label={t.allTraces} pressed={p.allTraces} onClick={() => p.onAllTraces(!p.allTraces)} />
      <IconButton icon="folder" label={t.library} onClick={p.onLibrary} />
      <IconButton icon={p.dark ? 'sun' : 'moon'} label={t.theme} onClick={p.onTheme} />
    </>
  );

  return (
    <header className="topbar" data-layout={p.layout}>
      <div className="topbar-row">
        <div className="topbar-brand">
          <img className="topbar-logo" src="/tactics.svg" alt="" draggable={false} />
          {!p.mobile && !p.tight && <span className="topbar-brand-name">{t.brand}</span>}
        </div>
        <button ref={mapBtn} type="button" className="topbar-map" aria-label={t.mapSwitch} aria-haspopup="menu" aria-expanded={mapsOpen}
          onClick={() => setMapsOpen(o => !o)}>
          <span className="topbar-map-name">{current?.name ?? (p.mobile ? 'cs-tactics' : '')}</span>
          {current && !p.tight && <span className="topbar-map-en">{englishName(current)}</span>}
          <Icon name="chevronDown" size={14} />
        </button>
        <Popover open={mapsOpen} onClose={() => setMapsOpen(false)} anchorRef={mapBtn} label={t.mapSwitch} tail={false}>
          <div className="topbar-menu" role="menu">
            {p.maps.map(m => (
              <button key={m.id} type="button" role="menuitemradio" aria-checked={m.id === p.mapId} className="topbar-menu-item"
                data-selected={m.id === p.mapId || undefined} onClick={() => { setMapsOpen(false); if (m.id !== p.mapId) p.onSwitchMap(m.id); }}>
                <span>{m.name}</span><span className="topbar-map-en">{englishName(m)}</span>
              </button>
            ))}
            <div className="topbar-menu-sep" />
            <button type="button" role="menuitem" className="topbar-menu-item" onClick={() => { setMapsOpen(false); p.onManageMaps(); }}>{t.manageMaps}</button>
          </div>
        </Popover>
        {!narrow && <div className="topbar-tray-slot">{p.tray}</div>}
        <div className="topbar-spacer" />
        <div className="topbar-search-slot">{p.search}</div>
        {!p.mobile && modeSeg}
        {p.mobile ? <div className="topbar-tools">
          <IconButton icon="folder" label={t.library} onClick={p.onLibrary} />
        </div> : narrow ? (
          <>
            <span ref={moreBtn} className="topbar-anchor"><IconButton icon="chevronDown" label={t.more} aria-haspopup="menu" aria-expanded={moreOpen} onClick={() => setMoreOpen(o => !o)} /></span>
            <Popover open={moreOpen} onClose={() => setMoreOpen(false)} anchorRef={moreBtn} label={t.more} tail={false}>
              <div className="topbar-menu" role="menu">
                <button type="button" role="menuitemcheckbox" aria-checked={p.allTraces} className="topbar-menu-item" data-selected={p.allTraces || undefined}
                  onClick={() => p.onAllTraces(!p.allTraces)}><Icon name="layers" />{t.allTraces}</button>
                <button type="button" role="menuitem" className="topbar-menu-item" onClick={() => { setMoreOpen(false); p.onLibrary(); }}><Icon name="folder" />{t.library}</button>
                <button type="button" role="menuitem" className="topbar-menu-item" onClick={p.onTheme}><Icon name={p.dark ? 'sun' : 'moon'} />{t.theme}</button>
              </div>
            </Popover>
          </>
        ) : <div className="topbar-tools">{tools}</div>}
      </div>
      {narrow && <div className="topbar-row2">{p.tray}</div>}
    </header>
  );
}
