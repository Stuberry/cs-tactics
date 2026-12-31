export type RunOutcome = 'rejected' | 'completed' | 'failed';
export type Run = (fn: () => Promise<unknown>) => Promise<RunOutcome>;

/** Acquires synchronously before invoking the callback; only the holder releases it. */
export function createRun(lock: { current: boolean }, hooks: { start: () => void; reject: () => void; error: (error: unknown) => void; finish: () => void }): Run {
  return async fn => {
    if (lock.current) { hooks.reject(); return 'rejected'; }
    lock.current = true;
    hooks.start();
    try { await fn(); return 'completed'; }
    catch (error) { hooks.error(error); return 'failed'; }
    finally { lock.current = false; hooks.finish(); }
  };
}
