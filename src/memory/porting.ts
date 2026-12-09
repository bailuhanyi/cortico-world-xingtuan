/**
 * porting.ts —— 记忆导入（v0.7.2）
 *
 * 0.7.1 能把记忆导出成 SQLite / Markdown，这一版补回程：把导出的库读回来。
 * 换机器、从备份恢复、把另一台 Coo 的记忆并过来，都靠它。
 *
 * 两条硬规矩：
 *  ① **导入的条目一律进「待审」(pending)**，不直接生效。一次几百条如果全盘接收，
 *     等于把另一台机器的判断（包括记错的）一起信了；先过一遍再点通过，才看得见每一条。
 *  ② **只读导出格式，不猜别的文件**。认两种：
 *     - sqlite：`entries(id,text,t,region,level,weight,state,imp,src,tags)`（0.7.1 导出的形状）
 *     - md：每条 `## 时间 · 会话 · 说话人` + 正文 + `- 状态：…` + `- 出处：…`
 *
 * 这个文件只做「读 + 转成 Entry」，不落盘；落盘在 world.importMemory 里
 * （那里才知道 ownerId、记忆目录、审计日志）。
 */
import { closeSync, existsSync, openSync, readFileSync, readSync, readdirSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';
import { createRequire } from 'node:module';
import { contentKeyOf, normalizeLevel, type Entry } from './store.ts';
import { scrubText } from './sanitize.ts';

const require = createRequire(import.meta.url);

/** 一次导入最多取多少条：防止手滑选了整个备份目录里的巨型库把世界卡死。 */
export const MAX_IMPORT = 5000;

export type ImportRow = {
  /** 导出文件里的原 id（只用于审计备注；导入后会重新生成 id） */
  id: string;
  text: string;
  t: string;
  region: string;
  level: string;
  weight: number;
  state: string;
  imp: number;
  src: unknown;
  tags: string[];
};

export type ImportFile = {
  ok: boolean;
  path: string;
  format: 'sqlite' | 'md' | '';
  /** 文件里一共读到多少行（含被跳过的无效行） */
  read: number;
  rows: ImportRow[];
  /** 读到但没要的行数（空正文等） */
  skipped: number;
  /** 行数超过上限、被截断时为 true */
  truncated: boolean;
  note?: string;
};

/** 有没有 node:sqlite（决定 sqlite 格式能不能导；md 不受影响）。 */
export function sqliteImportSupported(): boolean {
  try {
    loadSqlite();
    return true;
  } catch {
    return false;
  }
}

let sqliteModule: { DatabaseSync: new (file: string, opts?: Record<string, unknown>) => any } | null = null;
let sqliteError = '';

function loadSqlite(): { DatabaseSync: new (file: string, opts?: Record<string, unknown>) => any } {
  if (sqliteModule) return sqliteModule;
  try {
    const mod = require('node:sqlite') as { DatabaseSync?: new (file: string, opts?: Record<string, unknown>) => any };
    if (!mod || typeof mod.DatabaseSync !== 'function') throw new Error('这个 Node 没有 DatabaseSync');
    sqliteModule = mod;
    return mod;
  } catch (err) {
    sqliteError = (err as Error).message;
    throw err;
  }
}

/** 按扩展名 + 文件头认格式：`.sqlite/.db/.sqlite3` 或开头是 `SQLite format 3`。 */
export function detectFormat(file: string): 'sqlite' | 'md' | '' {
  const low = String(file ?? '').toLowerCase();
  if (/\.(sqlite3?|db)$/.test(low)) return 'sqlite';
  if (/\.(md|markdown|txt)$/.test(low)) return 'md';
  try {
    const fd = openSync(file, 'r');
    try {
      const buf = Buffer.alloc(16);
      const n = readSync(fd, buf, 0, 16, 0);
      if (n >= 16 && buf.toString('latin1', 0, 15) === 'SQLite format 3') return 'sqlite';
    } finally {
      closeSync(fd);
    }
  } catch {
    // 读不了就交给下面按 md 试一次，最后会如实报错
  }
  return '';
}

/**
 * 读一个导出文件。
 *
 * @param opts.max 最多取多少行（默认 MAX_IMPORT）
 */
export function readImportFile(file: string, opts: { max?: number } = {}): ImportFile {
  const path = String(file ?? '').trim();
  const max = Math.max(1, Math.min(MAX_IMPORT, Number(opts.max ?? MAX_IMPORT) || MAX_IMPORT));
  const base: ImportFile = { ok: false, path, format: '', read: 0, rows: [], skipped: 0, truncated: false };
  if (!path) return { ...base, note: '没给要导入的文件路径' };
  if (!existsSync(path)) return { ...base, note: `文件不存在：${path}` };
  let size = 0;
  try {
    size = statSync(path).size;
  } catch {
    size = 0;
  }
  if (!size) return { ...base, note: `文件是空的：${path}` };

  const format = detectFormat(path);
  if (format === 'sqlite') {
    try {
      return readSqlite(path, max);
    } catch (err) {
      return {
        ...base,
        format: 'sqlite',
        note: `这个 sqlite 读不出来：${(err as Error).message}`
          + (sqliteImportSupported() ? '' : '（这个 Node 没有 node:sqlite，可以改用 .md 导出导入）'),
      };
    }
  }
  if (format === 'md') {
    try {
      return readMarkdownFile(path, max);
    } catch (err) {
      return { ...base, format: 'md', note: `这个 md 读不出来：${(err as Error).message}` };
    }
  }
  // 不认识的扩展名：当成 md 试一次，能解析出条目就算 md（有人会把导出改名叫 .txt）
  try {
    const r = readMarkdownFile(path, max);
    if (r.ok && r.rows.length) return { ...r, note: r.note ?? '按 Markdown 导出的格式读的' };
    return { ...base, note: '认不出这个文件：只支持 0.7.1 导出的 .sqlite / .md' };
  } catch {
    return { ...base, note: '认不出这个文件：只支持 0.7.1 导出的 .sqlite / .md' };
  }
}

function readSqlite(path: string, max: number): ImportFile {
  const { DatabaseSync } = loadSqlite();
  // 只读打开：导入绝不该顺手改别人的库。老 Node 不认 readOnly 时退回普通打开（下面也只 SELECT）。
  let db: any;
  try {
    db = new DatabaseSync(path, { readOnly: true });
  } catch {
    db = new DatabaseSync(path);
  }
  try {
    const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{ name?: string }>)
      .map((r) => String(r.name ?? ''));
    if (!tables.includes('entries')) {
      return {
        ok: false,
        path,
        format: 'sqlite',
        read: 0,
        rows: [],
        skipped: 0,
        truncated: false,
        note: `这个 sqlite 里没有 entries 表（不是记忆星团 0.7.1 的导出？表：${tables.join(', ') || '空'}）`,
      };
    }
    const cols = (db.prepare('PRAGMA table_info(entries)').all() as Array<{ name?: string }>).map((c) => String(c.name ?? ''));
    if (!cols.includes('text')) {
      return {
        ok: false,
        path,
        format: 'sqlite',
        read: 0,
        rows: [],
        skipped: 0,
        truncated: false,
        note: 'entries 表里没有 text 列，导不了',
      };
    }
    const order = cols.includes('t') ? ' ORDER BY t ASC' : '';
    const raw = db.prepare(`SELECT * FROM entries${order}`).all() as Array<Record<string, unknown>>;
    const rows: ImportRow[] = [];
    let skipped = 0;
    for (const r of raw) {
      if (rows.length >= max) break;
      const text = String(r.text ?? '').trim();
      if (!text) {
        skipped += 1;
        continue;
      }
      rows.push({
        id: String(r.id ?? ''),
        text,
        t: String(r.t ?? ''),
        region: String(r.region ?? ''),
        level: String(r.level ?? 'normal'),
        weight: Number(r.weight ?? 0) || 0,
        state: String(r.state ?? 'active'),
        imp: Number(r.imp ?? 0) || 0,
        src: r.src,
        tags: splitTags(r.tags),
      });
    }
    return {
      ok: true,
      path,
      format: 'sqlite',
      read: raw.length,
      rows,
      skipped,
      truncated: raw.length > rows.length + skipped,
    };
  } finally {
    try {
      db.close();
    } catch {
      // 已关就算了
    }
  }
}

