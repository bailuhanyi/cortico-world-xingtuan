/**
 * rerank.ts —— 回想召回的重排层
 *
 * 为什么要有这一层（2026-10-28 实测依据，见 `团队产出/18-回想质量实测报告_20261028.md`）：
 *  1. `search.ts` 的种子分是 `0.35 * lex + bonus`，配上 `minScore=0.30` 等价于
 *     「只放行近乎原句的条目」→ 30 条真实消息里该想起的 10 条只抓到 5 条。
 *  2. 漏掉的那 5 条，正确条目 **10/10 都在候选池里**，只是被「这条消息自己」
 *     （cov=1.00，随后被回声闸丢掉）挤到第 2~5 名。
 *  所以正确做法不是调绝对阈值，而是换顺序：
 *    多路召回 → 剔掉回声 → 按「覆盖了消息里多少信息量」重排 → 再交给四道闸。
 *
 * 覆盖度定义：cov = Σ idf(共享 bigram) / Σ idf(消息的全部 bigram)，idf = log(1 + N/df)。
 * 网格实测（30 条真实消息、A∩B 人工共识）：covMin=0.25、cap=2 时
 *   抓到 9/10（原 5/10）· 注入 15/30（原 11/30）· pick 精度 48%（原 55%）。
 *
 * v0.6.16（2026-10-30）改了三处，都是「候选池扩容」这条线：
 *   1. 池阶段不再执行「同区最多 2 条」（poolRegionCap 默认 0）—— 它曾把真答案挤在池外。
 *   2. 多样性挪到输出（diversifyByRegion，默认同区 2 条）：它是输出口味，不是召回门槛。
 *   3. cov 按**分句** bigram 算（clauseBigrams）：跨标点粘出来的「了你」不算信息。
 */

import type { Entry } from './store.ts';
import { inWindow, type TimeWindow } from './timequery.ts';
import { buildSearchIndex, search, type Hit, type SearchIndex, type SceneCtx } from './search.ts';
import { matchAliases } from './aliases.ts';
import type { MoodCtx } from './emotion.ts';
import { bigrams, clauseBigrams, isContentBigram, normForEcho, sharedBigrams } from './gate.ts';
import { dfTable as makeDfTable } from './text.ts';

const dfCache = new WeakMap<Entry[], Map<string, number>>();

/**
 * 覆盖度用哪套 bigram（v0.6.16，2026-10-30）。
 *
 * 'clause'（默认）：gate.clauseBigrams —— 不跨标点成词。「…联网了，你…」与
 *   「…关掉了，你…」不再共享一个「了你」（跨分句接头的假信息）。
 * 'merged'：老口径（normForEcho 先删标点再切）。留它是为了出事一键回滚，
 *   也为了让 Step 3 网格能对拍两种口径（`setCovMode('merged')`）。
 */
export type CovMode = 'clause' | 'merged';
let COV_MODE: CovMode = 'clause';
export function setCovMode(mode: CovMode): void {
  COV_MODE = mode === 'merged' ? 'merged' : 'clause';
}
/** 按当前口径取 bigram（cov 用；回声/噪音闸仍用 gate.bigrams）。 */
function covGrams(s: string): Set<string> {
  const grams = COV_MODE === 'merged' ? bigrams(s) : clauseBigrams(s);
  return new Set([...grams].filter(isContentBigram));
}

/** bigram → 文档频次（按 entries 数组缓存，数组同一实例只算一次） */
export function dfTable(entries: Entry[]): Map<string, number> {
  const hit = dfCache.get(entries);
  if (hit) return hit;
  const df = makeDfTable(entries, (text) => bigrams(text));
  dfCache.set(entries, df);
  return df;
}

