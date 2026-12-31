/** Shared admission and generation guard for the startup chooser. */
export type StartupGuard = { locked: boolean; generation: number };
export async function runStartupChoice(
  guard: StartupGuard,
  effects: {
    busy: (value: boolean) => void;
    clearError: () => void;
    error: (error: unknown) => void;
    choose: () => Promise<unknown>;
    launch: (path: string) => Promise<string>;
    notice: (message: string) => void;
  },
): Promise<void> {
  if (guard.locked) return;
  guard.locked = true;
  const token = guard.generation;
  effects.busy(true); effects.clearError();
  try {
    const path = await effects.choose();
    if (token !== guard.generation || typeof path !== 'string') return;
    const message = await effects.launch(path);
    if (token === guard.generation) effects.notice(message);
  } catch (error) {
    if (token === guard.generation) effects.error(error);
  } finally {
    guard.locked = false;
    if (token === guard.generation) effects.busy(false);
  }
}
