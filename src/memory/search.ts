/**
 * search.ts —— 两级检索 + 图扩散 + 多样性（08 v1.1 §5）
 *
 * 流程（严格按设计稿）：
 *   query
 *    ├ ① region 判定（规则；同区不足 3 条就不信这个 hint）
 *    ├ ② 收窄（v0.6.16 起默认 soft）：hint 命中的区 ×1.15，**别的区仍进候选**；
 *    │     hard 模式才是老口径（整片排除其他区），`setRegionMode('hard')` 可一键回滚
 *    ├ ③ 种子分 seed = 0.65·cos + 0.35·lex（无向量 → cos=0）
 *    ├ ④ 偏置链 final = seed × nodeW × 卦递减 × 反向抑制 × jitter × regionBoost × groundingBias
 *    ├ ⑤ 门限 0.25（绝对下限）
 *    ├ ⑥ 图扩散：top-8 种子跑个性化 PageRank，norm × 0.30 并入
 *    ├ ⑥.5 心情一致召回：心情有方向时，情绪价同向的条目 ×(1+…)、异向的轻微压（emotion.moodBiasOf）
 *    └ ⑦ 多样性：同 region 最多 2 条（默认 2，可用 regionCap 调整）
 *         候选池召回传 `regionCap: 0` 关掉它（v0.6.16）—— 这条约束交给 rerank 的输出阶段，
 *         否则池阶段就先被挤掉，后面 cov 再准也排不回来
 *
 * 纯 ESM TypeScript、零依赖。延迟目标：5k 条 < 10ms。
 */
import { buildIndex, searchBm25, exactBonus } from './bm25.ts';
import type { Bm25Index } from './bm25.ts';
import { sameGuaPenalty } from './gua.ts';
import { buildAdjacency, personalizedPageRank, spreadBonus } from './graph.ts';
import type { Edge } from './graph.ts';
import type { Entry } from './store.ts';
import { normalizeLevel, isActiveEntry } from './store.ts';
import { decayOf } from './decay.ts';
import { moodBiasOf, DEFAULT_MOOD_WEIGHT, type MoodCtx } from './emotion.ts';

const W_LEVEL: Record<string, number> = { core: 10, important: 3, normal: 1 };
const TAU_DAYS: Record<string, number> = { core: 365, important: 30, normal: 7 };
const DAY = 24 * 60 * 60 * 1000;

/**
 * 衰减口径开关（2026-10-30 从 1.0 搬 decay.ts 时加）。
 *
 * 'imp'（默认）：τ 按 imp 连续取（core 365 / important 90 / normal 30 天），并按
 *   `recallCount` 给复习底 —— 这是修「记忆只会淡、永不回温」的那条。
 * 'level'：老口径（core 365 / important 30 / **normal 7**）。留它是为了出事能一键回滚：
 *   老口径下全库几乎都是 normal → 全库共用 τ=7 天 → 30 天前的事权重 0.014，等于忘记。
 */
export type DecayMode = 'imp' | 'level';
let DECAY_MODE: DecayMode = 'imp';
export function setDecayMode(mode: DecayMode): void {
  DECAY_MODE = mode === 'level' ? 'level' : 'imp';
}

/**
 * 区域收窄口径（v0.6.16，2026-10-30）。
 *
 * 老口径 `hard`：`guessQueryRegion` 判出 hint 且同区 ≥3 条时，**整片排除**其他 region。
 * Step 3 网格的候选池诊断证明这条硬过滤器是「5/150 召不回」的两根之一：问句里出现「她/他/谁」
 * 就被判成 relation，真答案是 episode/fact 的题在打分前就没了 —— covMin 0.10→0.45 全表
 * 一题都回不来（`reports\step3-grid-2026-10-30.md`）。
 *
 * 新口径 `soft`（默认）：hint 只当一个**加权先验** —— 命中的区 ×1.15（REGION_BOOST），
 * 其他区 ×1.0 照常进候选。收窄从「硬过滤」降级成「排序偏好」，召回不再整片丢。
 *
 * 留 `hard` 是为了出事一键回滚：`setRegionMode('hard')` 或 search 的 `regionMode: 'hard'`。
 */
