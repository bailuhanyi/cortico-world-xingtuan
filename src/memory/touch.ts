/**
 * touch.ts —— 复习回路（W10，2026-10-29）
 *
 * 要解决的问题（25 号 §1 + 37 号 §0.3）：
 *   库里有 1733 条记忆，但**没有「被再次想到」这件事**。
 *   `hits` 只记「真的注入进提示词」（今天 260 次召回只碰了 103 个条目 = 5.9% 的库），
 *   `lastHitAt` 只填了 33 条。剩下 95% 的记忆永远不会收到任何「你还记得吗」的信号，
 *   于是 `search.ts:103-111` 的 exp 衰减只能一路降到底 —— 这就是"记忆会淡"却"永不回温"的根因。
 *
 * 搬自 SurfCore `src/memory-card.js`：
 *   - `touchMemories()`  :1259-1275（用当前消息去"碰"记忆，命中就刷新 lastSeenAt + recallCount+1）
 *   - `textTokens()`     :1062-1077（中文 2-gram 滑窗 + 停用表）
 *
 * **但判据换掉了**。SurfCore 是裸 `includes()` 匹配、无 idf、最多碰 5 条，后果是
 * 「一个」「今天」这种高频 bigram 到处命中 —— 跟我们 `gua.ts:142 shouldMerge` 把
 * `@我 叫妈妈` 误合并成磁铁是同一个病。这里改成**判别性判据**：
 *   只认 df ≤ DF_MAX（默认 8）的稀有 bigram，且至少要同时命中 2 个才算碰到
 *   （跟 `gate.ts:118 hasDiscriminativeShare` 一个路子，df 表构造口径也一样）。
 *
 * 不在这里做的事：不写盘（调用方拿到 touched 后自己 saveEntries）、
 * 不改 level / imp / hits（只动 lastSeenAt + recallCount 两个字段）。
 *
 * 纯 ESM TypeScript、零依赖、零模型调用。
 */
import type { Entry } from './store.ts';
import { bigrams, isContentBigram } from './gate.ts';

/**
 * 停用 bigram 表。
 *
 * 来源两处合流：SurfCore `textTokens` 的停用表（:1062-1077）+ 我们自己语料里
 * 高频到没有信息量的口语 2-gram。命中这里的不进候选 —— 不是因为它们不该匹配，
 * 而是因为它们**什么都匹配**，进了候选只会把真实信号淹掉。
 */
export const TOKEN_STOP: ReadonlySet<string> = new Set([
  // SurfCore 原表
  '一个', '这个', '那个', '就是', '什么', '怎么', '可以', '不是', '没有', '还是',
  '已经', '我们', '你们', '他们', '自己', '现在', '今天', '明天', '昨天', '然后',
  '因为', '所以',
  // 我们语料补充（群聊/桌宠高频，实测无区分度）
  '哈哈', '呵呵', '一下', '一点', '有点', '时候', '这样', '那样', '知道', '觉得',
  '可能', '应该', '真的', '东西', '事情', '问题', '时候', '好像', '感觉', '直接',
  '其实', '但是', '而且', '如果', '还有', '也就', '这是', '那是', '不是',
]);

/** 稀有 bigram 的 df 上限：df ≤ 8 就算"判别性"（与 gate.ts 的 maxCount 默认口径一致）。 */
export const DF_MAX = 8;

/**
 * 纯 ASCII 的 2 字符 bigram 一律不用。
 *
 * 实测踩到的坑：「IceSnow 的报错」经归一化变成 `icesnow的报错`，滑窗会切出 `w的`、`ow`、`sn` 这种
 * 跨词垃圾；而 `ow` 在英文词 `low`/`now`/`show` 里到处都是 —— 结果一句话碰中了
 * 「我也是说你拉了就是 low 的意思」。中文 bigram 有语义，拉丁 2 字母没有，直接排除。
 */
const LATIN_BIGRAM_RE = /^[a-z0-9]{1,2}$/;

/** 命中几条判别性 bigram 才算"碰到"（条数下限，防单个词偶合）。 */
export const MIN_TOUCH_SCORE = 2;

/**
 * 加权分下限：`Σ 1/df(token)`。
 *
 * 为什么不用裸计数：df=1 的 bigram 和 df=8 的 bigram 信息量差 8 倍，数数会把它们平等对待。
 * 这里按 1/df 加权，一个只在 1 条记忆里出现过的词就值 1.0，一个在 8 条里出现的只值 0.125。
 * 阈值 0.5 ≈ 「两个 df=4 的词」或「一个 df=2 的词」同时命中。
 */
export const MIN_TOUCH_WEIGHT = 0.5;

/** 一次最多碰几条（SurfCore 也是 5，保持同一数量级，避免一条消息把所有记忆都复习一遍）。 */
export const MAX_TOUCH = 5;