function readMarkdownFile(path: string, max: number): ImportFile {
  const text = readFileSync(path, 'utf8');
  const r = parseMarkdownExport(text, max);
  return {
    ok: true,
    path,
    format: 'md',
    read: r.read,
    rows: r.rows,
    skipped: r.skipped,
    truncated: r.truncated,
    note: r.rows.length ? undefined : '这个文件里没找到 0.7.1 导出的记忆条目（每条要以 `## 时间 · 会话 · 说话人` 开头）',
  };
}

/**
 * 解析 0.7.1 的 Markdown 导出。
 *
 * 形状（world.exportMemory 写出来的）：
 * ```
 * ## 2026-10-30T12:00 · 私聊（100000001） · 主人
 *
 * 我养了一只叫煤球的猫
 *
 * - 状态：active · rev 1 · 权重 2.40 · 等级 normal
 * - 出处：2026-10-30/私聊.md:12 · msg 1700
 * ```
 * 正文可以有多段；只有 `- 状态：` / `- 出处：` 这两行算元数据。
 */
export function parseMarkdownExport(text: string, max = MAX_IMPORT): { read: number; rows: ImportRow[]; skipped: number; truncated: boolean } {
  const lines = String(text ?? '').split(/\r?\n/);
  const rows: ImportRow[] = [];
  let read = 0;
  let skipped = 0;
  let cur: { t: string; chat: string; speaker: string; body: string[]; state: string; file: string; line: number; msgId: string } | null = null;

  const flush = (): void => {
    if (!cur) return;
    const c = cur;
    cur = null;
    read += 1;
    const body = trimBlank(c.body).join('\n').trim();
    if (!body) {
      skipped += 1;
      return;
    }
    if (rows.length >= max) return;
    rows.push({
      id: '',
      text: body,
      t: c.t,
      region: '',
      level: '',
      weight: 0,
      state: c.state || 'active',
      imp: 0,
      src: { file: c.file, line: c.line, speaker: c.speaker, chat: c.chat, ...(c.msgId ? { msgId: c.msgId } : {}) },
      tags: [],
    });
  };

  for (const rawLine of lines) {
    const line = rawLine.replace(/\s+$/, '');
    if (line.startsWith('## ')) {
      flush();
      const head = line.slice(3).trim();
      const p1 = head.indexOf(' · ');
      const p2 = head.lastIndexOf(' · ');
      let t = head;
      let chat = '';
      let speaker = '';
      if (p1 >= 0 && p1 !== p2) {
        t = head.slice(0, p1);
        chat = head.slice(p1 + 3, p2);
        speaker = head.slice(p2 + 3);
      } else if (p1 >= 0) {
        t = head.slice(0, p1);
        chat = head.slice(p1 + 3);
      }
      cur = { t, chat, speaker, body: [], state: '', file: '', line: 0, msgId: '' };
      continue;
    }
    if (!cur) continue;
    if (line.startsWith('- 状态：') || line.startsWith('- 状态:')) {
      const rest = line.replace(/^- 状态[:：]\s*/, '');
      cur.state = rest.split(' · ')[0].trim();
      continue;
    }
    if (line.startsWith('- 出处：') || line.startsWith('- 出处:')) {
      const rest = line.replace(/^- 出处[:：]\s*/, '');
      const m = /^(.*):(\d+)(?:\s*·\s*msg\s*(\S+))?$/.exec(rest.trim());
      if (m) {
        cur.file = m[1];
        cur.line = Number(m[2]) || 0;
        cur.msgId = m[3] ?? '';
      } else {
        cur.file = rest.trim();
      }
      continue;
    }
    cur.body.push(line);
  }
  flush();
  return { read, rows, skipped, truncated: read > rows.length + skipped };
}

