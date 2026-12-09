/**
 * 类型化边 + 个性化 PageRank 图扩散（纯 ESM TypeScript，零依赖）。
 *
 * 用途：在记忆图上做「相关节点扩散」——给定一组种子（当前话题 / 关键词），
 * 按边的类型权重把分数沿图传播出去，返回最相关的 topK 节点。
 * 运行环境：Node 24 类型剥离模式直接执行 .ts，因此只使用最朴素的 TS 语法
 * （类型注解 / union / 可选参数），不引入 enum、namespace、装饰器等高级特性。
 */

/** 边的类型：co=共同出现，temporal=时间先后，tag=同标签，ground=事实锚点。 */
export type EdgeType = "co" | "temporal" | "tag" | "ground";

/** 一条有向边 a → b；w 是该边自身的强度（可省略，默认 1）。 */
export type Edge = { a: string; b: string; type: EdgeType; w?: number };

/** 各类型边的基础权重：tag 最强（同标签常代表强关联），ground 次之，co/temporal 普通。 */
export const EDGE_WEIGHT: Record<EdgeType, number> = {
  co: 1.0,
  temporal: 1.0,
  tag: 1.25,
  ground: 1.15,
};

/**
 * 把边表建成邻接表。
 * 输入：Edge[]（允许重复边、允许带自权重 w）。
 * 输出：Map<起点的 id, { to: 终点 id, w: 累计权重 }[]>。
 * 为什么这样算：同一条 (a→b) 边重复出现（含不同类型）时连接强度应叠加，
 * 单条边的权重 = (e.w ?? 1) * EDGE_WEIGHT[type]，先乘类型系数、再按 (a,b) 求和；
 * 这样扩散阶段只需关心 a→b 的总强度，无需区分类型。
 */
export function buildAdjacency(edges: Edge[]): Map<string, { to: string; w: number }[]> {
  const acc = new Map<string, Map<string, number>>();
  for (const e of edges) {
    let m = acc.get(e.a);
    if (!m) {
      m = new Map();
      acc.set(e.a, m);
    }
    const w = (e.w ?? 1) * EDGE_WEIGHT[e.type];
    m.set(e.b, (m.get(e.b) ?? 0) + w);
  }
  const out = new Map<string, { to: string; w: number }[]>();
  for (const [a, m] of acc) {
    out.set(
      a,
      [...m.entries()].map(([to, w]) => ({ to, w })),
    );
  }
  return out;
}

/**
 * 个性化 PageRank 扩散。
 * 输入：邻接表 adj、种子 id 列表 seeds、可选参数
 *       { damping?: 阻尼系数; iterations?: 迭代轮数; topK?: 返回条数 }。
 * 输出：按 score 降序、归一化（除以最大分）后的 topK 个 { id, score }（默认 topK=8）。
 *
 * 公式：pr_i = (1-d) * p_i + d * Σ_j (w_ij / outSum_j) * pr_j
 *   - d 默认 0.85；p 是**个性化向量**（种子均分、其余为 0；没有种子才退化成均匀 1/N）。
 *   - 种子即使不在 adj 里也会作为节点参与。
 *   - outSum_j 是 j 的出边权重和，出边为空的节点不向外传播（悬空节点）。
 *   - 归一化：除以最大分，让最高分恒为 1，方便跨图比较。
 *
 * ⚠️ 2026-10-30 修的 bug（这条线一直没生效的原因）：
 * 底分原来写成 `(1-d)/N`（均匀），而 pr 只按「从入边收到的分」迭代 —— 种子自己的分**不会被补回**，
 * 20 轮（d^20≈0.04）之后完全漏光，结果与种子无关，变成「图的受欢迎度/中心性」。
 * 实测真实库（339 节点 / 698 出边）：真实种子排到第 191 / 262 名、分数 0.12~0.21，
 * 于是 `search.ts` 里 `spreadBonus()` 给召回条目的加成永远是 0（48 条真实问句 0/48）。
 * 改成「底分 = (1-d)·p_i」后种子回到第 1 名、分数 1.0，扩散才是扩散，不是人气榜。
 */
export function personalizedPageRank(
  adj: Map<string, { to: string; w: number }[]>,
  seeds: string[],
  opts?: { damping?: number; iterations?: number; topK?: number },
): { id: string; score: number }[] {
  const d = opts?.damping ?? 0.85;
  const iterations = opts?.iterations ?? 20;
  const topK = opts?.topK ?? 8;

  // 收集全部节点：邻接表的起点、所有终点、以及种子（保证种子不在图里也能工作）。
  const idSet = new Set<string>();
  for (const a of adj.keys()) idSet.add(a);
  for (const list of adj.values()) for (const e of list) idSet.add(e.to);
  for (const s of seeds) idSet.add(s);
  const ids = [...idSet];
  const N = ids.length;
  if (N === 0) return [];

  // 出边权重和：传播时按出边权重占比分配分数。
  const outSum = new Map<string, number>();
  for (const [a, list] of adj) {
    let s = 0;
    for (const e of list) s += e.w;
    outSum.set(a, s);
  }

  // 反向邻接表：便于按公式累加「谁指向我」。
  const inAdj = new Map<string, { from: string; w: number }[]>();
  for (const [a, list] of adj) {
    for (const e of list) {
      let l = inAdj.get(e.to);
      if (!l) {
        l = [];
        inAdj.set(e.to, l);
      }
      l.push({ from: a, w: e.w });
    }
  }

  // 个性化向量 p：种子均分（1/|seeds|），其余为 0；没有种子则均匀分布（退化为普通 PageRank）。
  const uniqSeeds = [...new Set(seeds)];
  const personal = new Map<string, number>();
  if (uniqSeeds.length > 0) {
    const seedW = 1 / uniqSeeds.length;
    for (const id of ids) personal.set(id, 0);
    for (const s of uniqSeeds) personal.set(s, seedW);
  } else {
    const w = 1 / N;
    for (const id of ids) personal.set(id, w);
  }

  const pr = new Map(personal);
  for (let it = 0; it < iterations; it++) {
    const next = new Map<string, number>();
    for (const id of ids) {
      let sum = 0;
      const incoming = inAdj.get(id);
      if (incoming) {
        for (const { from, w } of incoming) {
          const out = outSum.get(from) ?? 0;
          if (out > 0) sum += (w / out) * (pr.get(from) ?? 0);
        }
      }
      // 底分用个性化向量（不是均匀值）：种子每轮都被补回一份，否则几轮之后就跟种子无关了。
      next.set(id, (1 - d) * (personal.get(id) ?? 0) + d * sum);
    }
    for (const id of ids) pr.set(id, next.get(id) ?? 0);
  }

  let result = ids.map((id) => ({ id, score: pr.get(id) ?? 0 }));

  // 归一化：除以最大分，最高分恒为 1。
  let max = 0;
  for (const r of result) if (r.score > max) max = r.score;
  if (max > 0) result = result.map((r) => ({ id: r.id, score: r.score / max }));

  result.sort((a, b) => b.score - a.score);
  return result.slice(0, topK);
}

/**
 * 把 PageRank 分数换算成「扩散加成」。
 * 输入：prScore（0~1 的归一化分数）、可选系数 factor（默认 0.30）。
 * 输出：factor * prScore。
 * 为什么这样算：加成与相关度成正比——分数越高给的加成越多，系数控制整体强度，
 * 调用方用它把扩散分折进最终排序 / 权重里。
 */
export function spreadBonus(prScore: number, factor?: number): number {
  return (factor ?? 0.3) * prScore;
}
