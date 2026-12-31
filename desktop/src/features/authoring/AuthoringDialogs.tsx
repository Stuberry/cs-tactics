// 03 P3-T14 dialogs: copy, delete lineup, delete point, shared-point move confirmation.
import type { WorkspaceModel } from '../../model/types';
import { Dialog, TextInput } from '../../ui';
import { zh } from '../../text/zh';
import { answerAuthoringLeave, answerMove, closeDialog, currentView, setCopy, submitCopy, submitDeleteLineup, submitDeletePoint, useAuthoring } from './store';
import { groupsOf } from './logic';
import './AuthoringDialogs.css';

const t = zh.authoring;

export function AuthoringDialogs({ model }: { model: WorkspaceModel }) {
  const d = useAuthoring(s => s.dialog);
  const ask = useAuthoring(s => s.leaveAsk);
  if (ask) {
    return (
      <Dialog open title={t.leaveTitle} cancelLabel={t.leaveContinue} onCancel={() => answerAuthoringLeave('continue')}
        secondary={{ label: t.leaveDiscard, danger: true, onClick: () => answerAuthoringLeave('discard') }} primary={{ label: t.leaveSave, onClick: () => answerAuthoringLeave('save') }}>
        {ask.items.length > 0 && <p className="ad-leave-items">{ask.items.join('、')}</p>}
        <p>{t.leaveBody}</p>
      </Dialog>
    );
  }
  if (!d) return null;
  if (d.type === 'copy') {
    return (
      <Dialog open title={t.copyTitle} onCancel={closeDialog} cancelLabel={t.cancel}
        primary={{ label: d.busy ? t.saving : t.copySubmit, onClick: () => void submitCopy() }}>
        <div className="ad-form" onKeyDown={e => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); void submitCopy(); } }}>
          <label className="ad-label">{t.copyName}
            <TextInput value={d.title} onChange={v => setCopy({ title: v })} aria-label={t.copyName} maxLength={80} />
          </label>
          <div className="ad-radios" role="radiogroup">
            {(['shared', 'independent'] as const).map(st => (
              <label key={st} className="ad-radio">
                <input type="radio" name="copy-strategy" checked={d.strategy === st} onChange={() => setCopy({ strategy: st })} />
                {st === 'shared' ? <>{t.copyShared}<span className="ad-hint">（{t.copySharedHint}）</span></> : t.copyIndependent}
              </label>
            ))}
          </div>
        </div>
      </Dialog>
    );
  }
  if (d.type === 'deleteLineup') {
    const l = model.lineupById.get(d.lineupId);
    const v = currentView();
    const groups = v ? groupsOf(v, d.lineupId) : [];
    return (
      <Dialog open title={t.deleteTitle(l?.title ?? '')} onCancel={closeDialog} cancelLabel={t.cancel}
        primary={{ label: t.deleteSubmit, danger: true, onClick: () => void submitDeleteLineup() }}>
        <p>{t.deleteBody}</p>
        {groups.length > 0 && <p className="ad-groups">{t.deleteGroups(groups.length, groups.map(g => `「${g.name}」`).join('、'))}</p>}
      </Dialog>
    );
  }
  if (d.type === 'deletePoint') {
    const p = model.pointById.get(d.pointId);
    return (
      <Dialog open title={t.deletePointTitle(p?.name ?? '')} onCancel={closeDialog} cancelLabel={t.cancel}
        primary={{ label: t.deleteSubmit, danger: true, onClick: () => void submitDeletePoint() }}>
        <p>{t.deletePointBody}</p>
      </Dialog>
    );
  }
  return (
    <Dialog open title={t.moveTitle(d.count)} onCancel={() => answerMove('cancel')} cancelLabel={t.cancel}
      primary={{ label: t.moveAll, onClick: () => answerMove('all') }}
      secondary={d.canSolo ? { label: t.moveSolo, onClick: () => answerMove('solo') } : undefined}>
      <p>{t.moveBody}</p>
    </Dialog>
  );
}
