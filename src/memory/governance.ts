/**
 * governance.ts —— 记忆的「出处存档」（v0.7.0）
 *
 * 为什么要有这一层：entries.jsonl 里每条命题都带 `src{file,line,msgId}`，但那是**指针**——
 * 归档 md 会被重写、插行、轮转，行号一漂，「出处」就指到别人说的话上；磁盘上的 md 也可能
 * 被清理掉。指针不可靠，原文才可靠。
 *
 * 这一层只做一件事：把归档里的原始流水行**另存一份**（按 会话 + 消息 id + 内容 去重），
 * 并把每条命题钉到它引用的那几行上（entry_src）。检索仍然只读 entries.jsonl ——
 * 这层不参与召回，所以不会动任何召回成绩。
 *
 * 设计取自 Cortico Memory Companion 的「原文留存 + 证据页 + 审计」，
 * 代码是照着这套库自己的形状重写的（命题级、jsonl 主库、零依赖），没有搬它的 SQLite 事件模型。
 *
 * 存储：`<记忆目录>/governance.db`（node:sqlite，Node ≥22.13 免 flag；Coo 内置 Node 24）。
 * 拿不到 node:sqlite 时 `openGovernance` 返回 null，调用方静默降级 —— 世界照常跑。
 */

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { dirname } from 'node:path';
import { createRequire } from 'node:module';
import { parseFlowLines } from './extract.ts';
import type { Entry } from './store.ts';
import type { SourceMeta } from './source.ts';

export type RawRow = {
  id: number;
  chat: string;
  speaker: string;
  speakerId: string;
  msgId: string;
  /** 归档里的时间（HH:MM:SS），拼上 day 才是完整时刻 */
  at: string;
  day: string;
  /** 归档 md 里的行号（1 起）；只作兜底定位，不保证永远准 */
  line: number;
  text: string;
  source?: SourceMeta;
};

export type Evidence = {
  ok: boolean;
  /** true = 来自 governance.db 的存档副本（md 被改写也还在）；false = 只能读归档本身的指针 */
  durable: boolean;
  items: RawRow[];
  note?: string;
  sourceRawId?: number;
};

export type GovStats = {
  /** 存档里有多少行原文 */
  rows: number;
  /** 有多少条记忆被钉到了原文上 */
  linked: number;
  /** 覆盖多少个会话 */
  chats: number;
  /** 存档正文总字数 */
  chars: number;
};

export type IndexResult = { inserted: number; linked: number; lines: number };

export type GovOptions = {
  readOnly?: boolean;
  /** 存档保留多少天（按归档日期）；0 = 不清理 */
  keepDays?: number;
  /** 存档最多多少行（软上限，先删最老且没被条目引用的）；0 = 不限 */
  maxRows?: number;
};

const require = createRequire(import.meta.url);

let sqliteModule: { DatabaseSync: new (file: string) => unknown } | null = null;
let sqliteError = '';

/** node:sqlite 能不能用（Node ≥22.13 / 24 免 flag；更老的版本会抛）。 */
export function governanceSupported(): boolean {
  try {
    loadSqlite();
    return true;
  } catch {
    return false;
  }
}

/** 最近一次探测失败的原因（面板/工具里如实说，别假装有存档）。 */
export function governanceError(): string {
  return sqliteError;
}

function loadSqlite(): { DatabaseSync: new (file: string, options?: { readOnly?: boolean }) => any } {
  if (sqliteModule) return sqliteModule as { DatabaseSync: new (file: string, options?: { readOnly?: boolean }) => any };
  try {
    const mod = require('node:sqlite') as { DatabaseSync?: new (file: string) => any };
    if (!mod || typeof mod.DatabaseSync !== 'function') throw new Error('这个 Node 没有 DatabaseSync');
    sqliteModule = mod as { DatabaseSync: new (file: string) => any };
    return sqliteModule as { DatabaseSync: new (file: string) => any };
  } catch (err) {
    sqliteError = (err as Error).message;
    throw err;
  }
}

