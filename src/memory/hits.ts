/**
 * hits.ts —— 命中台账（2026-10-28 P0-1「接上计数器」）
 *
 * 为什么要有这个文件：
 *   entries.jsonl 里的 `hits` / `lastHitAt` 一直是**死字段** —— 全库零写回点
 *   （唯一一处 `hits + 1` 在 consolidate.ts:67 的合并逻辑里，跟召回无关）。
 *   后果有两个，都很致命：
 *     ① 晋升阈值 `hits >= 4` 永远达不到 → `level` 只在导入时存在，important 长期只有 65 条；
 *     ② `lastHitAt` 恒为空 → gua 的时相位退化、nodeWeight 只剩 7 天半衰 → 旧事永久沉底。
 *   而体检显示：140 次召回里被召回的 63 条 hits 全是 0，hits>0 的 31 条从未被召回。
 *
 * 为什么用台账而不是整库重写：
 *   entries.jsonl 现在 1600+ 行；每次召回都 `saveEntries()` 整库重写 = 每次都写几 MB，
 *   而且是「只追加」原则的破坏（store.ts 的 G5 约定）。改成只追加一个小台账，
 *   读的时候折叠成 hits/lastHitAt，写路径 O(1)。
 *
 * 折叠语义（关键）：
 *   `e.hits = max(主库里的 hits, 台账里数到的次数)`
 *   —— 因为巩固流程会用 saveEntries 把折叠后的值写回主库，若用累加就会双计；
 *   max 保证单调、幂等、可重复折叠。
 *
 * 纯 ESM TypeScript、零依赖。
 */
import { readFileSync, appendFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Entry } from './store.ts';

export function hitsFilePath(memoryDir: string): string {
  return join(String(memoryDir || ''), 'entries.hits.jsonl');
}

type HitRow = { id?: string; at?: string; n?: number };

/** 读台账，聚合成 id → {hits, last}。坏行跳过，不影响召回。 */
export function loadHits(memoryDir: string): Map<string, { hits: number; last: string }> {
  const out = new Map<string, { hits: number; last: string }>();
  const file = hitsFilePath(memoryDir);
  if (!memoryDir || !existsSync(file)) return out;
  let raw = '';
  try {
    raw = readFileSync(file, 'utf8');
  } catch {
    return out;
  }
  for (const line of raw.split('\n')) {
    const s = line.trim();
    if (!s) continue;
    let row: HitRow & { ids?: string[] };
    try {
      row = JSON.parse(s) as HitRow & { ids?: string[] };
    } catch {
      continue;
    }
    const at = String(row.at || '');
    // 两种行格式：未压缩 `{at, ids:[...]}`（一次召回一行）、压缩后 `{id, n, at}`（每 id 一行）
    const ids = Array.isArray(row.ids) ? row.ids.map((x) => String(x || '').trim()) : [String(row.id || '').trim()];
    const n = Number(row.n) > 0 ? Number(row.n) : 1;
    for (const id of ids) {
      if (!id) continue;
      const cur = out.get(id);
      if (!cur) {
        out.set(id, { hits: n, last: at });
      } else {
        cur.hits += n;
        if (at && at > cur.last) cur.last = at;
      }
    }
  }
  return out;
}

/** 把台账折叠进 entries（就地改，返回改了几条）。 */
export function foldHits(entries: Entry[], ledger: Map<string, { hits: number; last: string }>): number {
  if (!ledger.size) return 0;
  let touched = 0;
  for (const e of entries) {
    const rec = ledger.get(e.id);
    if (!rec) continue;
    const has = Number(e.hits) || 0;
    const next = Math.max(has, rec.hits);
    let changed = false;
    if (next !== has) {
      e.hits = next;
      changed = true;
    }
    if (rec.last && rec.last > String(e.lastHitAt || '')) {
      e.lastHitAt = rec.last;
      changed = true;
    }
    if (changed) touched += 1;
  }
  return touched;
}

/**
 * 记一次命中：同一时刻的一批 id 写一行。
 * 写成 `{at, ids:[...]}` 太占地方，这里按「每次召回一行、行内 ids 数组」的紧凑格式。
 */
export function recordHits(memoryDir: string, ids: string[], at?: string): number {
  const clean = Array.from(new Set(ids.map((x) => String(x || '').trim()).filter(Boolean)));
  if (!memoryDir || !clean.length) return 0;
  const file = hitsFilePath(memoryDir);
  try {
    mkdirSync(dirname(file), { recursive: true });
    appendFileSync(file, JSON.stringify({ at: at || new Date().toISOString(), ids: clean }) + '\n', 'utf8');
  } catch {
    return 0;
  }
  return clean.length;
}

/**
 * 台账压缩：行数超过 maxLines 就把「每次一行 + ids 数组」压成「每个 id 一行 + n」。
 * 顺带把已经无效（主库里不存在）的 id 丢掉，防止台账越滚越大。
 * 返回 {before, after}，方便日志。
 */
export function compactHits(memoryDir: string, knownIds?: Set<string>, maxLines = 4000): { before: number; after: number } | null {
  const file = hitsFilePath(memoryDir);
  if (!memoryDir || !existsSync(file)) return null;
  let lines: string[] = [];
  try {
    lines = readFileSync(file, 'utf8').split('\n').filter((l) => l.trim());
  } catch {
    return null;
  }
  if (lines.length < maxLines) return null;
  const agg = new Map<string, { hits: number; last: string }>();
  for (const line of lines) {
    let row: HitRow & { ids?: string[] };
    try {
      row = JSON.parse(line) as HitRow & { ids?: string[] };
    } catch {
      continue;
    }
    const at = String(row.at || '');
    const ids = Array.isArray(row.ids) ? row.ids.map(String) : row.id ? [String(row.id)] : [];
    const n = Number(row.n) > 0 ? Number(row.n) : 1;
    for (const id of ids) {
      if (!id) continue;
      if (knownIds && !knownIds.has(id)) continue;
      const cur = agg.get(id);
      if (!cur) agg.set(id, { hits: n, last: at });
      else {
        cur.hits += n;
        if (at > cur.last) cur.last = at;
      }
    }
  }
  const out = Array.from(agg.entries())
    .sort((a, b) => (a[1].last > b[1].last ? -1 : 1))
    .map(([id, v]) => JSON.stringify({ id, n: v.hits, at: v.last }))
    .join('\n');
  try {
    writeFileSync(file, out ? out + '\n' : '', 'utf8');
  } catch {
    return null;
  }
  return { before: lines.length, after: agg.size };
}
