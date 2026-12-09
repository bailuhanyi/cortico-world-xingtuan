/**
 * semantic.ts —— 语义兜底与可选 RRF 混合召回（v0.8.32）
 *
 * 主动查询默认融合双路排名；自动回想仅在 semanticAuto 显式开启时融合。
 * RRF 分数只用于排序，final 保持原通道分数；Cross-Encoder 的 sigmoid 分数单独记录。
 *
 * 语义与精排共享最多 300ms 截止时间；精排降级保留合格 RRF，总预算耗尽返回原 lexHits。
 * 低于 SEMANTIC_MIN_COS 的候选必须完成精排并通过显式配置的模型校准阈值。
 * 闸门：回声照剔；语义命中的 `semantic: true` 会让 gate.ts 跳过「共享 bigram 太少 → 噪音」那道闸
 * （换个说法本来就共享不到 bigram，否则这条通道永远过不了 G2）。
 *
 * 纯 ESM TypeScript。
 */
import { join } from 'node:path';
import { existsSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import type { Entry } from './store.ts';
import { normalizeLevel, isActiveEntry } from './store.ts';
import type { Hit } from './search.ts';
import { appendVectors, embedInstalled, embedTexts, loadVectors, semanticTopK, EMBED_MODEL,
  embedStatus, rerankStatus, localInferenceBusy, rerankPairs, rerankMinScore,
  type DegradeReason, type InferenceOptions } from './embed.ts';
import { coverageOf, isBlobHit, stripEchoHits } from './rerank.ts';
import { coreQuery } from './timequery.ts';

/**
 * 余弦门槛（bge-small-zh-v1.5 实测标定，2026-10-30 深夜）。
 *
 * 分数带（同一批真实问句 / 人工改写问句）：
 *   · 人工「换个说法」问句命中真答案：0.54 ~ 0.69
 *   · 真实自动回想问句的随机最高分（相关但换了件事）：0.50 ~ 0.60
 * 两条带重叠，0.55 时噪声太大（64 条弱问句里 51 条会注入、样本多是错的），
 * 0.62 时噪声降到 22/64 —— 仍然不够自动注入，所以**自动回想默认不开这条通道**，
 * 只在「主动查询」那条路上用（她能看原句判断）。
 */
export const SEMANTIC_MIN_COS = 0.62;

/** 主路「很弱」的覆盖度线：低于它就值得让语义通道试一试。 */
export const SEMANTIC_WEAK_COV = 0.35;

/** 自动回想默认不开语义兜底：实测 0.62 阈值下 64 条弱问句仍有 22 条会注入（且多是错的）。 */
export const SEMANTIC_AUTO_DEFAULT = false;

export function rrfFuse(lexHits: Hit[], semHits: Hit[], opts: { k?: number; lexWeight?: number; semWeight?: number } = {}): Hit[] {
  const k = Number.isFinite(opts.k) && opts.k! >= 0 ? opts.k! : 60;
  const lexWeight = Number.isFinite(opts.lexWeight) && opts.lexWeight! >= 0 ? opts.lexWeight! : 1;
  const semWeight = Number.isFinite(opts.semWeight) && opts.semWeight! >= 0 ? opts.semWeight! : 1;
  const merged = new Map<string, Hit>();
  for (const [index, hit] of lexHits.entries()) {
    if (merged.has(hit.id)) continue;
    merged.set(hit.id, { ...hit, semantic: false, lexRank: index + 1, semRank: undefined, rerankScore: undefined,
      rrfScore: lexWeight / (k + index + 1), channel: 'lex' });
  }
  const seen = new Set<string>();
  for (const [index, hit] of semHits.entries()) {
    if (seen.has(hit.id)) continue;
    seen.add(hit.id);
    const lexical = merged.get(hit.id);
    merged.set(hit.id, { ...(lexical ?? hit), lexRank: lexical?.lexRank, semRank: index + 1,
      rerankScore: undefined, rrfScore: (lexical?.rrfScore ?? 0) + semWeight / (k + index + 1),
      channel: lexical ? 'hybrid' : 'sem' });
  }
  return [...merged.values()].sort((left, right) => right.rrfScore! - left.rrfScore!);
}

export type HybridResult = { hits: Hit[]; degradeReason: DegradeReason; rerankDegraded?: DegradeReason };
export type HybridBackend = {
  ready: (rerankEnabled: boolean) => DegradeReason;
  semantic: typeof semanticRescue;
  rerank?: typeof rerankPairs;
  rerankAvailable?: () => boolean;
};

const localBackend: HybridBackend = {
  ready: () => {
    if (localInferenceBusy()) return 'busy';
    if (!embedStatus().available) return 'model_missing';
    return 'ok';
  },
  semantic: semanticRescue,
  rerank: rerankPairs,
  rerankAvailable: () => rerankStatus().available,
};

export async function hybridRecall(entries: Entry[], query: string, lexHits: Hit[], opts: {
  memoryDir: string;
  semanticAuto?: boolean;
  mode?: 'auto' | 'tool';
  primaryQuery?: string;
  stripEcho?: boolean;
  rerankTimeoutMs?: number;
  rerankEnabled?: boolean;
  deadlineMs: number;
  minRerankScore?: number | null;
}, backend: HybridBackend = localBackend): Promise<HybridResult> {
  const fallback = (degradeReason: DegradeReason): HybridResult => ({ hits: lexHits, degradeReason });
  if (opts.mode === 'tool' ? opts.semanticAuto === false : opts.semanticAuto !== true) return fallback('disabled');
  const deadlineMs = Math.min(opts.deadlineMs, Date.now() + 300);
  if (!(deadlineMs > Date.now())) return fallback('timeout');
  try {
    const ready = backend.ready(false);
    if (ready !== 'ok') return fallback(ready);
    let failure: DegradeReason = 'model_missing';
    const inference: InferenceOptions = { deadlineMs, onDegrade: (reason) => { failure = reason; } };
    const bounded = async <Result>(work: () => Promise<Result | null>, end: number): Promise<Result | null> => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        return await Promise.race([Promise.resolve().then(work), new Promise<null>((done) => {
          timer = setTimeout(() => { failure = 'timeout'; done(null); }, Math.max(0, end - Date.now()));
        })]);
      } finally {
        if (timer !== undefined) clearTimeout(timer);
      }
    };
    const semantic = await bounded(() => backend.semantic(entries, query, { ...inference, memoryDir: opts.memoryDir, topK: 12, minCos: 0.50, stripEcho: opts.stripEcho !== false }), deadlineMs);
    if (Date.now() >= deadlineMs) return fallback('timeout');
    if (!semantic) return fallback(failure);
    let fused = rrfFuse(lexHits, semantic.hits);
    let rerankDegraded: DegradeReason | undefined;
    let rerankSucceeded = false;
    if (opts.rerankEnabled && fused.length) {
      if (!backend.rerank || backend.rerankAvailable?.() === false) {
        rerankDegraded = 'model_missing';
      } else {
        const top = fused.slice(0, 12);
        const budget = Number.isFinite(opts.rerankTimeoutMs) ? Math.max(0, opts.rerankTimeoutMs!) : 100;
        const stageDeadline = Math.min(deadlineMs, Date.now() + budget);
        failure = 'error';
        try {
          const scores = stageDeadline > Date.now()
            ? await bounded(() => backend.rerank!(query, top.map((hit) => hit.text), { ...inference, deadlineMs: stageDeadline }), stageDeadline)
            : null;
          if (Date.now() >= stageDeadline) rerankDegraded = 'timeout';
          else if (!scores) rerankDegraded = failure;
          else if (scores.length !== top.length || scores.some((score) => !Number.isFinite(score) || score < 0 || score > 1)) rerankDegraded = 'error';
          else {
            const reranked = top.map((hit, index) => ({ ...hit, rerankScore: scores[index] }))
              .sort((left, right) => right.rerankScore - left.rerankScore || right.rrfScore! - left.rrfScore!);
            fused = [...reranked, ...fused.slice(12)];
            rerankSucceeded = true;
          }
        } catch { rerankDegraded = 'error'; }
      }
    }
    const threshold = opts.minRerankScore === undefined ? rerankMinScore() : opts.minRerankScore;
    const calibrated = threshold !== null && Number.isFinite(threshold) && threshold > 0 && threshold <= 1;
    const hits = fused.filter((hit) => hit.lexRank !== undefined || hit.seed >= SEMANTIC_MIN_COS
      || (calibrated && hit.rerankScore !== undefined && hit.rerankScore >= threshold!));
    if (opts.mode === 'tool' && !rerankSucceeded) {
      const primaryQuery = String(opts.primaryQuery ?? '').trim() || coreQuery(query) || query;
      const semanticCos = new Map(semantic.hits.map((hit) => [hit.id, hit.seed]));
      const coverage = new Map(hits.map((hit) => [hit.id, coverageOf(entries, hit.text, primaryQuery)]));
      hits.sort((left, right) => {
        const delta = right.rrfScore! - left.rrfScore!;
        if (Math.abs(delta) >= 1e-12) return delta;
        const leftCos = semanticCos.get(left.id) ?? 0;
        const rightCos = semanticCos.get(right.id) ?? 0;
        return coverage.get(right.id)! - coverage.get(left.id)!
          || Number(rightCos >= SEMANTIC_MIN_COS) - Number(leftCos >= SEMANTIC_MIN_COS)
          || (rightCos >= SEMANTIC_MIN_COS && leftCos >= SEMANTIC_MIN_COS ? rightCos - leftCos : 0);
      });
    }
    return Date.now() >= deadlineMs ? fallback('timeout') : { hits, degradeReason: 'ok', ...(rerankDegraded ? { rerankDegraded } : {}) };
  } catch {
    return fallback(Date.now() >= deadlineMs ? 'timeout' : 'error');
  }
}

