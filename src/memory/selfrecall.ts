/**
 * selfrecall.ts —— 夜间主动回忆自测（v4 §8「主动回忆」+ §12「真正缺的是回归测试」）
 *
 * 要解决的问题：现在的召回质量只能靠人肉看日志。检索改了系数、换了边表、调了 covMin，
 * 到底变好还是变坏，没有任何自动信号 —— 作者自己的结论就是「稳态的是结构，非稳态的是数值；
 * 真正缺的是回归测试，而不是系数数量」。
 *
 * 做法（零模型、零依赖、可单测、确定可复现）：
 *   1. 每晚从有效记忆里**确定性地**抽 n 条（种子 = 日期，重启/重跑结果一致）；
 *   2. 给每条造一个查询：取它正文里「最稀有的 2-gram」前后各 4 个字，形成一句子串；
 *   3. 跑一遍真实召回（recallReranked，cap=3），看它自己能不能回到 top-3；
 *   4. 结果写 `selfrecall.jsonl`（每日一行），失败的条目累计 `selfMiss`，
 *      连续 3 次失败 → `weight × 0.9`（回炉，不删除、不隐藏）；重新想起来就清零。
 *
 * 为什么查自己不是作弊：这是**回归测试**，不是「召回质量」的绝对度量。
 * 它保证「库里明明有这句话，却怎么都搜不回来」这种退化会被自动发现。
 */

import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { Entry } from './store.ts';
import { bigrams } from './gate.ts';
import { weightVersionOf, WEIGHT_VERSION } from './ladder.ts';
import { dfTable, recallReranked } from './rerank.ts';
import { paraphraseRecall, type ParaphraseResult } from './paraphrase.ts';

export type SelfRecallItem = {
  id: string;
  text: string;
  query: string;
  /** 命中的名次（1 起）；0 = 没进 topK */
  rank: number;
};

export type SelfRecallResult = {
  at: string;
  checked: number;
  hit: number;
  /** 失败条目 id（给降权用） */
  misses: string[];
  items: SelfRecallItem[];
  /**
   * 换说法自测（2026-11-05）：固定的 8 道「人真会这么问」的题。
   * 它才是面板/日志该报的那个数；`checked/hit` 仍然是「索引还在不在」的回归信号，
   * 用来发现条目怎么搜都搜不回来的退化，不参与换说法评分。
   */
  paraphrase?: ParaphraseResult;
};

/** 明显不该拿来出题的条目：聚合块、人物卡、太短/太长的、带 @ 的纯点名。 */
function eligible(e: Entry): boolean {
  if (!e || e.invalid || e.hidden) return false;
  const t = String(e.text ?? '').trim();
  if (t.length < 8 || t.length > 60) return false;
  if (/^@\d{5,}/.test(t)) return false;
  if (/(\d{4}-\d{2}-\d{2} \d{2}:\d{2}；|^group:[^ ]+ @ )/.test(t)) return false;
  return true;
}

/**
 * 抽 n 条（确定性）：按 `种子 + id` 的哈希排序取前 n。
 * 用哈希而不是洗牌，是为了「今天抽到哪几条」只跟日期和库内容有关，跟数组顺序无关。
 */
export function pickSample(entries: Entry[], n: number, seed: string): Entry[] {
  const pool = entries.filter(eligible);
  const key = (e: Entry): string => {
    let h = 2166136261;
    const s = `${seed}:${e.id}`;
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return (h >>> 0).toString(16);
  };
  return pool
    .map((e) => ({ e, k: key(e) }))
    .sort((a, b) => (a.k < b.k ? -1 : a.k > b.k ? 1 : 0))
    .slice(0, Math.max(0, Math.min(pool.length, n)))
    .map((x) => x.e);
}

/**
 * 给一条记忆造查询：找它正文里 df 最小的 2-gram，取前后各 4 字的窗口。
 * 找不到稀有词时退回正文前 8 个字（仍然能测「这句话还在不在库里」）。
 */
export function queryForEntry(entry: Entry, df: Map<string, number>): string {
  const text = String(entry.text ?? '').replace(/\s+/g, ' ').trim();
  if (!text) return '';
  let best = '';
  let bestDf = Infinity;
  let bestAt = -1;
  for (const g of bigrams(text)) {
    if (g.length !== 2) continue;
    const d = df.get(g);
    if (!d || d > 8) continue; // 只要判别性的
    if (d < bestDf) {
      bestDf = d;
      best = g;
      bestAt = text.indexOf(g);
      if (d === 1) break;
    }
  }
  if (!best || bestAt < 0) return text.slice(0, Math.min(8, text.length));
  const from = Math.max(0, bestAt - 4);
  const to = Math.min(text.length, bestAt + best.length + 4);
  return text.slice(from, to).trim();
}