export type RegionMode = 'soft' | 'hard';
let REGION_MODE: RegionMode = 'soft';
export function setRegionMode(mode: RegionMode): void {
  REGION_MODE = mode === 'hard' ? 'hard' : 'soft';
}
export function getRegionMode(): RegionMode {
  return REGION_MODE;
}

/** hint 命中区的加成（老代码里的硬过滤只放行这些区，系数一直是 1.15）。 */
const REGION_BOOST = 1.15;

export type SearchIndex = {
  bm25: Bm25Index;
  adj: Map<string, { to: string; w: number }[]>;
  byId: Map<string, Entry>;
  names: string[];
  /** 图里的节点数（邻接表两端去重）—— 扩散取多少名次随它伸缩，见 spreadTopKFor()。 */
  nodes: number;
};

/**
 * 场景锚（v4 §2.11 物理锚的本地化版，2026-10-30）。
 *
 * v4 记的是「地点 / 岛面坐标 / 天气 / 猫的饥饿度」——记忆星团没有具身层，硬接是另一个项目。
 * 但同一个思路在记忆星团有等价维度：**会话**（在哪说）、**时段**（什么时候说）。
 *   - 条目与本条消息同一个会话 → ×1.12（v4 原值）
 *   - 问题里明确提到这个会话      → ×1.3（沿用老的 chatGrounding）
 *   - 条目与当前时段相差 ≤2 小时  → ×1.05（弱系数：半夜的事半夜更容易被想起）
 */
export type SceneCtx = {
  /** 当前消息所在会话（`private:123` / `group:456` / 归档名 `私聊（123）` 都认） */
  chat?: string;
  /** 当前消息的小时（0–23），缺省不参与 */
  hour?: number;
};

/** 从会话标识里取号：`private:123` / `group:456` / `私聊（123）` / `群名（456）`。 */
export function chatDigitsOf(chat: string | undefined): string {
  const s = String(chat ?? '');
  const m = /^(?:group|private):(\d{5,})$/.exec(s) || /[（(](\d{5,})[）)]/.exec(s);
  return m ? m[1] : '';
}

export type Hit = {
  lexRank?: number;
  semRank?: number;
  rrfScore?: number;
  rerankScore?: number;
  channel?: 'lex' | 'sem' | 'hybrid';
  validity?: Entry['validity'];
  pin?: boolean;
  lastVerifiedAt?: string;
  lastHitAt?: string;
  rev?: number;
  derivation?: Entry['derivation'];
  tags?: string[];
  batch?: string;
  id: string;
  text: string;
  region: string;
  level: string;
  weight: number;
  hits: number;
  t: string;
  gua: number;
  src: Entry['src'];
  /** 时间置信度（<0.7 = 模糊时间，注入时标「时间不确定」） */
  tConf?: number;
  lex: number;
  seed: number;
  nodeW: number;
  guaPenalty: number;
  suppress: number;
  regionBoost: number;
  grounding: number;
  spread: number;
  /** 心情一致召回（emotion.ts 的 moodBiasOf）：1 = 没参与 */
  moodBias: number;
  final: number;
  /**
   * 是不是「语义兜底」通道捞回来的（v0.6.18）。
   * 只用于一处：gate.ts 的噪音闸对它们放行 —— 换个说法本来就共享不到 bigram，
   * 否则这条通道永远过不了「共享 bigram ≥2」那道闸。回声/跨会话/人物卡照旧管。
   */
  semantic?: boolean;
  /**
   * 是不是「别名钩子」直接端出来的（aliases.ts，2026-11-05）。
   * 只用于一处：gate.ts 的噪音闸对它们放行 —— 钩子命中的依据是「她自己说会这么问」，
   * 不是字面重合；但回声闸、跨会话闸、人物卡照旧管。
   */
  alias?: boolean;
};

function regionGroup(e: Entry): string {
  return e.src?.chat || 'unknown';
}

/**
 * 建检索索引：
 * - bm25：只用有效条目（invalid 不进检索）
 * - 邻接表：tag 边（同标签，最多连 8 条）+ ground 边（同 chat，最多连 8 条）
 * - 人名表：从 tags 里挑 2~4 字的当潜在人名，供 exactBonus 用
 */
