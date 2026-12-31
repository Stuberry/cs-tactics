// P6-T1 关于: application version and data format version.
import { zh } from '../../text/zh';
import type { LibraryData } from './useLibraryData';
import './Library.css';

const t = zh.library.about;

export function AboutSection({ data }: { data: LibraryData }) {
  return (
    <div className="lib-section">
      <h1 className="lib-h1">{zh.library.section.about}</h1>
      <div className="lib-panel">
        <div className="lib-row"><span className="lib-value">{t.product}</span></div>
        <div className="lib-row"><span className="lib-label">{t.app}</span><span className="lib-value">{data.appVersion}</span></div>
        <div className="lib-row"><span className="lib-label">{t.format}</span><span className="lib-value">{data.info ? zh.library.lib.formatValue(data.info.version) : ''}</span></div>
      </div>
    </div>
  );
}
