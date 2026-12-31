// P6-T3 / F-6 startup actions on top of features/startupChooser.ts (shared admission + generation guard). No React.
// Create / restore use the H-3 host commands (docs/kernel-startup-library-h3.md); they need no open library.
import type { Kernel } from '../../kernel/client';
import { toKernelError } from '../../kernel/errors';
import { runStartupChoice, type StartupGuard } from '../startupChooser';
import { zhStartup as t } from '../../text/zhLibrary';

export type StartupEffects = {
  busy: (b: boolean) => void; clearError: () => void; error: (message: string) => void; notice: (message: string) => void;
  /** A finished library that the host failed to open: the page offers "打开它" for this path. null clears it. */
  openable?: (path: string | null) => void;
};
export type StartupAction = 'open' | 'create' | 'restore';
type Launch = { targetPath: string; launchStatus: string; launchError: string | null; warning?: string | null };
export type StartupOutcome = { notice: string; openable: string | null };

/** Success mapping for create / restore. `failed` still means the library is complete (H-3): never "restore failed". */
export function startupOutcome(action: 'create' | 'restore', r: Launch): StartupOutcome {
  if (r.launchStatus === 'failed') return { notice: action === 'create' ? t.createdNotOpened(r.targetPath) : t.restoredNotOpened(r.targetPath), openable: r.targetPath };
  const base = action === 'create' ? t.created(r.targetPath) : t.restored(r.targetPath);
  return { notice: r.warning ? `${base}\n${t.restoredWarning(r.warning)}` : base, openable: null };
}
const launchMessage = (r: Launch) => (r.launchStatus === 'failed' ? t.launchFailed(r.launchError ?? '') : t.requested);

/** Error mapping: Chinese only, never raw codes. Overwrite is never offered. */
export function startupErrorMessage(e: unknown): string {
  const err = toKernelError(e);
  if (err.message === 'NO_PICKER') return t.noPicker;
  switch (err.code) {
    case 'RESTORE_TARGET_EXISTS': return t.targetExists;
    case 'RESTORE_INCOMPLETE': return t.incomplete(err.path ?? '');
    case 'RESTORE_INVALID_INPUT': return t.invalidInput;
    case 'STORAGE': return t.storage;
    case 'BACKUP': return t.backupUnreadable;
    default: return t.failed;
  }
}
/** null from a host picker means "no native picker here"; '' / [] means cancelled. */
const folder = async (k: Kernel) => { const p = await k.chooseFolder(); if (p === null) throw { code: 'UNSUPPORTED', message: 'NO_PICKER' }; return p || null; };

export function runStartupAction(kernel: Kernel, guard: StartupGuard, action: StartupAction, remember: boolean, fx: StartupEffects): Promise<void> {
  const effects = {
    busy: fx.busy, notice: fx.notice, error: (e: unknown) => fx.error(startupErrorMessage(e)),
    clearError: () => { fx.clearError(); fx.openable?.(null); },
  };
  const done = (o: StartupOutcome) => { fx.openable?.(o.openable); return o.notice; };
  if (action === 'open') {
    return runStartupChoice(guard, { ...effects, choose: () => folder(kernel),
      launch: async path => launchMessage(await kernel.chooseStartupLibrary({ path, remember })) });
  }
  if (action === 'create') {
    return runStartupChoice(guard, { ...effects, choose: () => folder(kernel),
      launch: async targetPath => done(startupOutcome('create', await kernel.createStartupLibrary({ targetPath, remember }))) });
  }
  return runStartupChoice(guard, { ...effects,
    choose: async () => {
      const files = await kernel.chooseFiles('backup', false);
      if (files === null) throw { code: 'UNSUPPORTED', message: 'NO_PICKER' };
      return files[0] ?? null;
    },
    launch: async backupPath => {
      const targetPath = await folder(kernel);
      if (!targetPath) return '';
      return done(startupOutcome('restore', await kernel.restoreStartupLibrary({ backupPath, targetPath, remember })));
    } });
}

/** "打开它" after launchStatus 'failed': reopen the finished library through the existing startup open command. */
export function reopenStartupLibrary(kernel: Kernel, guard: StartupGuard, path: string, remember: boolean, fx: StartupEffects): Promise<void> {
  return runStartupChoice(guard, {
    busy: fx.busy, notice: fx.notice, error: (e: unknown) => fx.error(startupErrorMessage(e)),
    clearError: () => { fx.clearError(); fx.openable?.(null); },
    choose: async () => path,
    launch: async p => {
      const r = await kernel.chooseStartupLibrary({ path: p, remember });
      if (r.launchStatus === 'failed') fx.openable?.(p);
      return launchMessage(r);
    },
  });
}
