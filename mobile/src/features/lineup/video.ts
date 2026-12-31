// 03 P3-T10 video link helpers (ported from v1 `videoPlatform` / `withStart`). Pure; no React (G-20).
export type VideoPlatform = 'bilibili' | 'youtube' | 'douyin' | 'huya' | 'douyu' | 'link';

/** Display-only platform, by domain. */
export function videoPlatform(url: string | null | undefined): VideoPlatform {
  const u = (url ?? '').toLowerCase();
  if (u.includes('bilibili.com') || u.includes('b23.tv')) return 'bilibili';
  if (u.includes('youtube.com') || u.includes('youtu.be')) return 'youtube';
  if (u.includes('douyin.com')) return 'douyin';
  if (u.includes('huya.com')) return 'huya';
  if (u.includes('douyu.com')) return 'douyu';
  return 'link';
}

/** YouTube's share form: 1h2m3s / 2m30s / 5s. */
export function hmsCompact(total: number): string {
  const t = Math.max(0, Math.floor(total));
  const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), s = t % 60;
  return h > 0 ? `${h}h${m}m${s}s` : m > 0 ? `${m}m${s}s` : `${s}s`;
}

/** Link with the start time: YouTube `t=1h2m3s`, everyone else `t=<seconds>`; zero clears the time; a missing override preserves embedded times; other params kept. */
export function withStart(url: string, start: number | null | undefined): string {
  let u: URL;
  try { u = new URL(url); } catch { return url; }
  if (start == null || !Number.isFinite(start)) return url;
  if (parseTimeParam(u.searchParams.get('start') ?? '') !== null) u.searchParams.delete('start');
  if (start <= 0) u.searchParams.delete('t');
  else u.searchParams.set('t', videoPlatform(url) === 'youtube' ? hmsCompact(start) : String(Math.floor(start)));
  return u.toString();
}

/** Seconds -> m:ss or h:mm:ss (P2-T5 part 8). */
export function formatClock(sec: number | null | undefined): string {
  if (sec == null || !Number.isFinite(sec) || sec < 0) return '';
  const t = Math.floor(sec), h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), s = t % 60;
  const p = (n: number) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${p(m)}:${p(s)}` : `${m}:${p(s)}`;
}

/** Last path segment of a local file (either separator). */
export const fileName = (path: string) => path.split(/[\\/]/).filter(Boolean).pop() ?? path;

/**
 * P3-T10 time input -> seconds. `75`, `1:15`, `0:01:15`; 4+ digits = minutes + last two as seconds (`1215` -> 735),
 * 3 digits likewise (`215` -> 135), 1–2 digits = seconds. Empty -> null; anything else -> NaN.
 */
export function parseClock(input: string): number | null {
  const s = input.trim();
  if (!s) return null;
  if (/^\d+$/.test(s)) {
    if (s.length <= 2) return Number(s);
    const sec = Number(s.slice(-2)), min = Number(s.slice(0, -2));
    return sec >= 60 ? NaN : min * 60 + sec;
  }
  const m = /^(\d+):(\d{1,2})(?::(\d{1,2}))?$/.exec(s);
  if (!m) return NaN;
  const parts = [m[1], m[2], m[3]].filter((x): x is string => x !== undefined).map(Number);
  if (parts.slice(1).some(p => p >= 60)) return NaN;
  return parts.length === 3 ? parts[0]! * 3600 + parts[1]! * 60 + parts[2]! : parts[0]! * 60 + parts[1]!;
}

export function isHttpUrl(url: string): boolean {
  try { const u = new URL(url.trim()); return (u.protocol === 'http:' || u.protocol === 'https:') && !!u.hostname; } catch { return false; }
}

/** `90`, `90s`, `1h2m3s`, `2m30s` -> seconds; otherwise null. */
export function parseTimeParam(v: string): number | null {
  const s = v.trim().toLowerCase();
  // Bilibili shares decimal seconds, e.g. t=94.0. The library stores whole seconds.
  if (/^\d+(?:\.\d+)?s?$/.test(s)) {
    const seconds = Math.floor(Number(s.replace(/s$/, '')));
    return Number.isSafeInteger(seconds) ? seconds : null;
  }
  const m = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/.exec(s);
  if (!m || !s || (!m[1] && !m[2] && !m[3])) return null;
  const seconds = Number(m[1] ?? 0) * 3600 + Number(m[2] ?? 0) * 60 + Number(m[3] ?? 0);
  return Number.isSafeInteger(seconds) ? seconds : null;
}

/** Pasted link: reads `t` / `start`, removes that parameter, keeps the others. */
export function extractStart(url: string): { url: string; start: number | null } {
  let u: URL;
  try { u = new URL(url.trim()); } catch { return { url, start: null }; }
  for (const name of ['t', 'start']) {
    const raw = u.searchParams.get(name);
    if (raw === null) continue;
    const start = parseTimeParam(raw);
    if (start === null) continue;
    u.searchParams.delete(name);
    const alias = name === 't' ? 'start' : 't';
    if (parseTimeParam(u.searchParams.get(alias) ?? '') !== null) u.searchParams.delete(alias);
    return { url: u.toString(), start };
  }
  return { url: u.toString(), start: null };
}

export type VideoIssue = 'badUrl' | 'badTime' | 'endBeforeStart';
/** Validation the editor blocks saving on. */
export function videoIssues(v: { kind: 'url' | 'local'; url?: string; start: number | null; end: number | null }): VideoIssue[] {
  const out: VideoIssue[] = [];
  if (v.kind === 'url' && v.url && !isHttpUrl(v.url)) out.push('badUrl');
  if ([v.start, v.end].some(n => n !== null && (!Number.isFinite(n) || n < 0))) out.push('badTime');
  else if (v.start !== null && v.end !== null && v.end <= v.start) out.push('endBeforeStart');
  return out;
}
