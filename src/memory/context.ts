/**
 * context.ts —— 给召回结果「补线」：时间、说话人、前后各一句。
 *
 * 为什么要它：实战里最常被问的是「昨天谁问的附伤机制」这类**要线和人**的问题，
 * 而条目本身只有 `正文 + file:line`，她拿到后得自己 read_file 到那一行附近再拼。
 * 记忆 md 的每行本来就带时间和说话人（`- 11:55:46 **昵称**：「引用…」正文`），
 * 所以只要把 src.file/src.line 附近几行读出来解析，就能零成本给到「线」。
 *
 * 成本：单文件首次读 + mtime 缓存（最多 40 个文件），命中后每次只解析 3 行。
 */
import { readFileSync, realpathSync, statSync } from 'node:fs';
import { isAbsolute, relative, resolve, sep, win32 } from 'node:path';

export type CtxLine = { t: string; speaker: string; text: string; line: number; speakerId?: string; msgId?: string };

const MAX_CACHE = 40;
const cache = new Map<string, { mtime: number; ctime: number; size: number; lines: string[] }>();

export function resolveRealPath(p: string): string {
  const real = (realpathSync.native ?? realpathSync)(p);
  return process.platform === 'win32' && /^\\\\\?\\[A-Za-z]:/.test(real) ? real.slice(4) : real;
}

function archiveFileWithin(memoryDir: string, file: string): string | null {
  if (!memoryDir || !file || file.includes('\u0000') || file.includes(':') || isAbsolute(file) || win32.isAbsolute(file)
    || file.split(/[\\/]+/).includes('..')) return null;
  try {
    const root = resolveRealPath(resolve(memoryDir));
    const target = resolveRealPath(resolve(root, file));
    const distance = relative(root, target);
    if (!distance || distance === '..' || distance.startsWith(`..${sep}`) || isAbsolute(distance)) return null;
    return target;
  } catch {
    return null;
  }
}

function readLines(file: string): string[] | null {
  try {
    const st = statSync(file);
    if (!st.isFile()) return null;
    const c = cache.get(file);
    if (c && c.mtime === st.mtimeMs && c.ctime === st.ctimeMs && c.size === st.size) return c.lines;
    const lines = readFileSync(file, 'utf8').split(/\r?\n/);
    if (cache.size >= MAX_CACHE) {
      const oldest = cache.keys().next().value;
      if (oldest !== undefined) cache.delete(oldest);
    }
    cache.set(file, { mtime: st.mtimeMs, ctime: st.ctimeMs, size: st.size, lines });
    return lines;
  } catch {
    return null;
  }
}

/**
 * 解析记忆 md 的一行。退而求其次也认「正文里带时间戳」的旧格式。
 * 认不出（标题、空行、分隔线）返回 null。
 */
export function parseMdLine(raw: string, line: number): CtxLine | null {
  const s = String(raw ?? '').replace(/^\s*[-*+]\s*/, '').trim();
  if (!s || s.startsWith('#')) return null;
  const m = /^(\d{1,2}:\d{2}(?::\d{2})?)\s*\*\*([^*]+?)\*\*(?:\(QQ:(\d+)\))?\s*[：:]\s*([\s\S]*)$/.exec(s);
  if (m) {
    const message = /^[：:]*\s*#(-?\d+)\s*/.exec(m[4]);
    const text = m[4].slice(message?.[0].length ?? 0).replace(/\s+/g, ' ').trim();
    if (!text) return null;
    return { t: m[1], speaker: m[2].trim(), text, line, ...(m[3] ? { speakerId: m[3] } : {}), ...(message ? { msgId: message[1] } : {}) };
  }
  const note = /^(\d{1,2}:\d{2}(?::\d{2})?)\s+(?!\*\*)([\s\S]+)$/.exec(s);
  if (!note) return null;
  const text = note[2].replace(/\s+/g, ' ').trim();
  return text ? { t: note[1], speaker: '', text, line } : null;
}

export type CtxAround = { at?: CtxLine; before: CtxLine[]; after: CtxLine[] };

/**
 * 读 src 指向的那一行及其前后各 N 行（默认 1/1）。
 * 读不到文件/行号越界时返回空壳，不抛错。
 */
export function readContext(
  memoryDir: string,
  src: { file?: string; line?: number } | undefined,
  opts?: { before?: number; after?: number },
): CtxAround {
  const out: CtxAround = { before: [], after: [] };
  const file = String(src?.file ?? '');
  const line = Number(src?.line ?? 0);
  if (!Number.isSafeInteger(line) || line < 1) return out;
  const target = archiveFileWithin(memoryDir, file);
  if (!target) return out;
  const lines = readLines(target);
  if (!lines || line > lines.length) return out;

  const at = parseMdLine(lines[line - 1], line);
  if (at) out.at = at;

  const wantBefore = Math.max(0, Math.min(3, opts?.before ?? 1));
  const wantAfter = Math.max(0, Math.min(3, opts?.after ?? 1));
  for (let i = line - 2, n = 0; i >= 0 && n < wantBefore; i--) {
    const c = parseMdLine(lines[i], i + 1);
    if (c) {
      out.before.unshift(c);
      n++;
    }
  }
  for (let i = line, n = 0; i < lines.length && n < wantAfter; i++) {
    const c = parseMdLine(lines[i], i + 1);
    if (c) {
      out.after.push(c);
      n++;
    }
  }
  return out;
}

/** 把 ISO 时间缩成 `MM-DD HH:mm`（本地时区），失败返回原串前 16 字符。 */
export function shortWhen(iso: string | undefined): string {
  const s = String(iso ?? '').trim();
  if (!s) return '';
  const ts = Date.parse(s);
  if (!Number.isFinite(ts)) return s.slice(0, 16).replace('T', ' ');
  const d = new Date(ts);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

export function relativeWhen(iso: string | undefined, nowMs = Date.now()): string {
  const ts = Date.parse(String(iso ?? '').trim());
  const now = new Date(nowMs);
  const absolute = shortWhen(iso);
  if (!Number.isFinite(ts) || !Number.isFinite(now.getTime())) return absolute;
  if (ts > nowMs + 60_000) return `未来 ${absolute}`;
  const dayNumber = (date: Date) => new Date(0).setUTCFullYear(date.getFullYear(), date.getMonth(), date.getDate()) / 86_400_000;
  const dayDiff = dayNumber(now) - dayNumber(new Date(ts));
  const diffMin = Math.floor((nowMs - ts) / 60_000);
  const clock = absolute.slice(-5);
  if (dayDiff === 0) {
    if (diffMin === 0) return '刚刚';
    if (diffMin > 0 && diffMin < 60) return `${diffMin}分钟前`;
    return `今天 ${clock}`;
  }
  if (dayDiff === 1) return `昨天 ${clock}`;
  if (dayDiff === 2) return `前天 ${clock}`;
  return dayDiff > 2 ? `${dayDiff}天前 (${absolute})` : absolute;
}