export function vectorFile(memoryDir: string): string {
  return join(memoryDir, 'embeddings.jsonl');
}

/** 向量是由哪个模型算的（换模型必须重算，维度不同、分数带也不同）。 */
export function vectorMetaFile(memoryDir: string): string {
  return join(memoryDir, 'embeddings.meta.json');
}

/** 现有向量文件是不是当前模型的：不是就当空的（重新补）。 */
export function vectorsBelongToCurrentModel(memoryDir: string): boolean {
  const meta = vectorMetaFile(memoryDir);
  if (!existsSync(meta)) return false;
  try {
    const m = JSON.parse(readFileSync(meta, 'utf8')) as { model?: string };
    return String(m?.model || '') === EMBED_MODEL;
  } catch {
    return false;
  }
}

/** 已经有多少条向量（工具/面板只读用；坏行不算）。 */
export function loadVectorCount(memoryDir: string): number {
  return loadVectors(vectorFile(memoryDir)).size;
}

/** 一条语义命中 → Hit（下游闸门/注入只认 Hit 的这些字段）。 */
export function semanticHitOf(e: Entry, cos: number): Hit {
  return {
    id: String(e.id),
    text: String(e.text ?? ''),
    region: String(e.region ?? ''),
    level: normalizeLevel(e.level),
    weight: Number(e.weight) || 1,
    hits: Number(e.hits) || 0,
    t: String(e.t ?? ''),
    gua: Number(e.gua) || 0,
    src: e.src,
    rev: e.rev, derivation: e.derivation, tags: e.tags, batch: e.batch,
    tConf: e.tConf,
    validity: e.validity,
    lex: 0,
    seed: cos,
    nodeW: 1,
    guaPenalty: 1,
    suppress: 1,
    regionBoost: 1,
    grounding: 1,
    spread: 0,
    moodBias: 1,
    final: cos,
    semantic: true,
  };
}