export function buildSearchIndex(entries: Entry[], extraEdges: Edge[] = []): SearchIndex {
  // 只让「生效中」的条目进检索：invalid（已合并）、hidden、以及 v0.7.1 的非 active 状态
  // （pending / rejected / superseded / rolled_back / archived）一律不召回 —— 但她仍然在库里。
  const valid = entries.filter((e) => isActiveEntry(e));
  const bm25 = buildIndex(valid.map((e) => ({ id: e.id, text: e.text + ' ' + (e.tags || []).join(' ') })));
  const byId = new Map(valid.map((e) => [e.id, e]));

  // 按标签 / 会话分桶，桶内两两连边（每桶最多 8 条，控制边数 ≤ 400 的热子图口径）
  const byTag = new Map<string, string[]>();
  const byChat = new Map<string, string[]>();
  for (const e of valid) {
    for (const tag of e.tags || []) {
      if (!byTag.has(tag)) byTag.set(tag, []);
      const arr = byTag.get(tag)!;
      if (arr.length < 8) arr.push(e.id);
    }
    const chat = regionGroup(e);
    if (!byChat.has(chat)) byChat.set(chat, []);
    const ca = byChat.get(chat)!;
    if (ca.length < 8) ca.push(e.id);
  }

  const edges: Edge[] = [];
  for (const ids of byTag.values()) {
    for (let i = 0; i < ids.length; i++) for (let j = i + 1; j < ids.length; j++) edges.push({ a: ids[i], b: ids[j], type: 'tag' });
  }
  for (const ids of byChat.values()) {
    for (let i = 0; i < ids.length; i++) for (let j = i + 1; j < ids.length; j++) edges.push({ a: ids[i], b: ids[j], type: 'ground' });
  }
  // 外部边（`<memory>/edges.jsonl`）：temporal（同会话 2 小时内）与 co（同轮共激活）。
  // 2026-10-30 之前这两类算出来就丢，图扩容只有 tag/ground；现在并进来，扩散才用得上
  // graph.ts 里的 1.00 / 1.00。悬空边（指向已合并/隐藏条目）在这里剪掉，不留死节点。
  if (extraEdges.length) {
    const validIds = new Set(valid.map((e) => e.id));
    for (const e of extraEdges) {
      if (!e || !validIds.has(e.a) || !validIds.has(e.b)) continue;
      edges.push(e);
    }
  }

  const names: string[] = [];
  for (const tag of byTag.keys()) {
    if (tag.length >= 2 && tag.length <= 4 && !/^\d+$/.test(tag)) names.push(tag);
  }

  // 图节点数：邻接表两端去重。扩散的 topK 按它伸缩（图从 40 个节点长到 340 个以后，
  // 写死 32 就把召回条目挤出了扩散结果，加成恒 0 —— 见 spreadTopKFor 的注释）。
  const graphIds = new Set<string>();
  for (const e of edges) {
    graphIds.add(e.a);
    graphIds.add(e.b);
  }

  return { bm25, adj: buildAdjacency(edges), byId, names, nodes: graphIds.size };
}

/**
 * 扩散（PPR）取多少名之后截断。
 *
 * 为什么不能写死 32：`personalizedPageRank` 的返回值只保留前 topK 名，而 `search.ts` 拿它给
 * **召回命中的条目**加扩散分。32 是按小图（tag/ground，约 40 节点）校准的；接上 temporal/co
 * 之后图长到 300+ 节点，召回条目落在第 32 名之外 → `spreadBonus` 恒 0（实测 48 条真实问句
 * 0/48，2026-10-30）。
 *
 * 口径 `clamp(节点数 × 0.2, 32, 128)`：小图仍取 32（保持老行为、结果不变）；340 节点取 68；
 * 640 以上封顶 128 —— 既覆盖召回条目及其邻居，又不让扩散分糊到整张图。
 */
export function spreadTopKFor(nodeCount: number): number {
  const n = Number.isFinite(nodeCount) && nodeCount > 0 ? nodeCount : 0;
  return Math.max(32, Math.min(128, Math.round(n * 0.2)));
}