export type PoolOpts = {
  lengthPenalty?: boolean;
  recencyHalfLifeDays?: number;
  selfNarrativeCovMin?: number;
  onDecision?: (hit: Hit, stage: string, reason: string) => void;
  /** 主查询召回条数（默认 12） */
  poolTopK?: number;
  /**
   * 候选池阶段「同 region 最多几条」（默认 0 = 不限）。
   *
   * v0.6.16：老口径固定 2（`search()` 的默认值），这是 3/150 召不回的第二个死因 ——
   * 真答案在同区排第 3，池阶段就被跳过，covMin 再松也回不来。
   * 默认 0 只影响**候选池**；最终输出仍由 regionCap（默认 2）管多样性。
   * 想回到老口径：`poolRegionCap: 2`。
   */
  poolRegionCap?: number;
  /**
   * 稀有词救援通道的同区上限（默认跟 `poolRegionCap` 一样）。
   *
   * 为什么要单独留：主路（整句）和救援路（正文里最稀的 2 个 bigram）作用不同 ——
   * 主路放大候选会把「词面更接近但其实换了件事」的条目一起带进来（实测冻结集 1 题被翻），
   * 救援路放大的才是「主路没召到的真答案」。分开扫才知道该松哪条。
   */
  rareRegionCap?: number;
  /** 每个稀有词再召几条（默认 5） */
  rareTopK?: number;
  /** 稀有词上限 df（默认 8） */
  rareMaxDf?: number;
  /** 是否剔除「消息自己」（默认 true） */
  stripEcho?: boolean;
  /** 覆盖度门槛（默认 0.25） */
  covMin?: number;
  /** 最终留几条（默认 2） */
  cap?: number;
  /** 现成索引，省一次建索引 */
  index?: SearchIndex;
  /** 额外查询（例如剥掉时间/疑问虚词后的「核心查询」），一起召回后合并 */
  queries?: string[];
  primaryQuery?: string;
  /** 时间窗（问「昨天」就只给昨天的）；窗里一条都没有时自动退回不筛 */
  within?: TimeWindow | null;
  /** 场景锚（2026-10-30）：当前消息所在会话 / 时段，交给 search 加权 */
  scene?: SceneCtx;
  /** 心情一致召回（2026-10-30 晚）：当前心情方向，交给 search 的弱先验 */
  mood?: MoodCtx;
  /** 心情一致召回系数（0 = 关） */
  moodWeight?: number;
  /** 图扩散加成系数（默认 SPREAD_FACTOR；网格扫参用，见 search.ts） */
  spreadFactor?: number;
  /** 区域收窄口径（默认取 search 的模块值 soft）；`'hard'` = 0.6.15 老口径，对拍/回滚用 */
  regionMode?: 'soft' | 'hard';
  /**
   * 输出阶段「同 region 最多几条」（默认 2；`0` = 不限）。
   *
   * v0.6.16：这条约束原来在 `search()` 的**候选池**阶段生效（同区第 3 条进不了池，
   * 真答案被挤掉后再也回不来）。现在池阶段不限（`regionCap: 0`），只在最后截断时执行，
   * 和「多样性」这个词的本意对齐 —— 它是输出口味，不是召回门槛。
   */
  regionCap?: number;
  /**
   * 别名钩子（aliases.ts，2026-11-05）：entryId → 「以后会怎么问」的那几个说法。
   * 命中就直接端出来、排在打分结果前面 —— 它不参与覆盖度/多样性（那是给「词面像」用的）。
   */
  aliases?: Map<string, string[]>;
};

export type RerankResult = {
  hits: Hit[];
  poolSize: number;
  echoStripped: number;
  covDropped: number;
};

/** 聚合块 / 人物卡伪条目：整段拼接、可读性差，优先让真人原句上位 */
export function isBlobHit(h: Hit): boolean {
  const id = String((h as unknown as { id?: string }).id || '');
  const text = String(h.text || '');
  return /_(hour|card)_/.test(id) || /\d{4}-\d{2}-\d{2} \d{2}:\d{2}；/.test(text) || /^group:[^ ]+ @ /.test(text);
}

