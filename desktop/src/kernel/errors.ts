// P0-T6: normalises any thrown value into a KernelError with a UI classification.
// `message` is the internal (English) description; UI shows it only under "details".

export type KernelErrorKind =
  | 'conflict' | 'invalid' | 'missing' | 'inUse' | 'media' | 'protected'
  | 'tooLarge' | 'video' | 'busy' | 'fatal';

export type KernelError = { code: string; message: string; path: string | null; kind: KernelErrorKind };

const KINDS: Record<string, KernelErrorKind> = {
  CONFLICT: 'conflict', STALE_PREVIEW: 'conflict',
  INVALID_INPUT: 'invalid', CROSS_MAP: 'invalid', CYCLE: 'invalid', DUPLICATE_ID: 'invalid',
  NOT_FOUND: 'missing',
  IN_USE: 'inUse',
  MEDIA: 'media',
  PROTECTED_LIBRARY_REQUIRED: 'protected',
  GROUP_VIEW_TOO_LARGE: 'tooLarge',
  OPEN_VIDEO: 'video',
  // Front-end only: the global write lock rejected a second write (writeLock.ts).
  BUSY: 'busy',
  // STORAGE, INTERNAL, NO_LIBRARY, HOST_CONFIG, UNSUPPORTED and anything unknown fall through to 'fatal'.
};

export function kindOf(code: string): KernelErrorKind {
  return Object.prototype.hasOwnProperty.call(KINDS, code) ? KINDS[code] : 'fatal';
}

function text(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

export function toKernelError(value: unknown): KernelError {
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const code = text(record.code)?.trim() || 'INTERNAL';
    const message = text(record.message) ?? (value instanceof Error ? value.message : safeJson(value));
    const path = text(record.path);
    return { code, message, path, kind: kindOf(code) };
  }
  if (typeof value === 'string') return { code: 'INTERNAL', message: value, path: null, kind: 'fatal' };
  return { code: 'INTERNAL', message: value === undefined ? 'Unknown error' : String(value), path: null, kind: 'fatal' };
}

export function isKernelErrorCode(value: unknown, code: string): boolean {
  return toKernelError(value).code === code;
}

function safeJson(value: unknown): string {
  try { return JSON.stringify(value) ?? String(value); } catch { return String(value); }
}
