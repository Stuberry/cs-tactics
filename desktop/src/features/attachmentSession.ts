import type { MediaRef } from '../../src-tauri/bindings/MediaRef';
import type { Attachment } from '../../src-tauri/bindings/Attachment';

/** Distinguishes owners even before a new record has an ID. */
export type AttachmentTarget =
  | { kind: 'location' | 'recipe'; id: string; sessionId: string }
  | { kind: 'draft'; owner: 'location' | 'recipe'; sessionId: string };
export const targetKey = (target: AttachmentTarget) => target.kind === 'draft'
  ? `draft:${target.owner}:${target.sessionId}` : `${target.kind}:${target.id}:${target.sessionId}`;
export const purposeOptions = (target: AttachmentTarget): readonly string[] =>
  (target.kind === 'draft' ? target.owner : target.kind) === 'location'
    ? ['stand', 'environment'] : ['aim', 'move', 'effect', 'timing', 'detail', 'extra'];
export function moveAttachment(items: Attachment[], from: number, to: number): Attachment[] {
  if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to < 0 || from >= items.length || to >= items.length || from === to) return items;
  const result = items.slice(); const [item] = result.splice(from, 1); result.splice(to, 0, item); return result;
}
/** An async import belongs to one occurrence of one owner, not merely its ID. */
export function createAttachmentSession() {
  let generation = 0; let owner = '';
  return {
    enter(key: string) { if (owner !== key) { owner = key; generation++; } },
    invalidate() { generation++; },
    token() { return generation; },
    isCurrent(token: number) { return generation === token; },
  };
}

export type ImageSource = { kind: 'path'; path: string } | { kind: 'blob'; blob: Blob };
export type ImageInput = { clientId: string; source: ImageSource };
export type ImageResult = { clientId: string; media: MediaRef; error?: never } | { clientId: string; media?: never; error: { code: string; message: string } };
/** Blob limits are checked before IPC; the host must also check paths and enforce all limits. */
export function validateImageBatch(items: ImageInput[]): void {
  if (items.length > 20) throw new Error('一次最多导入 20 张图片。');
  let total = 0;
  for (const item of items) if (item.source.kind === 'blob') {
    if (item.source.blob.size > 20 * 1024 * 1024) throw new Error('单张图片不能超过 20 MiB。');
    total += item.source.blob.size;
  }
  if (total > 100 * 1024 * 1024) throw new Error('一次导入不能超过 100 MiB。');
}