/** 多路召回：主查询 + 正文里最稀有的几个 bigram，不做分数预筛 */
export function recallPool(entries: Entry[], query: string, opts: PoolOpts = {}): Hit[] {
  const poolTopK = opts.poolTopK ?? 12;
  const rareTopK = opts.rareTopK ?? 5;
  const rareMaxDf = opts.rareMaxDf ?? 8;
  const index = opts.index ?? buildSearchIndex(entries);
  const queries = [...new Set([query, opts.primaryQuery, ...(opts.queries ?? [])].map((q) => String(q ?? '').trim()).filter(Boolean))];
  if (queries.length === 0 || index.byId.size === 0) return [];
  const merged = new Map<string, Hit>();
  for (const q of queries) {
    for (const h of recallPoolOne(entries, q, index, { poolTopK, rareTopK, rareMaxDf, poolRegionCap: opts.poolRegionCap, rareRegionCap: opts.rareRegionCap, regionMode: opts.regionMode, scene: opts.scene, mood: opts.mood, moodWeight: opts.moodWeight, spreadFactor: opts.spreadFactor })) {
      const prev = merged.get(h.id);
      if (!prev || (h.lex ?? 0) > (prev.lex ?? 0)) merged.set(h.id, h);
    }
  }
  const all = [...merged.values()];
  if (!opts.within) return all;
  const kept = all.filter((h) => inWindow(h.t, opts.within));
  return kept.length > 0 ? kept : all;
}

/** 单查询召回（主路 + 稀有 bigram 路）。 */
function recallPoolOne(
  entries: Entry[],
  query: string,
  index: SearchIndex,
  opts: { poolTopK: number; rareTopK: number; rareMaxDf: number; poolRegionCap?: number; rareRegionCap?: number; regionMode?: 'soft' | 'hard'; scene?: SceneCtx; mood?: MoodCtx; moodWeight?: number; spreadFactor?: number },
): Hit[] {
  const { poolTopK, rareTopK, rareMaxDf, scene, mood, moodWeight, spreadFactor } = opts;
  const poolRegionCap = opts.poolRegionCap ?? 0;
  const rareRegionCap = opts.rareRegionCap ?? poolRegionCap;
  const df = dfTable(entries);
  // poolRegionCap 默认 0 —— 候选池阶段**不要**「同区最多 2 条」（v0.6.16）。
  // 老口径在这里就把真答案挤掉了：池里同区已有 2 条 → 第 3 条（往往才是答案）根本不进池，
  // 后面 covMin 再松也回不来。多样性约束改在 recallReranked 的输出阶段做。
  let raw = search(entries, query, { index, topK: poolTopK, minScore: 0, scene, mood, moodWeight, spreadFactor, regionCap: poolRegionCap, regionMode: opts.regionMode });
  const rare = [...new Set(bigrams(query))]
    .filter((g) => g.length === 2 && (df.get(g) || 0) > 0 && (df.get(g) || 0) <= rareMaxDf)
    .sort((a, b) => (df.get(a) || 0) - (df.get(b) || 0))
    .slice(0, 2);
  for (const g of rare) {
    try {
      raw = raw.concat(search(entries, g, { index, topK: rareTopK, minScore: 0, scene, mood, moodWeight, spreadFactor, regionCap: rareRegionCap, regionMode: opts.regionMode }));
    } catch {
      /* 单词检索失败不影响主路 */
    }
  }
  const seen = new Set<string>();
  return raw.filter((h) => (seen.has(h.id) ? false : (seen.add(h.id), true))).filter((h) => !isBlobHit(h));
}

/** 剔掉「这条消息自己」：归一后相等/互相包含，或 bigram Jaccard ≥ 0.8 */
export function stripEchoHits(hits: Hit[], query: string): Hit[] {
  const qn = normForEcho(query);
  const qg = bigrams(qn);
  return hits.filter((h) => {
    const tn = normForEcho(String(h.text || ''));
    if (!tn) return true;
    if (tn === qn) return false;
    if (qn.length >= 8 && (tn.includes(qn) || qn.includes(tn))) return false;
    const tg = bigrams(tn);
    const sh = sharedBigrams(qg, tg);
    return sh / (qg.size + tg.size - sh || 1) < 0.8;
  });
}

