// P6-T2 地图: list, create (name required, base optional, size defaults to the image), edit (rename, replace base, size). No delete.
import { Fragment, useState } from 'react';
import type { GameMap } from '../../../src-tauri/bindings/GameMap';
import type { MediaRef } from '../../../src-tauri/bindings/MediaRef';
import { Button, Dialog, TextInput } from '../../ui';
import { zh } from '../../text/zh';
import { checkMapDraft, editedMap, freshReferenceId, newMapFromDraft, parseDimension, sizeFromImage, type FramingAnswer, type MapDraft } from './logic';
import { useImagePick } from './useImagePick';
import type { LibraryApi, LibraryData } from './useLibraryData';
import './Library.css';

const t = zh.library.maps;
type Edit = { mapId: string | null; draft: MapDraft; answer: FramingAnswer | null; ids: { id: string; ref: string } };
const fresh = (m: GameMap | null) => ({ id: crypto.randomUUID(), ref: freshReferenceId(m?.referenceId ?? 'map', crypto.randomUUID()) });
const emptyDraft = (): MapDraft => ({ name: '', background: null, width: '', height: '' });
const draftOf = (m: GameMap): MapDraft => ({ name: m.name, background: m.background, width: m.referenceWidth?.toString() ?? '', height: m.referenceHeight?.toString() ?? '' });
const sameImage = (a: MediaRef | null, b: MediaRef | null) => (a && b ? a.hash === b.hash && a.ext === b.ext : a === b);