/** 一行原文的指纹：会话 + 消息 id（没有就用行号与时间）+ 时间 + 正文。 */
function rawHash(chat: string, msgId: string, at: string, line: number, text: string): string {
  return createHash('sha1')
    .update([chat, msgId || `L${line}`, at || '', text || ''].join('\u0000'))
    .digest('hex');
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS raw (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  chat TEXT NOT NULL,
  speaker TEXT NOT NULL DEFAULT '',
  speaker_id TEXT NOT NULL DEFAULT '',
  msg_id TEXT NOT NULL DEFAULT '',
  at TEXT NOT NULL DEFAULT '',
  day TEXT NOT NULL,
  line INTEGER NOT NULL DEFAULT 0,
  text TEXT NOT NULL,
  hash TEXT NOT NULL UNIQUE
);
CREATE INDEX IF NOT EXISTS raw_lookup ON raw(chat, day, line);
CREATE INDEX IF NOT EXISTS raw_msg ON raw(chat, msg_id);
CREATE TABLE IF NOT EXISTS entry_src (
  entry_id TEXT PRIMARY KEY,
  raw_id INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS entry_version (
  entry_id TEXT NOT NULL,
  rev INTEGER NOT NULL,
  text TEXT NOT NULL,
  weight REAL NOT NULL DEFAULT 0,
  note TEXT NOT NULL DEFAULT '',
  at TEXT NOT NULL,
  PRIMARY KEY (entry_id, rev)
);
CREATE TABLE IF NOT EXISTS audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL,
  op TEXT NOT NULL,
  entry_id TEXT NOT NULL,
  rev INTEGER NOT NULL DEFAULT 0,
  note TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS source_meta (raw_id INTEGER PRIMARY KEY, json TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS tool_receipt (ref TEXT PRIMARY KEY, json TEXT NOT NULL);
`;

/**
 * 出处存档。用同步 API：写入发生在归档 tick 里，量小（一份 md 几十行），
 * 换异步反而要在归档循环里到处 await。
 */
export class GovStore {
  readonly file: string;
  private db: any;
  private readonly opts: GovOptions;
  private hasSourceMeta = false;

  constructor(file: string, opts: GovOptions = {}) {
    const { DatabaseSync } = loadSqlite();
    const dir = dirname(file);
    if (!opts.readOnly && dir && !existsSync(dir)) mkdirSync(dir, { recursive: true });
    this.file = file;
    this.opts = opts;
    this.db = new DatabaseSync(file, { readOnly: opts.readOnly === true });
    if (opts.readOnly) {
      this.hasSourceMeta = Boolean(this.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='source_meta'").get());
      return;
    }
    // WAL：Coo 里面板读、归档写是两个节奏，别互相锁死
    try {
      this.db.exec('PRAGMA journal_mode = WAL');
      this.db.exec('PRAGMA synchronous = NORMAL');
      this.db.exec('PRAGMA busy_timeout = 3000');
    } catch {
      // PRAGMA 失败不致命（只读介质/临时目录），继续用默认模式
    }
    this.db.exec(SCHEMA);
    this.hasSourceMeta = true;
    this.maybePrune();
  }

  close(): void {
    try {
      this.db?.close();
    } catch {
      // 已关就关
    }
    this.db = null;
  }

  /**
   * 把 WAL 并回主库并截断（`PRAGMA wal_checkpoint(TRUNCATE)`，v0.7.2）。
   *
   * 为什么要有它：每日备份是**整目录复制**，不是原子快照。运行中 cp 会把 `-wal` / `-shm`
   * 一起抄走，抄到一半的事务会让备份里的 `governance.db` 打不开、或丢最近几分钟。
   * 备份前 checkpoint 一次，主库就是完整的、`-wal` 归零；世界停止时也做一次，
   * 留下的目录可以被直接拷走/打包。
   *
   * 有别的连接在读时 TRUNCATE 会等 busy_timeout，等不到就返回 busy>0（ok=false）——
   * 这不算错误：备份照做，只是那份快照仍可能带 WAL。
   */
  checkpoint(): { ok: boolean; busy: number; log: number; checkpointed: number; note?: string } {
    try {
      const row = this.db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get() as Record<string, unknown> | undefined;
      const busy = Number(row?.busy ?? 0);
      return {
        ok: busy === 0,
        busy,
        log: Number(row?.log ?? 0),
        checkpointed: Number(row?.checkpointed ?? 0),
      };
    } catch (err) {
      return { ok: false, busy: -1, log: 0, checkpointed: 0, note: (err as Error).message };
    }
  }

  /**
   * 把一份归档 md 的原始流水行写成存档，并把本批命题钉到对应行上。
   *
   * 只钉 `src.file === file` 的命题：别把别的文件的记忆钉到这张表上（行号会撞）。
   * 已经在存档里的行（hash 相同）不重复写；命题重复钉同一行只更新指针。
   */
  indexArchive(args: { chat: string; day: string; file: string; content: string; entries: readonly Entry[] }): IndexResult {
    const { chat, day, file, content, entries } = args;
    const lines = parseFlowLines(content, { date: day, chat });
    const insert = this.db.prepare(
      'INSERT OR IGNORE INTO raw (chat, speaker, speaker_id, msg_id, at, day, line, text, hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    );
    const pick = this.db.prepare('SELECT id FROM raw WHERE hash = ?');
    const link = this.db.prepare(
      'INSERT INTO entry_src (entry_id, raw_id) VALUES (?, ?) ON CONFLICT(entry_id) DO UPDATE SET raw_id = excluded.raw_id',
    );
    const byLine = new Map<number, number>();
    const byMsg = new Map<string, number>();
    let inserted = 0;
    for (const l of lines) {
      const text = String(l.text ?? '');
      if (!text.trim()) continue;
      const h = rawHash(chat, String(l.msgId ?? ''), String(l.time ?? ''), l.line, text);
      const r = insert.run(
        chat,
        String(l.speaker ?? ''),
        String(l.speakerId ?? ''),
        String(l.msgId ?? ''),
        String(l.time ?? ''),
        day,
        l.line,
        text,
        h,
      );
      if (Number(r?.changes) > 0) inserted += 1;
      const row = pick.get(h) as { id?: number } | undefined;
      const id = Number(row?.id ?? 0);
      if (!id) continue;
      byLine.set(l.line, id);
      const mid = String(l.msgId ?? '');
      if (mid) byMsg.set(mid, byMsg.has(mid) && byMsg.get(mid) !== id ? 0 : id);
    }
    let linked = 0;
    for (const e of entries) {
      if (String(e?.src?.file ?? '') !== file) continue;
      if (String(e?.src?.chat ?? '') !== chat) continue;
      const mid = String(e?.src?.msgId ?? '');
      const at = mid ? byMsg.get(mid) : undefined;
      const rawId = mid ? at : byLine.get(Number(e?.src?.line) || 0);
      if (!rawId) continue;
      const source = this.rowById(rawId);
      if (!source || source.day !== day || (String(e.t).slice(0, 19) !== `${day}T${source.at}`)) continue;
      if (e.src.speaker && e.src.speaker !== source.speaker) continue;
      link.run(String(e.id), rawId);
      linked += 1;
    }
    return { inserted, linked, lines: lines.length };
  }

  /** 仅对新到事件保存宿主引用；不为老行补造元数据。 */
  captureSource(row: Omit<RawRow, 'id' | 'source'>, metadata: SourceMeta): number {
    const hash = rawHash(row.chat, row.msgId, row.at, row.line, row.text);
    this.db.prepare('INSERT OR IGNORE INTO raw (chat,speaker,speaker_id,msg_id,at,day,line,text,hash) VALUES (?,?,?,?,?,?,?,?,?)')
      .run(row.chat, row.speaker, row.speakerId, row.msgId, row.at, row.day, row.line, row.text, hash);
    const stored = this.db.prepare('SELECT * FROM raw WHERE hash = ?').get(hash);
    if (!stored || stored.chat !== row.chat || stored.day !== row.day) throw new Error('出处指纹与日期冲突，未绑定事件');
    this.db.prepare('INSERT OR IGNORE INTO source_meta (raw_id,json) VALUES (?,?)').run(Number(stored.id), JSON.stringify(metadata));
    return Number(stored.id);
  }

  /** 原样留存宿主工具日志；returned 只代表工具返回，不能当任务成功。 */
  recordToolReceipt(receipt: { ref: string; [key: string]: unknown }): void {
    this.db.prepare('INSERT OR IGNORE INTO tool_receipt (ref,json) VALUES (?,?)').run(receipt.ref, JSON.stringify(receipt));
  }

  toolReceipt(ref: string): Record<string, unknown> | null {
    const row = this.db.prepare('SELECT json FROM tool_receipt WHERE ref = ?').get(ref);
    return row ? JSON.parse(row.json) : null;
  }

  /**
   * 一条记忆的原文证据。
   *
   * 顺序：entry_src 指针 → 唯一 msgId；不以漂移行号猜测原文。
   * 找到就把同一会话同一天的前后各一行一起带上（「原话归原话」，别让她只看半句）。
   */
  evidenceFor(entry: Entry, opts: { before?: number; after?: number } = {}): Evidence {
    const chat = String(entry?.src?.chat ?? '');
    const before = Math.max(0, Math.min(3, opts.before ?? 1));
    const after = Math.max(0, Math.min(3, opts.after ?? 1));
    let row: RawRow | undefined;
    try {
      const ptr = this.db.prepare('SELECT raw_id FROM entry_src WHERE entry_id = ?').get(String(entry?.id ?? '')) as
        | { raw_id?: number }
        | undefined;
      if (ptr && Number(ptr.raw_id) > 0) row = this.rowById(Number(ptr.raw_id));
      if (row && (row.chat !== chat || (entry.src?.msgId && row.msgId !== String(entry.src.msgId))
        || (entry.src?.speakerId && row.speakerId && row.speakerId !== entry.src.speakerId))) {
        return { ok: false, durable: false, items: [], note: '出处引用不一致，未返回原文' };
      }
      if (row && entry.src?.speakerId && !row.speakerId) return { ok: false, durable: false, items: [], note: '旧存档缺少说话人编号，无法核对引用身份，未返回原文' };
      if (!row) {
        const mid = String(entry?.src?.msgId ?? '').trim();
        if (mid) row = this.rowByMsg(chat, mid);
      }
      if (row && entry.src?.speakerId && row.speakerId !== entry.src.speakerId) row = undefined;
    } catch (err) {
      return { ok: false, durable: false, items: [], note: `存档读不出来：${(err as Error).message}` };
    }
    if (!row) {
      return {
        ok: false,
        durable: false,
        items: [],
        note: '这条没有存档原文（0.7.0 之前入库的老记忆只有指针，归档被改写后就找不回来了）',
      };
    }
    let items: RawRow[] = [row];
    try {
      if (before > 0 || after > 0) items = this.neighbors(row, before, after);
    } catch {
      items = [row];
    }
    return { ok: true, durable: true, items, sourceRawId: row.id };
  }

  /**
   * 记一版（纠正前把旧版存下来）。同 (id, rev) 重复写只更新，不会长两条。
   * 返回这一版号：老条目没 rev 就当 1。
   */
  saveVersion(entry: { id: string; text: string; weight?: number; rev?: number }, note = ''): number {
    const rev = Math.max(1, Number(entry.rev) || 1);
    try {
      this.db
        .prepare(
          'INSERT INTO entry_version (entry_id, rev, text, weight, note, at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(entry_id, rev) DO UPDATE SET text = excluded.text, weight = excluded.weight, note = excluded.note',
        )
        .run(String(entry.id), rev, String(entry.text ?? ''), Number(entry.weight) || 0, note, new Date().toISOString());
    } catch {
      // 历史存不下不影响纠正本身：正文才是主线
    }
    return rev;
  }

  /** 一条记忆的版本历史（新到旧）。 */
  versions(entryId: string): Array<{ id: string; rev: number; text: string; weight: number; note: string; at: string }> {
    try {
      const rows = this.db
        .prepare('SELECT entry_id, rev, text, weight, note, at FROM entry_version WHERE entry_id = ? ORDER BY rev DESC')
        .all(String(entryId)) as Array<Record<string, unknown>>;
      return rows.map((r) => ({
        id: String(r.entry_id ?? ''),
        rev: Number(r.rev ?? 0),
        text: String(r.text ?? ''),
        weight: Number(r.weight ?? 0),
        note: String(r.note ?? ''),
        at: String(r.at ?? ''),
      }));
    } catch {
      return [];
    }
  }

  /** 记一笔治理操作（谁在什么时候把哪条改成了什么）。 */
  logOp(op: string, entryId: string, rev = 0, note = ''): void {
    try {
      this.db
        .prepare('INSERT INTO audit_log (at, op, entry_id, rev, note) VALUES (?, ?, ?, ?, ?)')
        .run(new Date().toISOString(), op, String(entryId), Number(rev) || 0, String(note ?? ''));
    } catch {
      // 审计写不进不影响操作
    }
  }

  /** 最近的操作记录（面板「操作记录」用）。 */
  ops(entryId?: string, limit = 30): Array<{ at: string; op: string; entryId: string; rev: number; note: string }> {
    try {
      const lim = Math.max(1, Math.min(200, limit));
      const rows = (entryId
        ? this.db.prepare('SELECT * FROM audit_log WHERE entry_id = ? ORDER BY id DESC LIMIT ?').all(String(entryId), lim)
        : this.db.prepare('SELECT * FROM audit_log ORDER BY id DESC LIMIT ?').all(lim)) as Array<Record<string, unknown>>;
      return rows.map((r) => ({
        at: String(r.at ?? ''),
        op: String(r.op ?? ''),
        entryId: String(r.entry_id ?? ''),
        rev: Number(r.rev ?? 0),
        note: String(r.note ?? ''),
      }));
    } catch {
      return [];
    }
  }

  stats(): GovStats {
    try {
      const rows = Number((this.db.prepare('SELECT COUNT(*) AS n FROM raw').get() as { n?: number })?.n ?? 0);
      const linked = Number((this.db.prepare('SELECT COUNT(*) AS n FROM entry_src').get() as { n?: number })?.n ?? 0);
      const chats = Number(
        (this.db.prepare('SELECT COUNT(DISTINCT chat) AS n FROM raw').get() as { n?: number })?.n ?? 0,
      );
      const chars = Number((this.db.prepare('SELECT SUM(LENGTH(text)) AS n FROM raw').get() as { n?: number })?.n ?? 0);
      return { rows, linked, chats, chars };
    } catch {
      return { rows: 0, linked: 0, chats: 0, chars: 0 };
    }
  }

  /** 清理：按天数和行数。被 entry_src 钉住的旧行**不删**（删了就成了没出处的记忆）。 */
  prune(): { removed: number } {
    let removed = 0;
    const keepDays = Math.max(0, Number(this.opts.keepDays ?? 0));
    try {
      if (keepDays > 0) {
        const cutoff = new Date(Date.now() - keepDays * 86400_000).toISOString().slice(0, 10);
        const r = this.db
          .prepare(
            'DELETE FROM raw WHERE day < ? AND id NOT IN (SELECT raw_id FROM entry_src)',
          )
          .run(cutoff);
        removed += Number(r?.changes ?? 0);
      }
      const maxRows = Math.max(0, Number(this.opts.maxRows ?? 0));
      if (maxRows > 0) {
        const total = Number((this.db.prepare('SELECT COUNT(*) AS n FROM raw').get() as { n?: number })?.n ?? 0);
        if (total > maxRows) {
          const extra = total - maxRows;
          const r = this.db
            .prepare(
              'DELETE FROM raw WHERE id IN (SELECT id FROM raw WHERE id NOT IN (SELECT raw_id FROM entry_src) ORDER BY id ASC LIMIT ?)',
            )
            .run(extra);
          removed += Number(r?.changes ?? 0);
        }
      }
      this.db.prepare('INSERT INTO meta (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v').run(
        'lastPrune',
        new Date().toISOString(),
      );
    } catch {
      // 清理失败不致命：下次启动再来
    }
    return { removed };
  }

  private maybePrune(): void {
    try {
      const row = this.db.prepare("SELECT v FROM meta WHERE k = 'lastPrune'").get() as { v?: string } | undefined;
      const last = String(row?.v ?? '');
      if (last && Date.now() - (Date.parse(last) || 0) < 86400_000) return;
      this.prune();
    } catch {
      // 第一次打开（没有 meta 表也正常）：忽略
    }
  }

  private rowById(id: number): RawRow | undefined {
    const r = this.db.prepare('SELECT * FROM raw WHERE id = ?').get(id) as Record<string, unknown> | undefined;
    if (!r) return undefined;
    const row = toRow(r);
    const meta = this.hasSourceMeta ? this.db.prepare('SELECT json FROM source_meta WHERE raw_id = ?').get(id) : null;
    if (meta) row.source = JSON.parse(meta.json);
    return row;
  }

  private rowByMsg(chat: string, msgId: string): RawRow | undefined {
    const rows = this.db.prepare('SELECT id FROM raw WHERE chat = ? AND msg_id = ? LIMIT 2').all(chat, msgId);
    return rows.length === 1 ? this.rowById(Number(rows[0].id)) : undefined;
  }

  private rowByLine(chat: string, day: string, line: number): RawRow | undefined {
    const r = this.db
      .prepare('SELECT * FROM raw WHERE chat = ? AND day = ? AND line = ? ORDER BY id DESC LIMIT 1')
      .get(chat, day, line) as Record<string, unknown> | undefined;
    return r ? toRow(r) : undefined;
  }

  private neighbors(row: RawRow, before: number, after: number): RawRow[] {
    const r = this.db
      .prepare('SELECT * FROM raw WHERE chat = ? AND day = ? AND line >= ? AND line <= ? ORDER BY line ASC')
      .all(row.chat, row.day, Math.max(1, row.line - before), row.line + after) as Array<Record<string, unknown>>;
    const rows = r.map((value) => Number(value.id) === row.id ? row : toRow(value));
    return rows.length ? rows : [row];
  }
}

function toRow(r: Record<string, unknown>): RawRow {
  return {
    id: Number(r.id ?? 0),
    chat: String(r.chat ?? ''),
    speaker: String(r.speaker ?? ''),
    speakerId: String(r.speaker_id ?? ''),
    msgId: String(r.msg_id ?? ''),
    at: String(r.at ?? ''),
    day: String(r.day ?? ''),
    line: Number(r.line ?? 0),
    text: String(r.text ?? ''),
  };
}

/** `2026-10-31/私聊.md` → `2026-10-31`；不是这个形状返回空串。 */
function dayOf(file: string): string {
  const m = /^(\d{4}-\d{2}-\d{2})[\\/]/.exec(String(file ?? ''));
  return m ? m[1] : '';
}

/**
 * 打开（或返回 null）。拿不到 node:sqlite、目录不可写、库文件坏了 —— 一律 null，
 * 让调用方降级成「只有指针」。不要把整个世界拖崩：记忆本身还能用。
 */
export function openGovernance(file: string, opts: GovOptions = {}): GovStore | null {
  if (!file) return null;
  try {
    return new GovStore(file, opts);
  } catch {
    return null;
  }
}

/** 查证专用连接：不创建表、不迁移、不清理、不 checkpoint。 */
export function openGovernanceReadOnly(file: string): GovStore | null {
  return openGovernance(file, { readOnly: true });
}

/** 一条记忆导出成 SQLite 时的一行（少字段、够查就好看）。 */
export type ExportRow = {
  id: string;
  text: string;
  t: string;
  region: string;
  level: string;
  weight: number;
  state: string;
  imp: number;
  src: string;
  tags: string;
};

/**
 * 导出一份独立 SQLite（人拿 sqlite3 一打开就能查，不依赖本扩展）。
 * 覆盖同名文件：导出是快照，不是增量。
 */
export function writeSqliteSnapshot(file: string, rows: readonly ExportRow[]): { ok: boolean; rows: number } {
  const { DatabaseSync } = loadSqlite();
  const dir = dirname(file);
  if (dir && !existsSync(dir)) mkdirSync(dir, { recursive: true });
  if (existsSync(file)) {
    try {
      rmSync(file);
    } catch {
      // 删不掉就让下面的 CREATE 覆盖（表已存在时会走 IF NOT EXISTS）
    }
  }
  const db = new DatabaseSync(file);
  try {
    db.exec(`CREATE TABLE IF NOT EXISTS entries (
      id TEXT PRIMARY KEY, text TEXT NOT NULL, t TEXT NOT NULL DEFAULT '',
      region TEXT NOT NULL DEFAULT '', level TEXT NOT NULL DEFAULT 'normal',
      weight REAL NOT NULL DEFAULT 0, state TEXT NOT NULL DEFAULT 'active',
      imp REAL NOT NULL DEFAULT 0, src TEXT NOT NULL DEFAULT '', tags TEXT NOT NULL DEFAULT ''
    )`);
    const ins = db.prepare(
      'INSERT OR REPLACE INTO entries (id, text, t, region, level, weight, state, imp, src, tags) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    );
    let n = 0;
    for (const r of rows) {
      ins.run(r.id, r.text, r.t, r.region, r.level, Number(r.weight) || 0, r.state, Number(r.imp) || 0, r.src, r.tags);
      n += 1;
    }
    return { ok: true, rows: n };
  } finally {
    try {
      db.close();
    } catch {
      // 已关就算了
    }
  }
}

/** 审计：重复 / 近似重复 / 没有出处的记忆。只读，不改任何东西。 */
export type AuditReport = {
  ok: boolean;
  total: number;
  exact: Array<{ text: string; ids: string[] }>;
  near: Array<{ text: string; ids: string[] }>;
  noSource: Array<{ id: string; text: string }>;
  truncated: boolean;
};

export function auditEntries(entries: readonly Entry[], opts: { maxGroups?: number; maxNoSource?: number } = {}): AuditReport {
  const maxGroups = Math.max(1, Math.min(200, opts.maxGroups ?? 20));
  const maxNoSource = Math.max(1, Math.min(200, opts.maxNoSource ?? 20));
  const live = entries.filter((e) => e && !e.invalid && !e.hidden);
  const byKey = new Map<string, Entry[]>();
  const byNorm = new Map<string, Entry[]>();
  for (const e of live) {
    const text = String(e.text ?? '').trim();
    if (!text) continue;
    const k = `${String(e.t ?? '')}\u0000${text}`;
    (byKey.get(k) ?? byKey.set(k, []).get(k)!).push(e);
    const n = text
      .toLowerCase()
      .replace(/[\s\p{P}\p{S}]/gu, '');
    if (n.length >= 8) (byNorm.get(n) ?? byNorm.set(n, []).get(n)!).push(e);
  }
  const exact: AuditReport['exact'] = [];
  for (const [, list] of byKey) {
    if (list.length < 2) continue;
    exact.push({ text: String(list[0].text ?? ''), ids: list.map((x) => String(x.id)) });
    if (exact.length >= maxGroups) break;
  }
  const near: AuditReport['near'] = [];
  for (const [, list] of byNorm) {
    if (list.length < 2) continue;
    // 完全同文已在 exact 里，这里只要「标点/空白/大小写不同」的那类
    const texts = new Set(list.map((x) => String(x.text ?? '').trim()));
    if (texts.size < 2) continue;
    near.push({ text: String(list[0].text ?? ''), ids: list.map((x) => String(x.id)) });
    if (near.length >= maxGroups) break;
  }
  const noSource = live
    .filter((e) => !String(e.src?.file ?? '').trim())
    .slice(0, maxNoSource)
    .map((e) => ({ id: String(e.id), text: String(e.text ?? '') }));
  return {
    ok: true,
    total: live.length,
    exact,
    near,
    noSource,
    truncated: exact.length >= maxGroups || near.length >= maxGroups,
  };
}