/**
 * 变体命中的覆盖率权重（<1）：变体只该「补召回」，不该跟原话一样「定序」。
 *
 * 2026-10-30 青实测报的一条：她搜「记忆星团 更新 影响」，工具把「记忆」展开成「想起来」，
 * 而「想起来」的两个 bigram 里「起来」全库没有出现过 —— cov 的分母只算 df>0 的 bigram，
 * 于是这一路把 10-27 群里一句「…是否会想起那个会说杂鱼的小蛋糕」算成 **cov = 1.000**，
 * 压过原话命中（同一句对原话的 cov 是 0）排到第一。
 *
 * 0.75 的口径：原话命中的 cov 永远优先于「只靠变体命中」的同等覆盖；
 * 但变体 1.000 × 0.75 = 0.75 仍然远高于默认 covMin（0.18/0.25），所以「换个说法」照样能召回来。
 */
const VARIANT_COV_WEIGHT = 0.75;

/**
 * 单条文本对 query 的覆盖度（与 coverageRank 同一口径）。
 *
 * 为什么不复用 coverageRank：语义兜底（v0.6.18）只需要问一句「主路这条有多像」，
 * 拿它和一个门槛比 —— 不想为了问这一句去跑整张表的 df 排序。
 */
export function coverageOf(entries: Entry[], text: string, query: string, extraQueries: string[] = []): number {
  const df = dfTable(entries);
  const N = entries.length;
  const idf = (g: string): number => Math.log(1 + N / Math.max(1, df.get(g) || 0));
  const queries = [...new Set([query, ...extraQueries].map((q) => String(q ?? '').trim()).filter(Boolean))];
  const grams = queries.map((q) => [...new Set(covGrams(q))]);
  if (grams.every((g) => g.length === 0)) return 0;
  const hg = covGrams(String(text || ''));
  let cov = 0;
  grams.forEach((qg, qi) => {
    if (qg.length === 0) return;
    const total = qg.reduce((s, g) => s + idf(g), 0) || 1e-6;
    let c = 0;
    for (const g of qg) if (hg.has(g)) c += idf(g);
    const weighted = (c / total) * (qi === 0 ? 1 : VARIANT_COV_WEIGHT);
    if (weighted > cov) cov = weighted;
  });
  return cov;
}