/** 行转 Entry（v0.7.2）。id 按「时间 + 正文」重新生成，导入不会跟本机现有 id 撞。 */
export function rowsToEntries(rows: readonly ImportRow[], opts: { source?: string; max?: number } = {}): { entries: Entry[]; skipped: number } {
  const max = Math.max(1, Math.min(MAX_IMPORT, Number(opts.max ?? MAX_IMPORT) || MAX_IMPORT));
  const source = String(opts.source ?? '').trim();
  const out: Entry[] = [];
  let skipped = 0;
  for (const r of rows) {
    if (out.length >= max) break;
    const text = scrubText(String(r.text ?? '').trim());
    if (!text) {
      skipped += 1;
      continue;
    }
    // 一条记忆长成万字多半是导出串了（正文里混进别的文件），别把整库拖大
    if (text.length > 4000) {
      skipped += 1;
      continue;
    }
    const t = String(r.t ?? '').trim();
    const weight = Number(r.weight);
    const entry: Entry = {
      id: `imp_${contentKeyOf(t, text)}`,
      text,
      t,
      region: String(r.region ?? '').trim(),
      tags: Array.isArray(r.tags) ? r.tags.map((x) => String(x).trim()).filter(Boolean).slice(0, 12) : [],
      level: normalizeLevel(r.level as never),
      weight: Number.isFinite(weight) && weight > 0 ? weight : 1.5,
      valence: 0,
      hits: 0,
      lastHitAt: '',
      src: srcOf(r.src),
      // 状态由 appendEntries 的 opts.state 统一打 pending；这里也写一份，坏路径下不至于变成 active
      state: 'pending',
      rev: 1,
      reviewNote: `导入${source ? `自 ${source}` : ''}${r.state && r.state !== 'active' ? `（原状态 ${r.state}）` : ''}`,
    };
    out.push(entry);
  }
  return { entries: out, skipped };
}