/**
 * 补向量：给还没有向量的有效条目算一遍，追加到 `embeddings.jsonl`。
 * 只在启动预热 / 工具里调用 —— **不要在回想路径里同步补**（几十条会撑爆 300ms 预算）。
 */
export async function backfillVectors(
  entries: Entry[],
  memoryDir: string,
  opts: { batch?: number; limit?: number; onProgress?: (done: number, total: number) => void } = {},
): Promise<{ total: number; added: number; missing: number; failed: string }> {
  if (!embedInstalled()) return { total: 0, added: 0, missing: 0, failed: `模型没装（${memoryDir}）` };
  const file = vectorFile(memoryDir);
  // 换过模型（维度/分数带都不同）→ 旧向量全废，重建
  if (!vectorsBelongToCurrentModel(memoryDir)) {
    try {
      if (existsSync(file)) unlinkSync(file);
    } catch {
      /* 删不掉就靠维度不匹配把分归零 */
    }
    try {
      writeFileSync(vectorMetaFile(memoryDir), JSON.stringify({ model: EMBED_MODEL }) + '\n', 'utf8');
    } catch {
      /* 写不了 meta 不影响补向量 */
    }
  }
  const have = loadVectors(file);
  const valid = entries.filter(isActiveEntry);
  const missing = valid.filter((e) => !have.has(String(e.id)));
  if (!missing.length) return { total: have.size, added: 0, missing: 0, failed: '' };
  const limit = Number.isFinite(opts.limit) ? Number(opts.limit) : missing.length;
  const batchSize = Math.max(1, Math.min(64, opts.batch ?? 16));
  const todo = missing.slice(0, Math.max(0, limit));
  let added = 0;
  for (let i = 0; i < todo.length; i += batchSize) {
    const batch = todo.slice(i, i + batchSize);
    const vecs = await embedTexts(batch.map((e) => String(e.text ?? '')), 'passage');
    if (!vecs || vecs.length !== batch.length) {
      return { total: have.size + added, added, missing: missing.length - added, failed: '向量计算失败' };
    }
    added += appendVectors(file, batch.map((e, j) => ({ id: String(e.id), v: vecs[j] })));
    opts.onProgress?.(added, todo.length);
  }
  return { total: have.size + added, added, missing: missing.length - added, failed: '' };
}

