// P6-T2 去地图上定位: banner over the map while one point without coordinates waits for a click. Esc / 取消 leaves.
import { useEffect } from 'react';
import { Kbd } from '../../ui';
import { zh } from '../../text/zh';
import { cancelPlacing, useAuthoring } from './store';
import './PlaceBar.css';

const t = zh.authoring;

export function PlaceBar() {
  const placing = useAuthoring(s => s.placing);
  useEffect(() => {
    if (!placing) return;
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); cancelPlacing(); } };
    document.addEventListener('keydown', key, true);
    return () => document.removeEventListener('keydown', key, true);
  }, [placing]);
  if (!placing) return null;
  const stop = (e: { stopPropagation(): void }) => e.stopPropagation();
  return (
    <div className="place-bar" role="status" onPointerDown={stop} onPointerUp={stop} onClick={stop}>
      <span className="place-dot" aria-hidden="true" />
      <strong>{t.placeBanner(placing.name)}</strong>
      <button type="button" className="place-btn" disabled={placing.saving} onClick={cancelPlacing}>{t.placeCancel} <Kbd>Esc</Kbd></button>
    </div>
  );
}