/** 导出里的 src 可能是 JSON 字符串（sqlite）或对象（md 解析出来的）。坏的给空指针，不编。 */
function srcOf(v: unknown): Entry['src'] {
  let o: unknown = v;
  if (typeof v === 'string' && v.trim()) {
    try {
      o = JSON.parse(v);
    } catch {
      o = null;
    }
  }
  if (!o || typeof o !== 'object') return { file: '', line: 0, speaker: '', chat: '' };
  const r = o as Record<string, unknown>;
  const out: Entry['src'] = {
    file: String(r.file ?? ''),
    line: Number(r.line) || 0,
    speaker: String(r.speaker ?? ''),
    chat: String(r.chat ?? ''),
  };
  if (r.speakerId) out.speakerId = String(r.speakerId);
  if (r.msgId) out.msgId = String(r.msgId);
  return out;
}

/** tags 在 sqlite 里是逗号串、在 md 里没有；数组也认（以后格式变了不至于炸）。 */
function splitTags(v: unknown): string[] {
  if (Array.isArray(v)) return v.map((x) => String(x).trim()).filter(Boolean);
  return String(v ?? '')
    .split(',')
    .map((x) => x.trim())
    .filter(Boolean);
}

function trimBlank(lines: string[]): string[] {
  let a = 0;
  let b = lines.length;
  while (a < b && !lines[a].trim()) a += 1;
  while (b > a && !lines[b - 1].trim()) b -= 1;
  return lines.slice(a, b);
}

/** 文件名给审计备注用（`记忆-2026-10-31.sqlite`）。 */
export function importSourceName(file: string): string {
  try {
    return basename(file);
  } catch {
    return String(file ?? '');
  }
}

/**
 * 没给路径时，挑 `<记忆目录>/exports` 里最新的一个 sqlite/md。
 * 这样「刚导出完」的下一步可以说一句 `xingtuan_review action=import` 就吃回来。
 */
export function latestExportFile(exportsDir: string): string {
  const dir = String(exportsDir ?? '').trim();
  if (!dir || !existsSync(dir)) return '';
  let best = '';
  let bestAt = 0;
  try {
    for (const name of readdirSync(dir)) {
      if (!/\.(sqlite3?|db|md|markdown)$/i.test(name)) continue;
      const full = join(dir, name);
      let at = 0;
      try {
        at = statSync(full).mtimeMs;
      } catch {
        continue;
      }
      if (at > bestAt) {
        bestAt = at;
        best = full;
      }
    }
  } catch {
    return '';
  }
  return best;
}
