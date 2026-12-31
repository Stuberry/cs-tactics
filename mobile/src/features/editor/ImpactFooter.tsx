// 03 P3-T7: the footer's shared-impact line; click to list the affected lineups.
import { useState } from 'react';
import type { LineupDraft } from './draft';
import type { PreviewState } from './useEditor';
import { impacts } from './ui';
import type { EditorModel } from './draft';
import { zh } from '../../text/zh';

const t = zh.editor;

export function ImpactFooter({ draft, preview, model }: { draft: LineupDraft; preview: PreviewState; model: EditorModel }) {
  const [open, setOpen] = useState(false);
  const list = impacts(draft);
  if (!list.length) return <span className="ed-impact" />;
  const self = draft.origin.kind === 'edit' ? draft.origin.lineupId : null;
  if (preview.state === 'unknown') return <span className="ed-impact" data-warn role="status">{t.previewUnknown}</span>;
  const shared = list.filter(i => i.scope === 'shared');
  // The kernel's answer is authoritative for shared edits; independent copies affect nobody else (local count for the wording).
  const local = [...new Set(list.flatMap(i => model.view.recipes.filter(r => r.recipe.id !== self && (r.recipe.standLocationId === i.pointId || r.recipe.landLocationId === i.pointId)).map(r => r.recipe.id)))];
  const ids = shared.length && preview.state === 'ok' ? preview.others : local;
  const n = ids.length;
  if (n === 0 && preview.state !== 'loading') return <span className="ed-impact" />;
  const parts = [...new Set(shared.flatMap(i => i.parts.map(p => `${i.role === 'stand' ? t.stand : t.land}${t.part[p]}`)))].join('、');
  const text = shared.length ? t.impact(n, parts) : t.impactIndependent(n);
  const titles = ids.map(id => model.view.recipes.find(r => r.recipe.id === id)?.recipe.title ?? id);
  return (
    <span className="ed-impact" data-checking={preview.state === 'loading' || undefined}>
      <button type="button" className="ed-impact-btn" aria-expanded={open} onClick={() => setOpen(o => !o)} disabled={!titles.length}>
        {preview.state === 'loading' ? `${text} · ${t.impactChecking}` : text}
      </button>
      {open && titles.length > 0 && (
        <span className="ed-impact-list" role="list" aria-label={t.impactList}>
          {titles.map((x, i) => <span key={i} role="listitem">{x}</span>)}
        </span>
      )}
    </span>
  );
}