/**
 * 扩散加成的系数。
 *
 * 0.3 是老写法，配的是「旧 PPR」的量级：那时候种子分数只有 0.12~0.21（分数漏光了，见 graph.ts），
 * 实际加成 0.04~0.06，只是个弱先验。PPR 修好之后种子分数到 1.0，同一个 0.3 就变成 0.3 ——
 * 和 final 本身（0.3~0.9）一个量级，会把近分差的题整个洗牌（实测 eval MRR 1.000 → 0.983，
 * 49 条真实问句 3 条 top1 变了）。
 *
 * 0.1 是同一个「弱先验」的等价量级：扩散仍然真的在起作用（不再是恒 0），但只在分数接近时
 * 才决定顺序，不会压过词法相关度本身。
 */
const SPREAD_FACTOR = 0.1;

/**
 * 带缓存的索引：同一个 entries 数组只建一次。
 *
 * 为什么要有：自动回想每 1.5s 轮询、每条新消息都要检索一次，而 buildSearchIndex 是
 * O(全库分词)。实测 1,280 条 21ms、10,000 条 92ms、20,000 条 314ms —— 2 万条就会撞上
 * 300ms 预算闸，然后「静默不注入」。world.ts 的 memoryEntries() 本来就按 mtime 缓存条目
 * 数组（文件变了一定时数组换新），所以这里按数组身份缓存就会自动失效。
 */
const indexCache = new WeakMap<Entry[], { edges?: Edge[]; index: SearchIndex }>();

export function indexFor(entries: Entry[], extraEdges?: Edge[]): SearchIndex {
  const hit = indexCache.get(entries);
  if (hit && hit.edges === extraEdges) return hit.index;
  const built = buildSearchIndex(entries, extraEdges ?? []);
  indexCache.set(entries, { edges: extraEdges, index: built });
  return built;
}

/** 时间衰减：exp(-Δt/τ)，τ 按 level 三档（08 §5）；'imp' 模式下按 imp 连续取 + 复习底（decay.ts）。 */
function nodeWeight(e: Entry, now: number, ownerId?: string): number {
  const lv = normalizeLevel(e.level);
  let decay: number;
  if (DECAY_MODE === 'imp') {
    // 锚点用 lastSeenAt（被 touch 碰过）→ lastHitAt（真注入过）→ t，见 decay.ts:decayAnchorOf
    decay = decayOf(e, now);
  } else {
    const tau = TAU_DAYS[lv] ?? 7;
    const ts = Date.parse(e.lastHitAt || e.t) || now;
    const deltaDays = Math.max(0, (now - ts) / DAY);
    decay = Math.exp(-deltaDays / tau);
  }
  // 主人加成看「说话人身份」：归档昵称（私聊里是「匿名」）永远不等于 QQ 号，
  // 所以优先用 extract 算出来的 src.speakerId；老条目没这个字段时退回昵称比较。
  const speakerId = e.src?.speakerId || e.src?.speaker;
  const ownerBonus = ownerId && speakerId && String(speakerId) === String(ownerId) ? 1.8 : 1;
  return (W_LEVEL[lv] ?? 1) * ownerBonus * decay;
}

/**
 * 检索时用的节点权重（面板「记忆检视」要跟排序**同一口径**，所以把内部函数暴露出来）。
 * = 等级系数（core 10 / important 3 / normal 1）× 主人加成 1.8 × 时间衰减。
 */
export function retrievalWeightOf(e: Entry, now: number = Date.now(), ownerId?: string): number {
  return nodeWeight(e, now, ownerId);
}

/** 反向抑制：负面情绪且命中 ≥6，事实/关系类豁免（08 §7）。 */
function suppressFactor(e: Entry): number {
  if (e.region === 'fact' || e.region === 'relation') return 1;
  return e.valence < 0 && e.hits >= 6 ? 0.6 : 1;
}

/** 确定性抖动：hash(query + 分钟桶) → 0.97~1.03，可复现。 */
function jitterOf(query: string, bucket: number): number {
  let h = 2166136261;
  const s = query + '|' + bucket;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  const u = ((h >>> 0) % 1000) / 1000;
  return 0.97 + 0.06 * u;
}

/**
 * 检索主函数。
 * @param entries 全量命题
 * @param query 用户问题
 * @param opts { now, ownerId, minScore=0.25, topK=4, region?, scene?, mood? }
 */
