/**
 * embed.ts —— 本地语义向量（v0.6.18，只做「查不到」时的兜底通道）
 *
 * 为什么有它：青转述 Coo 的「搜词只认字面」。实测 6 条「换个说法」的问句里 5 条捞错 ——
 * 不是空手，是给错。词面检索（BM25 bigram + 覆盖度）结构上解决不了同义/指代，
 * 只能上向量。但全量混合召回会动到主路排序与评测集，所以这一版**只做兜底**：
 *   主路有把握（覆盖度够）→ 完全不碰；主路空手或很弱 → 用向量补一路。
 *
 * 模型：默认 `Xenova/bge-small-zh-v1.5`（量化 onnx 22.9MB + tokenizer 0.4MB，512 维）。
 *   - 为什么不用 multilingual-e5-small（113MB）：实测中文短句的分数带挤在一起 ——
 *     相关 0.91、不相关 0.86，阈值没法定；bge-zh 是检索向的对比学习模型，
 *     同一批样本相关 0.50~0.56、不相关 0.21~0.41，分得开。
 *   - 想换模型：`XINGTUAN_EMBED_MODEL=multilingual-e5-small`（前缀规则会自动切）。
 *   - 模型文件不在扩展里（`deploy-xingtuan.ps1` 会清理 vendor 里多出来的文件），
 *     放在 `<vendor>/xingtuan-models/<模型>`，或者用 `XINGTUAN_EMBED_DIR` 指。
 *   - 运行时依赖 `@xenova/transformers` 装在扩展自己的 `node_modules`（deploy 跳过 node_modules）。
 *   - 没装模型 / 装坏了 / 加载失败 → 全部返回 null，主路照旧（这就是「可选开关」的兜底）。
 *
 * e5 的用法要求加前缀：查询 `query: `、正文 `passage: `。少了前缀效果会明显掉。
 *
 * 纯 ESM TypeScript；向量数学部分是纯函数，可单测（不加载模型）。
 */
