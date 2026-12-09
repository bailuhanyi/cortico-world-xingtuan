/**
 * journal.ts —— 把「她自己的日记」接进记忆库（2026-11-05）
 *
 * 为什么要有它：记忆星团的归档只吃聊天消息，如需把外部 `.jsonl` 日记接进记忆库，
 * 可由用户在配置 `memory.journalFile` 中显式指定文件（默认不自动探测外部目录）。
 *
 * 做法（零模型、只追加、可重复跑）：
 *   1. 读用户显式配置的 `journalFile`（一行一篇日记）；
 *   2. `.journal-ingest.json` 记「已经吃到第几行」，只处理新增；
 *   3. 每篇写成一条 `region=game|self`、`speaker=她` 的条目，交给 appendEntries 去重/算卦/算权重；
 *   4. 内容指纹兜底：状态文件丢了重跑也不会重复入库。
 *
 * 为什么不塞进 `ingestNewArchive`：那份是「按归档 md 的行号增量抽命题」，日记是另一个文件、
 * 另一种结构，混在一起会把 .ingest-state.json 的语义搞乱。
 */
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { appendEntries, contentKeyOf, type Entry } from './store.ts';
import { derivationFor } from './derived.ts';

export type JournalIngestOpts = {
  /** 记忆库目录（entries.jsonl 所在） */
  memoryDir: string;
  /** journal.jsonl 的绝对路径 */
  journalFile: string;
  ownerId?: string;
  selfName?: string;
  selfId?: string;
  /** 单篇最多收多少字（默认 1200，日记一般 200~400） */
  maxChars?: number;
};

export type JournalIngestResult = {
  added: number;
  merged: number;
  lines: number;
  addedEntries: Entry[];
};

type JournalMark = { lines: number; mt: number; sz: number };

const GAME_RE = /狼人杀|剧本杀|海龟汤|牌局|打牌|对局|匹配|预言家|女巫|狼人|守卫|猎人/;

function stateFileOf(memoryDir: string): string {
  return join(memoryDir, '.journal-ingest.json');
}

function readMark(file: string): JournalMark | null {
  if (!existsSync(file)) return null;
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8')) as JournalMark;
    if (!raw || !Number.isSafeInteger(raw.lines) || raw.lines < 0) return null;
    return raw;
  } catch {
    return null;
  }
}

/** `2026-11-04T14:08:01.709Z` → 本机时区的 `2026-11-04T22:08:01`（条目里的 t 一直是本地时间） */
function localIso(ts: string): string {
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return String(ts ?? '').slice(0, 19);
  const p = (n: number): string => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

/**
 * 增量吃日记。同步实现（一天一篇，量很小），失败由调用方记 warn。
 * 状态文件在**没有新行**时也会更新，避免重启后反复扫同一段。
 */
export function ingestJournal(opts: JournalIngestOpts): JournalIngestResult {
  const { memoryDir, journalFile } = opts;
  const empty: JournalIngestResult = { added: 0, merged: 0, lines: 0, addedEntries: [] };
  if (!memoryDir || !journalFile || !existsSync(journalFile)) return empty;

  const raw = readFileSync(journalFile, 'utf8');
  const lines = raw.split(/\r?\n/).filter((l) => l.trim());
  const physicalLines = raw.split(/\r?\n/).map((text, index) => ({ text, line: index + 1 })).filter((row) => row.text.trim());
  const st = statSync(journalFile);
  const mark = readMark(stateFileOf(memoryDir));
  // 文件被重写过（行数变少）就从头扫；内容指纹会挡住重复，不会长出第二条。
  const start = mark && mark.lines <= lines.length ? mark.lines : 0;

  const maxChars = Math.max(200, Number(opts.maxChars ?? 1200) || 1200);
  const selfName = String(opts.selfName || '青').trim() || '青';
  const selfId = String(opts.selfId || '').trim();
  const items: Entry[] = [];

  for (let i = start; i < lines.length; i += 1) {
    let row: { ts?: unknown; text?: unknown; kind?: unknown };
    try {
      row = JSON.parse(lines[i]) as typeof row;
    } catch {
      continue;
    }
    const ts = String(row.ts ?? '').trim();
    const text = String(row.text ?? '').replace(/\s+/g, ' ').trim();
    if (!ts || text.length < 12) continue;
    const clipped = text.slice(0, maxChars);
    const t = localIso(ts);
    const day = t.slice(0, 10).replace(/-/g, '');
    const isGame = GAME_RE.test(clipped);
    const tags = ['日记', '她说的', '她自己', ...(isGame ? ['狼人杀'] : [])];
    items.push({
      id: `e_${day}_日记_${contentKeyOf(ts, clipped).slice(0, 6)}`,
      text: clipped,
      t,
      region: isGame ? 'game' : 'self',
      tags,
      level: isGame ? 'important' : 'normal',
      // 日记是她自己写的复盘，比一条转述重；显式给值，appendEntries 会原样保留。
      weight: isGame ? 7.5 : 6.0,
      valence: 0,
      hits: 0,
      lastHitAt: '',
      tConf: 1,
      derivation: { ...derivationFor('journal', [], ts), documentRef: { file: journalFile, line: physicalLines[i].line, sha256: createHash('sha256').update(lines[i]).digest('hex'), originalChars: text.length, storedChars: clipped.length } },
      src: { file: 'journal.jsonl', line: physicalLines[i].line, speaker: selfName, chat: '她自己', archivedPath: journalFile, ...(selfId ? { speakerId: selfId } : {}) },
    });
  }

  const added = items.length
    ? appendEntries(join(memoryDir, 'entries.jsonl'), items, {
      ownerId: opts.ownerId,
      batch: 'journal',
      preserveWeight: true,
    })
    : { added: 0, merged: 0, addedEntries: [] as Entry[] };

  // 状态放在处理之后写；即使 appendEntries 抛错，行号也不会前进（下次重试）。
  writeFileSync(stateFileOf(memoryDir), JSON.stringify({ lines: lines.length, mt: st.mtimeMs, sz: st.size } as JournalMark), 'utf8');
  return { added: added.added, merged: added.merged, lines: lines.length, addedEntries: added.addedEntries };
}
