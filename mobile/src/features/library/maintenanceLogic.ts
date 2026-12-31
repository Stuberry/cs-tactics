// W6-B (P6-T2 素材 / 备份与恢复 / 导入旧数据) pure logic. No React (G-20).
import type { PreviewDiagnostic } from '../../../src-tauri/bindings/PreviewDiagnostic';
import type { PreviewDiagnosticSeverity } from '../../../src-tauri/bindings/PreviewDiagnosticSeverity';
import type { PreviewResult } from '../../../src-tauri/bindings/PreviewResult';
import type { ExecuteLegacyResult } from '../../../src-tauri/bindings/ExecuteLegacyResult';
import type { MediaRef } from '../../../src-tauri/bindings/MediaRef';
import type { LibraryInfo } from '../../../src-tauri/bindings/LibraryInfo';

export function formatBytes(n: number): string {
  if (!Number.isFinite(n) || n < 0) return '';
  if (n < 1024) return `${n} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let v = n / 1024, i = 0;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
  return `${v >= 100 ? Math.round(v) : v.toFixed(1)} ${units[i]}`;
}
export const totalBytes = (m: readonly MediaRef[]) => m.reduce((s, x) => s + x.bytes, 0);

/** Host paths keep the host's separator; a fake:// or POSIX parent gets '/'. */
export function joinPath(parent: string, name: string): string {
  const sep = /\\/.test(parent) && !parent.includes('/') ? '\\' : '/';
  return parent.replace(/[\\/]+$/, '') + sep + name.trim();
}
/** Same rules the host enforces (runtime.rs restore_to_new_library), checked early for a clear message. */
export function validFolderName(name: string): boolean {
  const n = name;
  if (!n || n === '.' || n === '..' || /[ .]$/.test(n) || /[\u0000-\u001f/\\:*?"<>|]/.test(n)) return false;
  const stem = (n.split('.')[0] ?? '').toUpperCase();
  return !(['CON', 'PRN', 'AUX', 'NUL'].includes(stem) || /^(COM|LPT)[1-9]$/.test(stem));
}
export const backupFolderName = (backupPath: string) => (backupPath.split(/[\\/]/).pop() ?? '').replace(/\.[^.]*$/, '').trim() || '恢复的资料库';
export function backupFileName(now: Date) {
  const date = `${now.getFullYear()}${[now.getMonth() + 1, now.getDate()].map(n => String(n).padStart(2, '0')).join('')}`;
  const time = [now.getHours(), now.getMinutes(), now.getSeconds()].map(n => String(n).padStart(2, '0')).join('');
  const milliseconds = String(now.getMilliseconds()).padStart(3, '0');
  return `cs-tactics备份-${date}-${time}-${milliseconds}.cs2backup`;
}

// ---- 素材: availability ----
export type CleanupGate = { ok: true } | { ok: false; reason: 'oldFormat' | 'other' };
export const cleanupGate = (info: LibraryInfo | null): CleanupGate =>
  (info?.cleanup.available ? { ok: true } : { ok: false, reason: info?.version === 1 ? 'oldFormat' : 'other' });

// ---- 导入旧数据: the v5 import step machine ----
export const IMPORT_STEPS = ['source', 'preview', 'diagnose', 'confirm', 'execute', 'done'] as const;
export type ImportStep = typeof IMPORT_STEPS[number];
export type ImportState =
  | { step: 'source'; source: string | null }
  | { step: 'preview' | 'diagnose'; source: string; preview: PreviewResult }
  | { step: 'confirm'; source: string; preview: PreviewResult; parent: string | null; name: string; closed: boolean }
  | { step: 'execute'; source: string; preview: PreviewResult; target: string }
  | { step: 'failed'; source: string; target: string }
  | { step: 'done'; preview: PreviewResult; result: ExecuteLegacyResult };
export const stepIndex = (s: ImportState['step']) => (s === 'failed' ? IMPORT_STEPS.indexOf('execute') : IMPORT_STEPS.indexOf(s));
/** Every kernel diagnostic blocks execution (legacy_review: a preview with diagnostics never yields an executable plan). */
export const canContinue = (p: PreviewResult) => p.diagnostics.length === 0;
export function canExecute(s: ImportState): boolean {
  return s.step === 'confirm' && canContinue(s.preview) && !!s.parent && validFolderName(s.name) && s.closed;
}
/** H-4: grouped by `severity ?? 'blocking'` (severity order, then larger groups first), then by problem code. */
export type DiagnosticGroup = { severity: PreviewDiagnosticSeverity; code: string; items: PreviewDiagnostic[] };
const SEVERITY_ORDER: readonly PreviewDiagnosticSeverity[] = ['blocking'];
export const severityOf = (d: PreviewDiagnostic): PreviewDiagnosticSeverity => d.severity ?? 'blocking';
export function groupDiagnostics(ds: readonly PreviewDiagnostic[]): DiagnosticGroup[] {
  const by = new Map<string, DiagnosticGroup>();
  for (const d of ds) {
    const severity = severityOf(d), key = `${severity}\u0000${d.code}`;
    const g = by.get(key) ?? { severity, code: d.code, items: [] };
    g.items.push(d); by.set(key, g);
  }
  const rank = (s: PreviewDiagnosticSeverity) => { const i = SEVERITY_ORDER.indexOf(s); return i < 0 ? SEVERITY_ORDER.length : i; };
  return [...by.values()].sort((a, b) => rank(a.severity) - rank(b.severity) || b.items.length - a.items.length || (a.code < b.code ? -1 : 1));
}
export type CountKey = 'maps' | 'lineups' | 'points' | 'groups' | 'tags';
export const COUNT_KEYS: readonly CountKey[] = ['maps', 'lineups', 'points', 'groups', 'tags'];
/** Completion page: old (preview) vs new (executed) counts; `same` flags any difference. */
/** Images in the old data: source entries that map to a media file. */
export const imageCount = (p: PreviewResult) => p.entries.filter(e => !e.directory && !!e.targetExt).length;
export const countTable =(p: PreviewResult, r: ExecuteLegacyResult) => COUNT_KEYS.map(k => ({ key: k, before: p[k], after: r[k], same: p[k] === r[k] }));