import { existsSync, mkdirSync, appendFileSync, readFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const EMBED_MODEL = String(process.env.XINGTUAN_EMBED_MODEL || '').trim() || 'bge-small-zh-v1.5';

/**
 * 不同模型的「查询侧」前缀（e5 和 bge 的要求不一样，别混）：
 *   · e5 系列：查询 `query: `、正文 `passage: `
 *   · bge-zh-v1.5：查询加一句检索指令，正文不加
 * 加错前缀不会报错，只是分数带整体偏移 —— 所以按模型名判断，别写死。
 */
export function queryPrefixOf(model: string): string {
  const m = String(model || '').toLowerCase();
  if (m.includes('e5')) return 'query: ';
  if (m.includes('bge') && m.includes('zh')) return '为这个句子生成表示以用于检索相关文章：';
  return '';
}

export function passagePrefixOf(model: string): string {
  return String(model || '').toLowerCase().includes('e5') ? 'passage: ' : '';
}

export type EmbedStatus = {
  available: boolean;
  loading: boolean;
  model: string;
  dir: string;
  dim: number;
  error: string;
  loadedMs: number;
};

const HERE = dirname(fileURLToPath(import.meta.url));
let extractor: unknown = null;
let loading: Promise<boolean> | null = null;
let status: EmbedStatus = { available: false, loading: false, model: EMBED_MODEL, dir: '', dim: 0, error: '', loadedMs: 0 };

export type DegradeReason = 'ok' | 'disabled' | 'model_missing' | 'busy' | 'timeout' | 'error';
export type InferenceOptions = {
  timeoutMs?: number;
  deadlineMs?: number;
  onDegrade?: (reason: DegradeReason) => void;
};

let inferenceActive = false;

export function localInferenceBusy(): boolean {
  return inferenceActive;
}

export async function runLocalInference<Result>(work: () => Promise<Result | null>, opts: InferenceOptions = {}): Promise<Result | null> {
  const deadlineMs = Math.min(opts.deadlineMs ?? Infinity, Date.now() + Math.max(0, opts.timeoutMs ?? Infinity));
  if (!(deadlineMs > Date.now())) { opts.onDegrade?.('timeout'); return null; }
  if (inferenceActive) { opts.onDegrade?.('busy'); return null; }
  inferenceActive = true;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let timedOut = false;
  const pending = Promise.resolve().then(work).catch(() => {
    opts.onDegrade?.('error');
    return null;
  }).finally(() => { inferenceActive = false; });
  try {
    const result = Number.isFinite(deadlineMs) ? await Promise.race([
      pending,
      new Promise<null>((resolveTimeout) => {
        timer = setTimeout(() => { timedOut = true; resolveTimeout(null); }, Math.max(0, deadlineMs - Date.now()));
      }),
    ]) : await pending;
    if (timedOut || Date.now() >= deadlineMs) { opts.onDegrade?.('timeout'); return null; }
    return result;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/** 模型目录：显式环境变量 > `<扩展>/../xingtuan-models/<模型>` > 工作区 `models/<模型>`。 */
export function embedDir(): string {
  const env = String(process.env.XINGTUAN_EMBED_DIR || '').trim();
  if (env) return resolve(env);
  const cands = [
    resolve(HERE, '..', '..', '..', 'xingtuan-models', EMBED_MODEL), // <vendor>/<ext>/src/memory → <vendor>/xingtuan-models
    resolve(HERE, '..', '..', 'models', EMBED_MODEL), // 工作区里手工放一份
  ];
  for (const c of cands) if (existsSync(join(c, 'config.json'))) return c;
  return cands[0];
}

export function embedStatus(): EmbedStatus {
  return { ...status, dir: embedDir(), loading: loading !== null && !status.available };
}

/** 装了吗（只看文件，不加载）。 */
export function embedInstalled(): boolean {
  return existsSync(join(embedDir(), 'config.json')) && existsSync(join(embedDir(), 'onnx'));
}

/**
 * 懒加载模型。失败一次就记住失败（`error` 里留原因），之后每次都立刻返回 false ——
 * 自动回想每 1.5s 一次，不能每次都去试着重载一个坏掉的模型。
 */
async function loadEmbedder(): Promise<boolean> {
  if (extractor) return true;
  if (loading) return loading;
  if (status.error) return false;
  if (!embedInstalled()) {
    status = { ...status, error: `模型没装：${embedDir()}`, dir: embedDir() };
    return false;
  }
  const t0 = Date.now();
  loading = (async () => {
    try {
      const mod: Record<string, unknown> = await import('@xenova/transformers' as string);
      const tf = (mod.default && typeof mod.default === 'object' ? { ...(mod.default as object), ...mod } : mod) as {
        pipeline?: Function;
        env?: Record<string, unknown>;
      };
      if (typeof tf.pipeline !== 'function') throw new Error('@xenova/transformers 没有导出 pipeline');
      const env = tf.env as Record<string, unknown>;
      env.allowRemoteModels = false;
      env.allowLocalModels = true;
      env.localModelPath = dirname(embedDir()); // 模型目录的父目录
      env.useBrowserCache = false;
      env.useFSCache = false;
      extractor = await tf.pipeline('feature-extraction', basename(embedDir()), { quantized: true });
      status = { ...status, available: true, error: '', dim: 0, loadedMs: Date.now() - t0 };
      return true;
    } catch (err) {
      status = { ...status, available: false, error: `模型加载失败：${(err as Error).message}` };
      return false;
    } finally {
      loading = null;
    }
  })();
  return loading;
}

export async function ensureEmbedder(): Promise<boolean> {
  if (extractor) return true;
  return (await runLocalInference(loadEmbedder)) ?? false;
}

/**
 * 把文本变成单位向量（mean pooling + normalize）。
 * @param kind 'query' 会加 `query: ` 前缀，正文用 'passage'
 * @returns 失败返回 null（不抛 —— 兜底通道不能把主流程带崩）
 */
export async function embedTexts(texts: string[], kind: 'query' | 'passage' = 'passage', opts: InferenceOptions = {}): Promise<Float32Array[] | null> {
  const list = texts.map((t) => String(t ?? '').trim()).filter(Boolean);
  if (!list.length) return [];
  const deadlineMs = Math.min(opts.deadlineMs ?? Infinity, Date.now() + Math.max(0, opts.timeoutMs ?? Infinity));
  return runLocalInference(async () => {
    if (!(await loadEmbedder())) { opts.onDegrade?.('model_missing'); return null; }
    if (Date.now() >= deadlineMs) { opts.onDegrade?.('timeout'); return null; }
    try {
      const prefixed = list.map((t) => `${kind === 'query' ? queryPrefixOf(EMBED_MODEL) : passagePrefixOf(EMBED_MODEL)}${t.slice(0, 400)}`);
      const out = (await (extractor as Function)(prefixed, { pooling: 'mean', normalize: true })) as {
        data: Float32Array;
        dims: number[];
      };
      const dim = Number(out.dims?.[out.dims.length - 1] ?? 0) || 512;
      status = { ...status, dim };
      const rows: Float32Array[] = [];
      for (let index = 0; index < list.length; index += 1) rows.push(Float32Array.from(out.data.subarray(index * dim, (index + 1) * dim)));
      return rows;
    } catch (err) {
      status = { ...status, error: `向量计算失败：${(err as Error).message}` };
      opts.onDegrade?.('error');
      return null;
    }
  }, { ...opts, deadlineMs });
}

export const RERANK_MODEL = String(process.env.XINGTUAN_RERANK_MODEL || '').trim() || 'bge-reranker-base';
let reranker: { tokenizer: Function; model: Function } | null = null;
let rerankLoading = false;
let rerankError = '';

export function rerankDir(): string {
  const configured = String(process.env.XINGTUAN_RERANK_DIR || '').trim();
  if (configured) return resolve(configured);
  const candidates = [
    resolve(dirname(embedDir()), RERANK_MODEL),
    resolve(HERE, '..', '..', '..', 'xingtuan-models', RERANK_MODEL),
    resolve(HERE, '..', '..', 'models', RERANK_MODEL),
  ];
  return candidates.find((candidate) => existsSync(join(candidate, 'config.json'))) ?? candidates[0];
}

export function rerankStatus() {
  return { available: reranker !== null, loading: rerankLoading, model: RERANK_MODEL, dir: rerankDir(), error: rerankError };
}

export function rerankMinScore(): number | null {
  const configured = String(process.env.XINGTUAN_RERANK_MIN_SCORE ?? '').trim();
  const score = Number(configured);
  return configured && Number.isFinite(score) && score > 0 && score <= 1 ? score : null;
}

async function loadReranker(): Promise<boolean> {
  if (reranker) return true;
  if (rerankError) return false;
  const dir = rerankDir();
  if (!existsSync(join(dir, 'config.json')) || !existsSync(join(dir, 'onnx'))) return false;
  rerankLoading = true;
  try {
    const mod = await import('@xenova/transformers' as string);
    const tf = mod.default ? { ...mod.default, ...mod } : mod;
    tf.env.allowRemoteModels = false;
    tf.env.allowLocalModels = true;
    tf.env.localModelPath = dirname(dir);
    tf.env.useBrowserCache = false;
    tf.env.useFSCache = false;
    const tokenizer = await tf.AutoTokenizer.from_pretrained(basename(dir), { local_files_only: true });
    const model = await tf.AutoModelForSequenceClassification.from_pretrained(basename(dir), { quantized: true, local_files_only: true });
    reranker = { tokenizer, model };
    return true;
  } catch (error) {
    rerankError = String((error as Error).message);
    return false;
  } finally {
    rerankLoading = false;
  }
}

export async function ensureReranker(): Promise<boolean> {
  if (reranker) return true;
  return (await runLocalInference(loadReranker)) ?? false;
}

export async function rerankPairs(query: string, texts: string[], opts: InferenceOptions = {}): Promise<number[] | null> {
  if (!texts.length) return [];
  const deadlineMs = Math.min(opts.deadlineMs ?? Infinity, Date.now() + Math.max(0, opts.timeoutMs ?? Infinity));
  return runLocalInference(async () => {
    if (!(await loadReranker())) { opts.onDegrade?.('model_missing'); return null; }
    if (Date.now() >= deadlineMs) { opts.onDegrade?.('timeout'); return null; }
    const inputs = await reranker!.tokenizer(texts.map(() => query), {
      text_pair: texts, padding: true, truncation: true, max_length: 512,
    });
    if (Date.now() >= deadlineMs) { opts.onDegrade?.('timeout'); return null; }
    const output = await reranker!.model(inputs);
    const logits = output.logits;
    if (logits?.dims?.length !== 2 || logits.dims[0] !== texts.length || logits.dims[1] !== 1) throw new Error('Expected one relevance logit per pair');
    const values = Array.from(logits.data as ArrayLike<number>, Number);
    if (values.some((logit) => !Number.isFinite(logit))) throw new Error('Invalid reranker logits');
    const scores = values.map((logit) => 1 / (1 + Math.exp(-logit)));
    if (scores.length !== texts.length || scores.some((score) => !Number.isFinite(score))) throw new Error('Invalid reranker scores');
    return scores;
  }, { ...opts, deadlineMs });
}

/** 余弦相似度（两边都已归一化时就是点积；这里仍按通用式算，防外面传进来的没归一）。 */
export function cosine(a: Float32Array, b: Float32Array): number {
  if (!a || !b || a.length !== b.length || a.length === 0) return 0;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i += 1) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  if (!na || !nb) return 0;
  return dot / Math.sqrt(na * nb);
}

/** 在向量表里取 topK（按余弦降序）。纯函数，单测用。 */
export function semanticTopK(
  q: Float32Array,
  items: Array<{ id: string; v: Float32Array }>,
  k: number,
): Array<{ id: string; cos: number }> {
  const scored = items.map((it) => ({ id: it.id, cos: cosine(q, it.v) })).filter((x) => Number.isFinite(x.cos));
  scored.sort((a, b) => b.cos - a.cos);
  return scored.slice(0, Math.max(1, k));
}

/** 向量落盘格式：{"id":"e_...","v":"<base64 float32 小端>"} —— 比 JSON 数组小一半多。 */
export function encodeVec(v: Float32Array): string {
  return Buffer.from(v.buffer, v.byteOffset, v.byteLength).toString('base64');
}

export function decodeVec(s: string): Float32Array | null {
  try {
    const b = Buffer.from(String(s || ''), 'base64');
    if (!b.length || b.length % 4 !== 0) return null;
    const copy = Uint8Array.from(b); // 复制一份，保证 4 字节对齐
    return new Float32Array(copy.buffer, 0, copy.length / 4);
  } catch {
    return null;
  }
}

/** 读 `embeddings.jsonl`（按 mtime 缓存）。坏行跳过。 */
export function loadVectors(file: string): Map<string, Float32Array> {
  const map = new Map<string, Float32Array>();
  if (!existsSync(file)) return map;
  try {
    const text = readFileSync(file, 'utf8');
    for (const line of text.split(/\r?\n/)) {
      if (!line.trim()) continue;
      try {
        const row = JSON.parse(line) as { id?: string; v?: string };
        if (!row.id || !row.v) continue;
        const vec = decodeVec(row.v);
        if (vec) map.set(String(row.id), vec);
      } catch {
        /* 坏行跳过 */
      }
    }
  } catch {
    /* 读不了就当没有 */
  }
  return map;
}

export function appendVectors(file: string, rows: Array<{ id: string; v: Float32Array }>): number {
  if (!rows.length) return 0;
  try {
    mkdirSync(dirname(file), { recursive: true });
    const body = rows.map((r) => JSON.stringify({ id: r.id, v: encodeVec(r.v) })).join('\n') + '\n';
    appendFileSync(file, body, 'utf8');
    return rows.length;
  } catch {
    return 0;
  }
}

/** 给测试/工具用：把模型装到别处时不污染线上。 */
export function __resetEmbedderForTest(): void {
  extractor = null;
  loading = null;
  status = { available: false, loading: false, model: EMBED_MODEL, dir: '', dim: 0, error: '', loadedMs: 0 };
}