/** 按覆盖度重排；只留下 cov ≥ covMin 的 */
export function coverageRank(entries: Entry[], hits: Hit[], query: string, covMin = 0.25, extraQueries: string[] = [], opts: Pick<PoolOpts, 'lengthPenalty' | 'recencyHalfLifeDays' | 'selfNarrativeCovMin'> = {}): Hit[] {
  if (hits.length === 0) return [];
  const entryById = new Map(entries.map((entry) => [entry.id, entry]));
  const now = Date.now();
  const df = dfTable(entries);
  const N = entries.length;
  const idf = (g: string): number => Math.log(1 + N / Math.max(1, df.get(g) || 0));
  const queries = [...new Set([query, ...extraQueries].map((q) => String(q ?? '').trim()).filter(Boolean))];
  // 覆盖度按**分句** bigram 算（gate.clauseBigrams）：不跨标点成词。
  // 旧口径下「…联网了，你…」会与「…关掉了，你…」共享「了你」，凭空多覆盖一个 gram。
  const grams = queries.map((q) => [...new Set(covGrams(q))]);
  if (grams.every((g) => g.length === 0)) return [];
  const scored = hits.map((h) => {
    const hg = covGrams(String(h.text || ''));
    let cov = 0;
    grams.forEach((qg, qi) => {
      if (qg.length === 0) return;
      const total = qg.reduce((s, g) => s + idf(g), 0) || 1e-6;
      let c = 0;
      for (const g of qg) if (hg.has(g)) c += idf(g);
      // 第 0 路是原话，不打折；其它路是变体，按 VARIANT_COV_WEIGHT 折
      const weighted = (c / total) * (qi === 0 ? 1 : VARIANT_COV_WEIGHT);
      if (weighted > cov) cov = weighted;
    });
    const entry = entryById.get(h.id);
    const narrativeMin = opts.selfNarrativeCovMin !== undefined && !entry?.pin
      && (h.src?.chat === '她自己' || h.region === 'self') && String(h.text || '').length > 55
      ? Math.max(covMin, opts.selfNarrativeCovMin) : covMin;
    const lengthFactor = opts.lengthPenalty ? 1 / (1 + Math.max(0, hg.size - 40) / 140) : 1;
    const occurredAt = Date.parse(entry?.t ?? h.t);
    const ageDays = Number.isFinite(occurredAt) ? Math.max(0, now - occurredAt) / 86_400_000 : 0;
    const halfLifeDays = opts.recencyHalfLifeDays;
    const recencyFactor = halfLifeDays !== undefined && Number.isFinite(halfLifeDays) && halfLifeDays > 0
      ? 0.72 + 0.28 * Math.exp(-ageDays / halfLifeDays) : 1;
    return { h, cov, narrativeMin, score: cov * lengthFactor * recencyFactor };
  });
  return scored
    .filter((x) => x.cov >= x.narrativeMin)
    .sort((a, b) => b.score - a.score || (b.h.final ?? 0) - (a.h.final ?? 0))
    .map((x) => x.h);
}

/**
 * 输出阶段多样性：同 region 最多 `perRegion` 条，最多取 `cap` 条。
 *
 * 为什么从 `search()` 挪出来（v0.6.16）：它原来是**池**阶段的硬过滤 ——
 * 同区前两条一旦占位，答案第三条在打分前就没了。多样性是「最终给出去看什么」的口味，
 * 应该只决定**输出**，不该决定**候选**。默认 perRegion=2，与老口径的最终效果一致；
 * cap=2（线上默认）时这条约束根本不会触发，cap 3+ 才起作用。
 */
export function diversifyByRegion(hits: Hit[], cap: number, perRegion = 2): Hit[] {
  const n = Math.max(0, Math.floor(cap));
  if (n === 0 || hits.length === 0) return [];
  if (!(perRegion > 0)) return hits.slice(0, n);
  const out: Hit[] = [];
  const count = new Map<string, number>();
  for (const h of hits) {
    const c = count.get(h.region) ?? 0;
    if (c >= perRegion) continue;
    count.set(h.region, c + 1);
    out.push(h);
    if (out.length >= n) break;
  }
  return out;
}

