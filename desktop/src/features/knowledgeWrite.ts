import type { MutationResult } from '../../src-tauri/bindings/MutationResult';
export type KnowledgeWriteState = 'ready' | 'writing' | 'committedAwaitingRefresh' | 'adoptedReady';
export type KnowledgeWrite = <T>(write: () => Promise<MutationResult>, refresh: () => Promise<T>, invalidateOwner?: () => void) => Promise<T>;

/** The caller holds the application's run lock. Commit cannot be replayed after a failed refresh. */
export function createKnowledgeWrite(onCommit: () => void, onState: (state: KnowledgeWriteState) => void) {
  let state: KnowledgeWriteState = 'ready';
  let committedRevision: number | null = null;
  const get = () => state;
  const set = (next: KnowledgeWriteState) => { state = next; onState(next); };
  return {
    state: () => state,
    checkBaseline(revision: number) { if (committedRevision !== null && revision < committedRevision) throw new Error('重新读取的知识版本早于已保存的版本。'); },
    adoptBaseline(revision: number) { if (committedRevision !== null && revision < committedRevision) throw new Error('重新读取的知识版本早于已保存的版本。'); if (state === 'committedAwaitingRefresh') { committedRevision = null; set('adoptedReady'); } },
    async execute<T>(write: () => Promise<MutationResult>, refresh: () => Promise<T>, invalidateOwner?: () => void): Promise<T> {
      if (state === 'writing' || state === 'committedAwaitingRefresh') throw new Error('已保存的更改尚未重新读取。');
      set('writing');
      try { committedRevision = (await write()).revision; } catch (e) { set('ready'); throw e; }
      set('committedAwaitingRefresh');
      onCommit(); invalidateOwner?.();
      try {
        const result = await refresh();
        if (get() !== 'adoptedReady') throw new Error('刷新未接纳知识基线。');
        return result;
      } catch (e) { throw new Error(`已保存，但重新读取失败；草稿保留，请重新载入：${String(e)}`); }
    },
  };
}
