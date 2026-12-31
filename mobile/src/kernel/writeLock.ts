// P0-T6: the single global write lock. Every write command goes through runWrite;
// a second write while one is running is rejected immediately (no queue).
import { createRun } from '../features/operationRun';
import type { KernelError } from './errors';

const lock = { current: false };
// Errors are rethrown to the caller by runWrite itself; the hooks only manage the lock.
const run = createRun(lock, { start: () => {}, reject: () => {}, error: () => {}, finish: () => {} });

export const BUSY_ERROR: Readonly<KernelError> = Object.freeze({ code: 'BUSY', message: 'Another write is still running', path: null, kind: 'busy' });

export function isWriteLocked(): boolean { return lock.current; }

export async function runWrite<T>(fn: () => Promise<T>): Promise<T> {
  const box: { result?: T; error?: unknown } = {};
  const outcome = await run(async () => {
    try { box.result = await fn(); }
    catch (error) { box.error = error; throw error; }
  });
  if (outcome === 'rejected') throw { ...BUSY_ERROR };
  if (outcome === 'failed') throw box.error;
  return box.result as T;
}