export function search(entries: Entry[], query: string, opts?: {
  now?: number; ownerId?: string; minScore?: number; topK?: number; index?: SearchIndex;
  scene?: SceneCtx;
  /** 心情一致召回（emotion.ts）：`{ valence, intensity }`；缺省/平静时完全不参与 */
  mood?: MoodCtx;
  /** 心情一致召回的系数，0 = 关掉（配置 emotion.recallWeight） */
  moodWeight?: number;
  /**
   * 图扩散加成系数（默认 SPREAD_FACTOR = 0.1）。
   *
   * 为什么留这个口子：Step 3 网格要扫 0 / 0.05 / 0.1 / 0.15 / 0.2，而写死成模块常量
   * 就只能改源码重跑 —— 那样每个组合都是一次「改了代码」的测法，横向比不可信。
   * 默认值不变，所以线上行为与 0.6.4 完全一致（selftest 对拍过）。
   */
  spreadFactor?: number;
  /** 区域收窄口径（默认取模块值 soft）；`'hard'` = 老口径，整片排除其他区（回滚用） */
  regionMode?: RegionMode;
  /**
   * 同 region 最多留几条（默认 2；`0` = 不限）。
   *
   * 为什么留这个口子（v0.6.16）：`recallPool()` 建候选池时必须传 0 —— 老代码把
   * 「同区最多 2 条」放在**池**阶段，真答案被同区两条挤掉后再也回不来（Step 3 网格 3/150 的死因）。
   * 默认 2 不变，所以直接调用 search 的地方（检视/面板）行为与 0.6.15 完全一致；
   * 多样性约束由 rerank 在**输出**阶段执行（见 rerank.ts 的 diversifyByRegion）。
   */
  regionCap?: number;
}): Hit[] {
  const now = opts?.now ?? Date.now();
  const minScore = opts?.minScore ?? 0.25;
  const topK = opts?.topK ?? 4;
  const index = opts?.index ?? buildSearchIndex(entries);
  if (!query || index.byId.size === 0) return [];
  const spreadFactor = Number.isFinite(opts?.spreadFactor) ? Number(opts?.spreadFactor) : SPREAD_FACTOR;
  const sceneChat = chatDigitsOf(opts?.scene?.chat);
  const ctxHour = Number.isFinite(opts?.scene?.hour) ? Number(opts?.scene?.hour) : -1;
  const mode: RegionMode = opts?.regionMode === 'hard' || opts?.regionMode === 'soft' ? opts.regionMode : REGION_MODE;
  const regionCap = Number.isFinite(opts?.regionCap) ? Number(opts?.regionCap) : 2;

  // ① region 判定：用 query 里的关键词粗判（同区不足 3 条时这个 hint 没有统计意义，不信它）
  const regionHint = guessQueryRegion(query);
  const hinted = regionHint ? [...index.byId.values()].filter((e) => e.region === regionHint) : [];
  const useRegion = hinted.length >= 3;

  // ② 收窄：soft（默认）= 只加权，全库都进候选；hard = 老口径整片过滤（回滚用）
  const candidates = mode === 'hard' && useRegion ? hinted : [...index.byId.values()];

  // ③ 种子分：lex 为主（无向量 → cos=0）
  const lexHits = searchBm25(index.bm25, query, Math.max(50, topK * 10));
  const lexMap = new Map(lexHits.map((h) => [h.id, h.score]));

  const scored: Hit[] = [];
  for (const e of candidates) {
    const lex = lexMap.get(e.id) ?? 0;
    const bonus = exactBonus(query, e.text, index.names);
    const seed = 0.35 * lex + bonus;
    if (seed <= 0) continue;

    const nw = nodeWeight(e, now, opts?.ownerId);
    const regionBoost = useRegion && e.region === regionHint ? REGION_BOOST : 1;
    // 场景锚（2026-10-30）：老逻辑只在「query 里出现完整会话名」时 ×1.3；
    // 现在改成按会话号匹配（`私聊（123）` / `private:123` 都认），并补上「同会话 ×1.12」「同时段 ×1.05」。
    const entryDigits = chatDigitsOf(String(e.src?.chat || ''));
    const grounding = entryDigits && query.includes(entryDigits) ? 1.3 : 1;
    const sameScene = sceneChat && entryDigits === sceneChat ? 1.12 : 1;
    let hourBias = 1;
    if (ctxHour >= 0) {
      const h = new Date(e.t).getHours();
      if (Number.isFinite(h)) {
        const d = Math.abs(h - ctxHour);
        if (Math.min(d, 24 - d) <= 2) hourBias = 1.05;
      }
    }
    const final = seed * nw * regionBoost * grounding * sameScene * hourBias * jitterOf(query, Math.floor(now / 60000)) * suppressFactor(e);

    if (final < minScore) continue;
    scored.push({
      id: e.id,
      text: e.text,
      region: e.region,
      level: normalizeLevel(e.level),
      weight: e.weight,
      hits: e.hits,
      t: e.t,
      gua: e.gua ?? 0,
      src: e.src,
      rev: e.rev, derivation: e.derivation, tags: e.tags, batch: e.batch,
      tConf: e.tConf,
      validity: e.validity,
      pin: e.pin,
      lastVerifiedAt: e.lastVerifiedAt,
      lastHitAt: e.lastHitAt,
      lex,
      seed,
      nodeW: nw,
      guaPenalty: 1,
      suppress: suppressFactor(e),
      regionBoost,
      grounding,
      spread: 0,
      moodBias: 1,
      final,
    });
  }

  // ④ 卦递减：按当前排序，同卦第 2/3/4 条依次 0.86/0.72/0.60
  scored.sort((a, b) => b.final - a.final);
  const guaCount = new Map<number, number>();
  for (const h of scored) {
    const n = guaCount.get(h.gua) ?? 0;
    guaCount.set(h.gua, n + 1);
    if (n > 0) {
      h.guaPenalty = sameGuaPenalty(n + 1);
      h.final *= h.guaPenalty;
    }
  }

  // ⑤ 图扩散：top-8 种子跑 PageRank，加成 ×0.30 归一。
  //    topK 随图规模伸缩（写死 32 会把召回条目挤出扩散结果，加成恒 0）。
  const seeds = scored.slice(0, 8).map((h) => h.id);
  if (seeds.length) {
    const pr = personalizedPageRank(index.adj, seeds, { topK: spreadTopKFor(index.nodes) });
    const prMap = new Map(pr.map((p) => [p.id, p.score]));
    for (const h of scored) {
      const p = prMap.get(h.id);
      if (p && p > 0) {
        h.spread = spreadBonus(p, spreadFactor);
        h.final += h.spread;
      }
    }
  }

  // ⑤.5 心情一致召回（AFT 的 mood-congruent recall，2026-10-30）：
  //   心情有方向时，情绪价同向的记忆更容易被想起、异向的轻微压一下。
  //   放在扩散之后、门限之前 —— 只重排**已经进候选**的条目，不扩召回、不把没过 minScore 的捞进来；
  //   心情平静（|valence|<0.15）时 moodBiasOf 直接返回 1，排序与没有这条通道时完全一致。
  const moodWeight = Number.isFinite(opts?.moodWeight) ? Number(opts?.moodWeight) : DEFAULT_MOOD_WEIGHT;
  if (opts?.mood && moodWeight > 0) {
    for (const h of scored) {
      const e = index.byId.get(h.id);
      const bias = moodBiasOf(e ? Number(e.valence) || 0 : 0, opts.mood, moodWeight);
      if (bias !== 1) {
        h.moodBias = bias;
        h.final *= bias;
      }
    }
  }

  // ⑥ 排序 + 门限 + 多样性（同 region 最多 regionCap 条；0 = 不限，候选池召回用）
  scored.sort((a, b) => b.final - a.final);
  const out: Hit[] = [];
  const regionCount = new Map<string, number>();
  for (const h of scored) {
    if (h.final < minScore) continue;
    const rc = regionCount.get(h.region) ?? 0;
    if (regionCap > 0 && rc >= regionCap) continue;
    regionCount.set(h.region, rc + 1);
    out.push(h);
    if (out.length >= topK) break;
  }
  return out;
}

/** 问题粗分区：只做「问什么」的规则判断（08 §5.1 ①）。 */
export function guessQueryRegion(query: string): string | null {
  if (/(谁|哪个人|认识|熟|关系|他|她)/.test(query)) return 'relation';
  if (/(什么时候|哪天|上次|那天|多久|前几天)/.test(query)) return 'episode';
  if (/(能不能|怎么|如何|为什么|是不是|有没有|什么)/.test(query)) return 'fact';
  if (/(喜欢|讨厌|爱吃|爱玩|口味)/.test(query)) return 'preference';
  return null;
}