export function MapsSection({ data, api }: { data: LibraryData; api: LibraryApi }) {
  const [edit, setEdit] = useState<Edit | null>(null);
  const [confirm, setConfirm] = useState<{ points: number } | null>(null);
  const [tried, setTried] = useState(false);
  const img = useImagePick(data.kernel);
  const old = edit?.mapId ? data.maps.find(m => m.id === edit.mapId) ?? null : null;
  const imageChanged = !!old && !!edit && !sameImage(old.background, edit.draft.background);
  const check = edit ? checkMapDraft(edit.draft) : { ok: true as const };
  const patch = (p: Partial<MapDraft>) => setEdit(e => (e ? { ...e, draft: { ...e.draft, ...p } } : e));

  const start = (m: GameMap | null) => { setTried(false); setEdit({ mapId: m?.id ?? null, draft: m ? draftOf(m) : emptyDraft(), answer: null, ids: fresh(m) }); };
  const chooseImage = async () => {
    const m = await img.pick();
    if (!m || !edit) return;
    // The size follows the image for a new map, or for a replacement whose size still equals the old image.
    const prev = sizeFromImage(edit.draft.background);
    const follow = !edit.mapId || (edit.draft.width === prev.width && edit.draft.height === prev.height) || (!edit.draft.width && !edit.draft.height);
    setEdit({ ...edit, answer: null, draft: { ...edit.draft, background: m, ...(follow ? sizeFromImage(m) : {}) } });
  };

  const save = async (confirmed = false) => {
    if (!edit) return;
    setTried(true);
    if (!check.ok) return;
    const d = edit.draft;
    if (!edit.mapId) {
      const map = newMapFromDraft(d, edit.ids.id, edit.ids.ref);
      if (await api.write(t.create, x => x.kernel.createMap({ expectedRevision: x.revision, map }), t.created)) setEdit(null);
      return;
    }
    if (!old) return;
    if (imageChanged && !edit.answer) return;
    const next = editedMap(old, { name: d.name, background: d.background, width: parseDimension(d.width) ?? null, height: parseDimension(d.height) ?? null }, edit.answer, edit.ids.ref);
    if (!next) return;
    if (next.relation === 'newReference' && !confirmed) { setConfirm({ points: data.framedPointCounts[old.id] ?? 0 }); return; }
    const ok = await api.write(t.saveMap, async x => {
      const input = { expectedRevision: x.revision, map: next.map, backgroundRelation: next.relation, confirmReferenceChange: false };
      const preview = await x.kernel.previewEditMap(input);
      return x.kernel.editMap({ ...input, confirmReferenceChange: preview.referenceChange });
    }, zh.library.saved);
    if (ok) setEdit(null);
  };

  const form = edit && (
    <div className="lib-panel" role="group" aria-label={edit.mapId ? t.editing : t.create}>
      <h2 className="lib-h2">{edit.mapId ? t.editing : t.create}</h2>
      <label className="lib-field">{t.name}
        <TextInput value={edit.draft.name} maxLength={60} aria-label={t.name} error={tried && !edit.draft.name.trim() ? t.nameRequired : undefined} onChange={v => patch({ name: v })} />
      </label>
      <div className="lib-field">{t.base}
        <div className="lib-row">
          <span className="lib-value">{edit.draft.background ? `${edit.draft.background.w} × ${edit.draft.background.h}` : t.noBase}</span>
          <Button size="sm" icon="image" loading={img.busy} onClick={() => void chooseImage()}>{edit.mapId && old?.background ? t.replaceBase : t.chooseBase}</Button>
          {!edit.mapId && edit.draft.background && <Button size="sm" variant="ghost" onClick={() => patch({ background: null })}>{t.clearBase}</Button>}
        </div>
      </div>
      {imageChanged && (
        <div className="lib-question" role="radiogroup" aria-label={t.framingTitle}>
          <strong>{t.framingTitle}</strong>
          {(['same', 'different'] as const).map(a => (
            <label key={a} className="lib-radio">
              <input type="radio" name="framing" checked={edit.answer === a} onChange={() => setEdit({ ...edit, answer: a })} />
              {a === 'same' ? t.framingSame : t.framingDifferent}
            </label>
          ))}
        </div>
      )}
      <div className="lib-field">{t.size}
        <div className="lib-row">
          <label className="lib-field lib-field-narrow">{t.width}<TextInput value={edit.draft.width} inputMode="decimal" aria-label={t.width} onChange={v => patch({ width: v })} /></label>
          <label className="lib-field lib-field-narrow">{t.height}<TextInput value={edit.draft.height} inputMode="decimal" aria-label={t.height} onChange={v => patch({ height: v })} /></label>
        </div>
        {!check.ok && check.reason === 'size' ? <p className="lib-error">{t.sizeInvalid}</p> : <p className="lib-hint">{t.sizeHint}</p>}
      </div>
      <div className="lib-row">
        <Button variant="primary" disabled={imageChanged && !edit.answer} onClick={() => void save()}>{edit.mapId ? t.saveMap : t.create}</Button>
        <Button variant="ghost" onClick={() => setEdit(null)}>{zh.library.cancel}</Button>
      </div>
    </div>
  );

  return (
    <div className="lib-section">
      <div className="lib-row"><h1 className="lib-h1 lib-row-grow">{t.title}</h1>{!edit && <Button variant="primary" icon="plus" onClick={() => start(null)}>{t.create}</Button>}</div>
      {edit && !edit.mapId && form}
      <div className="lib-panel">
        {data.maps.length === 0 && <p className="lib-hint">{t.empty}</p>}
        <ul className="lib-list">
          {data.maps.map(m => (
            <Fragment key={m.id}>
            <li className="lib-item">
              <span className="lib-row-grow lib-value">{m.name}</span>
              <span className="lib-muted">{m.referenceWidth && m.referenceHeight ? `${m.referenceWidth} × ${m.referenceHeight}` : ''}</span>
              <span className="lib-muted">{m.background ? '' : t.noBase}</span>
              <span className="lib-count">{t.points(data.pointCounts[m.id] ?? 0)}</span>
              <Button size="sm" icon="edit" disabled={!!edit} onClick={() => start(m)}>{t.edit}</Button>
            </li>
            {edit?.mapId === m.id && <li className="lib-item-form">{form}</li>}
            </Fragment>
          ))}
        </ul>
        <p className="lib-hint">{t.noDelete}</p>
      </div>
      {img.input}
      <Dialog open={!!confirm} title={t.framingConfirmTitle} onCancel={() => setConfirm(null)} cancelLabel={zh.library.cancel}
        primary={{ label: t.framingConfirm, danger: true, onClick: () => { setConfirm(null); void save(true); } }}>
        <p className="lib-hint">{t.framingConfirmBody(confirm?.points ?? 0)}</p>
      </Dialog>
    </div>
  );
}