/** 完整流程：多路召回 → 剔回声 → 覆盖度重排（截断到 cap）→ 别名钩子置顶 */
export function recallReranked(entries: Entry[], query: string, opts: PoolOpts = {}): RerankResult {
  const pool = recallPool(entries, query, opts);
  const stripped = opts.stripEcho === false ? pool : stripEchoHits(pool, query);
  const primaryQuery = String(opts.primaryQuery ?? '').trim();
  const usePrimary = Boolean(primaryQuery && primaryQuery !== query.trim());
  const coverageQuery = usePrimary ? primaryQuery : query;
  const coverageQueries = usePrimary ? [] : opts.queries ?? [];
  const ranked = coverageRank(entries, stripped, coverageQuery, opts.covMin ?? 0.25, coverageQueries, opts);
  const cap = opts.cap ?? 2;
  const hits = diversifyByRegion(ranked, cap, opts.regionCap ?? 2);
  // 别名钩子（2026-11-05）：写记忆时记下的「以后会怎么问」。命中就排在所有打分结果前面，
  // 且**不过覆盖度闸** —— 覆盖度是「字面像不像」的度量，而钩子命中的依据是「她自己说会这么问」。
  // 注意：它仍然要过 world.ts 里的隐私/回声/跨会话闸。
  const aliasCandidates = aliasHitsFor(entries, query, opts.aliases);
  const allowedAliases = opts.selfNarrativeCovMin === undefined ? aliasCandidates
    : coverageRank(entries, aliasCandidates, coverageQuery, 0, coverageQueries, { selfNarrativeCovMin: opts.selfNarrativeCovMin });
  const allowedAliasIds = new Set(allowedAliases.map((hit) => hit.id));
  const aliasHits = aliasCandidates.filter((hit) => allowedAliasIds.has(hit.id));
  if (opts.onDecision) {
    const strippedIds = new Set(stripped.map((hit) => hit.id));
    const rankedIds = new Set(ranked.map((hit) => hit.id));
    const outputIds = new Set([...hits, ...aliasHits].map((hit) => hit.id));
    for (const hit of pool) opts.onDecision(hit, 'retrieval', !strippedIds.has(hit.id) ? 'echo' : !rankedIds.has(hit.id) ? 'coverage' : !outputIds.has(hit.id) ? 'rank-limit' : 'candidate');
    for (const hit of aliasCandidates) opts.onDecision(hit, 'alias', allowedAliasIds.has(hit.id) ? 'candidate' : 'coverage');
  }
  if (aliasHits.length === 0) {
    return {
      hits,
      poolSize: pool.length,
      echoStripped: pool.length - stripped.length,
      covDropped: stripped.length - ranked.length,
    };
  }
  const seen = new Set(aliasHits.map((h) => h.id));
  const merged = [...aliasHits, ...hits.filter((h) => !seen.has(h.id))].slice(0, Math.max(cap, aliasHits.length));
  return {
    hits: merged,
    poolSize: pool.length,
    echoStripped: pool.length - stripped.length,
    covDropped: stripped.length - ranked.length,
  };
}

/** 由 Entry 造一个「钩子命中」的 Hit：分数固定为 1（高于一切打分结果），并打上 alias 标记。 */
function aliasHitOf(e: Entry, ask: string): Hit {
  return {
    id: String(e.id),
    text: String(e.text ?? ''),
    region: String(e.region ?? 'fact'),
    level: String(e.level ?? 'normal'),
    weight: Number(e.weight ?? 1),
    hits: Number(e.hits ?? 0),
    t: String(e.t ?? ''),
    gua: Number((e as { gua?: number }).gua ?? 0),
    src: e.src,
    rev: e.rev, derivation: e.derivation, tags: e.tags, batch: e.batch,
    tConf: (e as { tConf?: number }).tConf,
    lex: 0,
    seed: 1,
    nodeW: 1,
    guaPenalty: 1,
    suppress: 1,
    regionBoost: 1,
    grounding: 1,
    spread: 0,
    moodBias: 1,
    final: 1,
    alias: true,
    // 记下是哪个说法命中的 —— 只进日志/调试，不参与打分（Hit 是宽松结构，加字段不破坏下游）
    ...({ aliasAsk: ask } as Record<string, unknown>),
  } as Hit;
}

function aliasHitsFor(entries: Entry[], query: string, aliases?: Map<string, string[]>): Hit[] {
  if (!aliases || aliases.size === 0) return [];
  const matches = matchAliases(aliases, query, 2);
  if (matches.length === 0) return [];
  const byId = new Map(entries.map((e) => [String(e.id), e]));
  const out: Hit[] = [];
  for (const m of matches) {
    const e = byId.get(m.id);
    // 只认仍然生效的条目（pending / archived / rejected 不因为钩子复活）
    if (!e) continue;
    const state = (e as { state?: string }).state;
    if (e.invalid || e.hidden || (state !== undefined && state !== 'active')) continue;
    out.push(aliasHitOf(e, m.ask));
  }
  return out;
}
