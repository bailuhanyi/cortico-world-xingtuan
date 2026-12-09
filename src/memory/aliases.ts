/**
 * aliases.ts —— 别名钩子（`ask`）：**写的时候就记下「以后会怎么问」**
 *
 * 为什么要有这一层（2026-11-05，照鱼脑 0.3.x 的做法借来的）：
 *   · 我们全库 512 条，检索是 BM25 + 图扩散 + 覆盖度重排。同义句召回一直是短板：
 *     交接里写「真实问句里约六成能想起点什么」，换个说法就掉。
 *   · 语义兜底（embed.ts）能补一点，但要装 23MB 模型、常驻内存，而且实测区分度差。
 *   · 别名钩子是零模型、零网络的土办法：写记忆时顺手记 1~3 个「以后我可能会怎么问这件事」，
 *     查询时**先查钩子**，命中就直接把正文端出来 —— 不靠打分碰运气。
 *
 * 存哪里：`<memory>/aliases.jsonl`，只追加、一行一条，可备份、可 diff、可删。
 *   {"at":"2026-11-05T14:40:00.000Z","entryId":"e_...","ask":["冰美式","咖啡那个"],"by":"她"}
 *
 * 谁的用途：
 *   1. 她自己写记忆（xingtuan_reflect）时带 `ask` —— 她的说法最准；
 *   2. 面板/治理（xingtuan_review action=alias）给任意一条补别名 —— 事后发现「那句其实我想这么问」。
 *
 * 注意：钩子是**加分项**，不是唯一通道。没带 ask 的记忆照样走原来的检索，不会因为缺钩子而消失。
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

export type AliasRow = {
  at: string;
  entryId: string;
  ask: string[];
  /** 谁写的：'她'（她自己）/ '主人'（面板/治理） */
  by?: string;
};

export function aliasesPath(dir: string): string {
  return join(dir, 'aliases.jsonl');
}

/** 归一：去空白与标点、转小写 —— 钩子比对不看标点（「冰美式！」= 「冰美式」） */
export function normalizeAsk(s: string): string {
  return String(s ?? '').toLowerCase().replace(/[\s\p{P}\p{S}]/gu, '');
}

/**
 * 清洗一组 ask：字符串（逗号/顿号/分号分隔）或数组都吃；每个 2~30 字（归一后 ≥2）；
 * 去重后最多留 3 个。太短（「嗯」）和太长（一整句）都不是「说法」，是正文。
 */
export function cleanAsks(input: unknown): string[] {
  const raw = Array.isArray(input) ? input : String(input ?? '').split(/[,，;；、\n|]+/);
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    const s = String(item ?? '').trim();
    const n = normalizeAsk(s);
    if (n.length < 2 || n.length > 30) continue;
    if (seen.has(n)) continue;
    seen.add(n);
    out.push(s);
    if (out.length >= 3) break;
  }
  return out;
}

/** 追加一条（或几条）别名。写失败不抛 —— 钩子是加分项，不该把写记忆搞挂。 */
export function recordAliases(
  dir: string,
  entryId: string,
  asks: string[],
  by = '她',
): { saved: string[]; skipped: string[] } {
  const id = String(entryId ?? '').trim();
  const clean = cleanAsks(asks);
  if (!id || clean.length === 0) return { saved: [], skipped: clean };
  try {
    mkdirSync(dir, { recursive: true });
    const row: AliasRow = { at: new Date().toISOString(), entryId: id, ask: clean, by };
    appendFileSync(aliasesPath(dir), JSON.stringify(row) + String.fromCharCode(10), 'utf8');
  } catch {
    return { saved: [], skipped: clean };
  }
  return { saved: clean, skipped: [] };
}

/** 读全表：entryId → 最新那组 ask（后写的覆盖先写的，只追加不删行） */
export function loadAliases(dir: string): Map<string, string[]> {
  const out = new Map<string, string[]>();
  const file = aliasesPath(dir);
  if (!dir || !existsSync(file)) return out;
  let text = '';
  try {
    text = readFileSync(file, 'utf8');
  } catch {
    return out;
  }
  for (const line of text.split(String.fromCharCode(10))) {
    if (!line.trim()) continue;
    try {
      const row = JSON.parse(line) as AliasRow;
      const id = String(row?.entryId ?? '').trim();
      const asks = cleanAsks(row?.ask);
      if (id && asks.length) out.set(id, asks);
    } catch {
      /* 坏行跳过：钩子表不是数据库 */
    }
  }
  return out;
}

/** 文件指纹（mtime+size），给调用方做「变了才重读」的缓存键 */
export function aliasesStamp(dir: string): string {
  try {
    const st = statSync(aliasesPath(dir));
    return `${st.mtimeMs}:${st.size}`;
  } catch {
    return '';
  }
}

export type AliasMatch = { id: string; ask: string; strong: boolean };

/**
 * 查询 → 命中的条目 id（最多 limit 个，按「强命中优先、说法越长越优先」排）。
 *
 * 强命中：查询里**包含**某个说法（「冰美式」⊂「你记得我喜欢喝冰美式吗」）。
 * 弱命中：查询是那个说法的子串，且查询 ≥3 字（「冰美式」⊂「我今天想喝冰美式咖啡」的信号反了，
 *        这种只在查询足够长时才信 —— 太短的查询谁都能包含）。
 */
export function matchAliases(map: Map<string, string[]>, query: string, limit = 2): AliasMatch[] {
  const q = normalizeAsk(query);
  if (q.length < 2 || map.size === 0) return [];
  const strong: AliasMatch[] = [];
  const weak: AliasMatch[] = [];
  for (const [id, asks] of map) {
    let bestStrong: AliasMatch | null = null;
    let bestWeak: AliasMatch | null = null;
    for (const a of asks) {
      const n = normalizeAsk(a);
      if (n.length < 2) continue;
      if (q.includes(n)) {
        if (!bestStrong || n.length > normalizeAsk(bestStrong.ask).length) bestStrong = { id, ask: a, strong: true };
      } else if (n.includes(q) && q.length >= 3) {
        if (!bestWeak || n.length > normalizeAsk(bestWeak.ask).length) bestWeak = { id, ask: a, strong: false };
      }
    }
    if (bestStrong) strong.push(bestStrong);
    else if (bestWeak) weak.push(bestWeak);
  }
  const byLen = (a: AliasMatch, b: AliasMatch): number => normalizeAsk(b.ask).length - normalizeAsk(a.ask).length;
  return [...strong.sort(byLen), ...weak.sort(byLen)].slice(0, Math.max(0, limit));
}