/** 跑一轮自测：抽 → 造查询 → 召回 → 统计。纯函数（不写盘、不改条目）。 */
export function selfRecall(entries: Entry[], opts?: {
  count?: number;
  seed?: string;
  topK?: number;
  now?: number;
  aliases?: Map<string, string[]>;
  /** 默认 true；传 false 可只跑索引回归（一些老测试用） */
  paraphrase?: boolean;
}): SelfRecallResult {
  const count = Math.max(1, Math.min(20, Number(opts?.count ?? 5)));
  const topK = Math.max(1, Math.min(8, Number(opts?.topK ?? 3)));
  const now = opts?.now ?? Date.now();
  const seed = String(opts?.seed ?? new Date(now).toISOString().slice(0, 10));
  const df = dfTable(entries);
  const picked = pickSample(entries, count, seed);
  const items: SelfRecallItem[] = [];
  let hit = 0;
  for (const e of picked) {
    const query = queryForEntry(e, df);
    let rank = 0;
    if (query) {
      try {
        const rr = recallReranked(entries, query, { covMin: 0.18, cap: topK, stripEcho: false, poolTopK: 20, aliases: opts?.aliases });
        const idx = rr.hits.findIndex((h) => String(h.id) === String(e.id));
        rank = idx >= 0 ? idx + 1 : 0;
      } catch {
        rank = 0;
      }
    }
    if (rank > 0) hit += 1;
    items.push({ id: String(e.id), text: String(e.text ?? '').slice(0, 60), query, rank });
  }
  const paraphrase = opts?.paraphrase === false
    ? undefined
    : paraphraseRecall(entries, { topK, aliases: opts?.aliases, now });
  return {
    at: new Date(now).toISOString(),
    checked: items.length,
    hit,
    misses: items.filter((x) => x.rank === 0).map((x) => x.id),
    items,
    ...(paraphrase ? { paraphrase } : {}),
  };
}

/**
 * 把自测结果落到条目上（只改字段、不删行）：
 * 失败 → `selfMiss + 1`；满 3 次 → `weight × 0.9`（下限 0.1）并把计数清零；
 * 成功 → `selfMiss = 0`。返回改动条数（调用方据此决定要不要 saveEntries）。
 */
export function applySelfRecallOutcome(entries: Entry[], result: SelfRecallResult): number {
  const byId = new Map(entries.map((e) => [String(e.id), e]));
  let changed = 0;
  for (const it of result.items) {
    const e = byId.get(String(it.id));
    if (!e) continue;
    if (it.rank > 0) {
      if (e.selfMiss) {
        e.selfMiss = 0;
        changed += 1;
      }
      continue;
    }
    const miss = Number(e.selfMiss ?? 0) + 1;
    // C 批（2026-11-06）：wv=2 的条目靠 `selfMiss` 自己表达降权（ladder.weightOf 现算
    // `0.9^selfMiss`），所以**不写 weight、也不把 selfMiss 清零** —— 清了降权就消失了。
    // 老条目保持原行为（×0.9 后清零），否则 528 条的权重会集体跳一次。
    if (weightVersionOf(e) >= WEIGHT_VERSION) {
      e.selfMiss = miss;
      changed += 1;
      continue;
    }
    if (miss >= 3) {
      e.weight = Math.max(0.1, Math.round(Number(e.weight || 1) * 0.9 * 100) / 100);
      e.selfMiss = 0;
    } else {
      e.selfMiss = miss;
    }
    changed += 1;
  }
  return changed;
}

/** 追加一行到 `selfrecall.jsonl`（失败只抛给调用方，由它记 warn）。 */
export function appendSelfRecall(file: string, result: SelfRecallResult): void {
  if (!file) return;
  const d = dirname(file);
  if (d && !existsSync(d)) mkdirSync(d, { recursive: true });
  appendFileSync(file, JSON.stringify(result) + '\n', 'utf8');
}

/** 读最后一行（面板显示「上次自测 x/y」；没有就返回 null）。 */
export function loadLastSelfRecall(file: string): SelfRecallResult | null {
  if (!file || !existsSync(file)) return null;
  try {
    const lines = readFileSync(file, 'utf8').split(/\r?\n/).filter((l) => l.trim());
    if (!lines.length) return null;
    const last = JSON.parse(lines[lines.length - 1]) as SelfRecallResult;
    if (!last || typeof last.checked !== 'number' || typeof last.hit !== 'number') return null;
    return last;
  } catch {
    return null;
  }
}