export type DfTable = { n: number; df: Map<string, number> };

export type Touched = {
  id: string;
  text: string;
  /** 命中的判别性 bigram 条数 */
  score: number;
  /** 加权分 Σ 1/df */
  weight: number;
  /** 具体命中了哪几个 */
  tokens: string[];
};

export type TouchResult = {
  /** 真被碰到的条目（已就地改写 lastSeenAt / recallCount） */
  touched: Touched[];
  /** 当前消息里可用于匹配的判别性 bigram */
  tokens: string[];
  /** 扫了多少条有效记忆 */
  scanned: number;
  /** 候选（score ≥ MIN_TOUCH_SCORE）有多少条，未截断前 */
  candidates: number;
};

/**
 * 建 df 表：只统计有效（非 invalid / 非 hidden）条目的前 200 字。
 * 口径与 `gate.ts` 的 `dfTable()` 完全一致，将来若合并成一份直接把 gate 的导出即可。
 */
export function buildDfTable(entries: Iterable<Entry>): DfTable {
  const df = new Map<string, number>();
  let n = 0;
  for (const e of entries) {
    if (!e || e.invalid || e.hidden) continue;
    n += 1;
    for (const g of bigrams(String(e.text || '').slice(0, 200))) df.set(g, (df.get(g) || 0) + 1);
  }
  return { n: Math.max(1, n), df };
}

/**
 * 从一句话里取「判别性 bigram」：df ≤ dfMax 且至少被 1 条记忆包含（df ≥ 1）。
 * 纯函数，不建表也可以传表进来复用。
 */
export function discriminativeTokens(text: string, table: DfTable, dfMax = DF_MAX): string[] {
  const out: string[] = [];
  for (const g of bigrams(text)) {
    if (!isContentBigram(g)) continue;
    if (TOKEN_STOP.has(g)) continue;
    if (LATIN_BIGRAM_RE.test(g)) continue;
    const d = table.df.get(g) || 0;
    if (d >= 1 && d <= dfMax) out.push(g);
  }
  return out;
}

/**
 * 用一句话去"碰"记忆。
 *
 * @param entries 全量记忆（**会被就地改写** lastSeenAt / recallCount）
 * @param text    当前消息（她的回复 / 用户新消息都行，建议用用户那条）
 * @param now     毫秒时间戳，默认 Date.now()
 * @param opts    table 可复用；dfMax / minScore / maxTouch 可覆盖；dryRun=true 只算不写
 */
export function touchMemories(
  entries: Entry[],
  text: string,
  now: number = Date.now(),
  opts?: { table?: DfTable; dfMax?: number; minScore?: number; minWeight?: number; maxTouch?: number; dryRun?: boolean },
): TouchResult {
  const dfMax = opts?.dfMax ?? DF_MAX;
  const minScore = opts?.minScore ?? MIN_TOUCH_SCORE;
  const minWeight = opts?.minWeight ?? MIN_TOUCH_WEIGHT;
  const maxTouch = opts?.maxTouch ?? MAX_TOUCH;
  const table = opts?.table ?? buildDfTable(entries);
  const tokens = discriminativeTokens(text, table, dfMax);

  const empty: TouchResult = { touched: [], tokens, scanned: 0, candidates: 0 };
  if (tokens.length < minScore) return empty;

  // 每个 token 的信息量权重 1/df：df=1 权 1.0，df=8 权 0.125
  const iw = new Map<string, number>();
  for (const t of tokens) iw.set(t, 1 / Math.max(1, table.df.get(t) || 1));

  const at = new Date(now).toISOString();
  const cands: Touched[] = [];
  let scanned = 0;

  for (const e of entries) {
    if (!e || e.invalid || e.hidden) continue;
    scanned += 1;
    const et = bigrams(String(e.text || '').slice(0, 200));
    const hit: string[] = [];
    let weight = 0;
    for (const t of tokens) {
      if (!et.has(t)) continue;
      hit.push(t);
      weight += iw.get(t) || 0;
    }
    if (hit.length >= minScore && weight >= minWeight) {
      cands.push({ id: e.id, text: String(e.text || ''), score: hit.length, weight, tokens: hit });
    }
  }

  // 排序确定性：加权分高者先 → 条数多者先 → id 字典序（不依赖数组顺序，便于复现和单测）
  cands.sort(
    (a, b) => (b.weight - a.weight) || (b.score - a.score) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );
  const touched = cands.slice(0, Math.max(0, maxTouch));

  if (!opts?.dryRun) {
    const byId = new Map(entries.map((e) => [e.id, e]));
    for (const t of touched) {
      const e = byId.get(t.id);
      if (!e) continue;
      e.lastSeenAt = at;
      e.recallCount = Number(e.recallCount || 0) + 1;
    }
  }

  return { touched, tokens, scanned, candidates: cands.length };
}
