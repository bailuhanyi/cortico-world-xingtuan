/**
 * edges.ts —— 记忆图的边表落盘（W11，2026-10-30）
 *
 * 为什么要有：`consolidate.ts` 一直在「时间连线」算子（同会话 2 小时窗口）里算 `temporal` 边，
 * 并 `return { edges, stats }`；但 `world.ts` 只接 `{ stats }`，**边算完就丢**。实测全库
 * 一条 `edges.jsonl` 都没有，检索建图只用 tag/ground 两种边，`graph.ts` 里
 * `co`(1.00) / `temporal`(1.00) 这两个权重从没被用过。
 *
 * 两类边怎么来：
 *   - temporal：夜间巩固按「同会话、相邻两条、2 小时内」建（v4 §2.4 / §2.12）；
 *   - co：同一次回想里被一起想起来的 2 条记忆（同轮共激活，v4 §2.12 的 co）。
 *
 * 只追加、可去重、有上限：
 *   - 同一个 (类型, a, b) 只落一次（`edgeId`，a/b 排序后比较，无向）；
 *   - 超过 `maxEdges` 从最旧的开始丢（读的时候按文件顺序保留最后 N 条）——
 *     热边本来就该是「最近的连接」，老边留着只会拖慢 PageRank。
 *
 * 纯 ESM TypeScript、零依赖。
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { Edge, EdgeType } from './graph.ts';

/** 热边上限（v4 热库是 5000 节点 / 400 边；我们的库小，但 temporal 自动建边会长得快）。 */
export const MAX_EDGES = 5000;

const TYPES: ReadonlySet<string> = new Set(['co', 'temporal', 'tag', 'ground']);

/** 无向键：a/b 排序后拼接，保证 (a,b) 与 (b,a) 是同一个 key。 */
export function edgeKey(a: string, b: string): string {
  return String(a) <= String(b) ? `${a}\u0000${b}` : `${b}\u0000${a}`;
}

/** 唯一 id：类型 + 无向键。 */
export function edgeId(e: Edge): string {
  return `${e.type}:${edgeKey(String(e.a), String(e.b))}`;
}

/**
 * 一次回想里被一起想起的 2 条记忆两两连 co 边。
 * 规则：不连自己、过短的 id 跳过、先排序去重（同一批里不重复连）。
 */
export function coEdgesOf(ids: string[], opts?: { maxPairs?: number }): Edge[] {
  const uniq = [...new Set((ids || []).map((x) => String(x ?? '')).filter(Boolean))].sort();
  const maxPairs = Math.max(1, Math.min(60, opts?.maxPairs ?? 20));
  const out: Edge[] = [];
  for (let i = 0; i < uniq.length && out.length < maxPairs; i++) {
    for (let j = i + 1; j < uniq.length && out.length < maxPairs; j++) {
      out.push({ a: uniq[i], b: uniq[j], type: 'co' });
    }
  }
  return out;
}

/** 读边表：去重、只认已知类型、超过上限保留最后 maxEdges 条（最近的边）。 */
export function readEdges(file: string, maxEdges = MAX_EDGES): { edges: Edge[]; seen: Set<string> } {
  const edges: Edge[] = [];
  const seen = new Set<string>();
  if (!file || !existsSync(file)) return { edges, seen };
  let raw = '';
  try {
    raw = readFileSync(file, 'utf8');
  } catch {
    return { edges, seen };
  }
  for (const line of raw.split(/\r?\n/)) {
    const s = line.trim();
    if (!s) continue;
    let e: Edge | null = null;
    try {
      const o = JSON.parse(s) as { a?: unknown; b?: unknown; type?: unknown; w?: unknown };
      if (typeof o.a !== 'string' || typeof o.b !== 'string') continue;
      if (typeof o.type !== 'string' || !TYPES.has(o.type)) continue;
      if (!o.a || !o.b || o.a === o.b) continue;
      e = { a: o.a, b: o.b, type: o.type as EdgeType, ...(typeof o.w === 'number' ? { w: o.w } : {}) };
    } catch {
      continue;
    }
    const id = edgeId(e);
    if (seen.has(id)) continue;
    seen.add(id);
    edges.push(e);
  }
  if (edges.length > maxEdges) {
    const dropped = edges.slice(0, edges.length - maxEdges);
    for (const d of dropped) seen.delete(edgeId(d));
    return { edges: edges.slice(-maxEdges), seen };
  }
  return { edges, seen };
}

/**
 * 追加边（已存在的跳过）。返回真正写了几条。
 * @param seen readEdges 返回的集合（调用方持有，跨批次复用）
 */
export function appendEdges(file: string, edges: Edge[], seen: Set<string>): number {
  if (!file || !edges.length) return 0;
  const lines: string[] = [];
  for (const e of edges) {
    if (!e || !e.a || !e.b || e.a === e.b) continue;
    if (!TYPES.has(e.type)) continue;
    const id = edgeId(e);
    if (seen.has(id)) continue;
    seen.add(id);
    lines.push(JSON.stringify({ a: e.a, b: e.b, type: e.type, ...(typeof e.w === 'number' ? { w: e.w } : {}) }));
    if (lines.length >= 500) break;
  }
  if (!lines.length) return 0;
  const d = dirname(file);
  if (d && !existsSync(d)) mkdirSync(d, { recursive: true });
  appendFileSync(file, lines.join('\n') + '\n', 'utf8');
  return lines.length;
}