export type SemanticRescue = { hits: Hit[]; cos: number; pool: number };

/**
 * 语义兜底：把 query 和现有向量算余弦，取最像的几条。
 * @returns null = 这条通道不可用（没装模型/没有向量）。空数组 = 可用但都不够像。
 */
export async function semanticRescue(
  entries: Entry[],
  query: string,
  opts: { memoryDir: string; topK?: number; minCos?: number; stripEcho?: boolean } & InferenceOptions,
): Promise<SemanticRescue | null> {
  if (!embedInstalled()) return null;
  if (!vectorsBelongToCurrentModel(opts.memoryDir)) return null; // 旧模型的向量不算数
  const vectors = loadVectors(vectorFile(opts.memoryDir));
  if (!vectors.size) return null;
  const qv = (await embedTexts([query], 'query', opts))?.[0];
  if (!qv) return null;
  const byId = new Map(entries.filter(isActiveEntry).map((e) => [String(e.id), e]));
  const items = [...vectors.entries()].filter(([id]) => byId.has(id)).map(([id, v]) => ({ id, v }));
  if (!items.length) return null;
  const topK = Math.max(1, Math.min(12, opts.topK ?? 6));
  const minCos = Number.isFinite(opts.minCos) ? Number(opts.minCos) : SEMANTIC_MIN_COS;
  const top = semanticTopK(qv, items, topK).filter((x) => x.cos >= minCos);
  if (!top.length) return { hits: [], cos: 0, pool: items.length };
  let hits = top.map((x) => semanticHitOf(byId.get(x.id)!, x.cos)).filter((h) => !isBlobHit(h));
  if (opts.stripEcho !== false) hits = stripEchoHits(hits, query);
  return { hits, cos: top[0].cos, pool: items.length };
}
