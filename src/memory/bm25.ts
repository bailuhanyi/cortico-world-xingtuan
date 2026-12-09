/**
 * 中文 BM25 检索模块（零依赖，纯 ESM TypeScript）。
 *
 * 适用场景：Coo 扩展的内存/知识片段检索 —— 输入若干带 id 的文本片段，
 * 建好索引后用查询词做 BM25 打分排序，分数归一化到 0~1，便于跟其它信号比较。
 *
 * 为什么这样算：
 * - 中文没有天然空格分词，用 2-gram（相邻两字）切分，能兼顾召回与区分度；
 *   单字成句时保留单字，避免整句被切没。
 * - 英文/数字按空白与标点拆词并转小写，统一大小写。
 * - 停用表去掉“的 了 呢…”这类高频无信息量词，减少噪声。
 * - 去重保序：一个片段里同一个 2-gram 只算一次（布尔型 TF），保序保证结果可复现。
 *
 * BM25 公式（Okapi）：对查询里的每个词 t：
 *   idf(t) = ln(1 + (n - df(t) + 0.5) / (df(t) + 0.5))
 *   score += idf(t) * (tf·(k1+1)) / (tf + k1·(1 - b + b·len/avgLen))
 * tf 为 1（已去重），len 为去重后的词数。
 */

import { tokenize } from './text.ts';
export { tokenize } from './text.ts';

/**
 * 输入：任意文本（中英混排）。
 * 输出：去重保序的词数组。
 *
 * 规则：
 * - 连续的汉字序列按 2-gram 切；若整段只剩一个汉字则保留该单字。
 * - 其余部分（英文/数字/其它文字）按标点与空白拆词并转小写。
 * - 剔除停用表中的词。
 * - 去重且保持首次出现的顺序。
 */
/** 索引结构：文档元信息 + 文档频率 + 每文档的 TF（布尔型，值为 1 或 0）。 */
export type Bm25Index = {
  docs: { id: string; len: number }[];
  df: Map<string, number>;
  tf: Map<string, Map<string, number>>;
  avgLen: number;
  n: number;
};

/**
 * 输入：文档列表，每项 { id, text }。
 * 输出：Bm25Index。空输入时 n=0、avgLen=0。
 *
 * 建索引时对每篇文档做 tokenize 去重计数，统计每个词的文档频率；
 * 平均长度 avgLen 用各文档去重后的词数计算（与打分公式里的 len 保持一致）。
 */
export function buildIndex(docs: { id: string; text: string }[]): Bm25Index {
  const index: Bm25Index = {
    docs: [],
    df: new Map(),
    tf: new Map(),
    avgLen: 0,
    n: docs.length,
  };
  let totalLen = 0;

  for (const doc of docs) {
    const tokens = tokenize(doc.text);
    const len = tokens.length;
    index.docs.push({ id: doc.id, len });
    totalLen += len;

    // 每篇文档一个 TF 表：词 → 1（布尔型，已去重）。
    const docTf = new Map<string, number>();
    for (const tok of tokens) {
      docTf.set(tok, 1);
      // 首次出现该词的文档才计数，保证 df 正确。
      if (!index.df.has(tok)) {
        index.df.set(tok, 0);
      }
    }
    for (const tok of docTf.keys()) {
      index.df.set(tok, (index.df.get(tok) ?? 0) + 1);
    }
    index.tf.set(doc.id, docTf);
  }

  index.avgLen = docs.length > 0 ? totalLen / docs.length : 0;
  return index;
}

/**
 * 输入：索引、查询串、返回条数 topK，可选 BM25 参数 k1（默认 1.2）与 b（默认 0.75）。
 * 输出：按分数降序的前 topK 条 { id, score }。
 *
 * 打分：对查询 tokenize 后逐词累加 BM25 分数（见文件头公式）。
 * 归一化：用本轮最高分作除数把分数压到 0~1；最高分为 0（无命中）时返回空数组。
 */
export function searchBm25(
  index: Bm25Index,
  query: string,
  topK: number,
  k1: number = 1.2,
  b: number = 0.75
): { id: string; score: number }[] {
  if (index.n === 0) return [];
  const queryTokens = tokenize(query);
  if (queryTokens.length === 0) return [];

  const idfCache = new Map<string, number>();
  const idf = (term: string): number => {
    if (!idfCache.has(term)) {
      const df = index.df.get(term) ?? 0;
      // 词不在任何文档里时 df=0，按公式算出接近 0 的小值（不直接跳过，
      // 保持“查询词全部命中不了”时分数可比较）。
      idfCache.set(term, Math.log(1 + (index.n - df + 0.5) / (df + 0.5)));
    }
    return idfCache.get(term)!;
  };

  const scores = new Map<string, number>();
  for (const doc of index.docs) {
    let score = 0;
    for (const term of queryTokens) {
      const docTf = index.tf.get(doc.id);
      const tf = docTf?.get(term) ?? 0;
      if (tf === 0) continue;
      const denom = tf + k1 * (1 - b + (b * doc.len) / (index.avgLen || 1));
      score += idf(term) * ((tf * (k1 + 1)) / denom);
    }
    if (score > 0) scores.set(doc.id, score);
  }

  if (scores.size === 0) return [];

  // 归一化：除以本轮最高分。
  let max = 0;
  for (const s of scores.values()) if (s > max) max = s;

  const ranked = [...scores.entries()]
    .map(([id, score]) => ({ id, score: score / max }))
    .sort((a, b) => b.score - a.score);

  return ranked.slice(0, topK);
}

/**
 * 输入：查询串、目标文本、可选的人名/别名表 names。
 * 输出：names 中任一名字同时出现在 query 和 text 里 → 返回 0.1，否则 0。
 *
 * 用途：人名精确命中是强信号，给 0.1 的固定加成，让含名字的片段在排序里
 * 略占优势（该值小于 1，不会压过真正的 BM25 区分度）。
 */
export function exactBonus(query: string, text: string, names?: string[]): number {
  if (!names || names.length === 0) return 0;
  for (const name of names) {
    if (name !== "" && query.includes(name) && text.includes(name)) {
      return 0.1;
    }
  }
  return 0;
}
