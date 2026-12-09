/**
 * decay.ts —— 时间衰减 / 回想保真度（W10，2026-10-29）
 *
 * 两件事，分开用：
 *
 * 一、`decayOf()` —— 连续的衰减值 exp(-Δt/τ)（0~1，**不是**离散档位）
 *   替换 `search.ts:103-111` 里 `nodeWeight()` 的 τ 取法（那里按 level 硬取 365/30/7 天）。
 *   为什么换：`level` 只有三档且几乎全是 normal（实测 1665/1733），
 *   等于全库共用 τ=7 天 —— 30 天后权重 0.014，跟被删没区别。而 `imp` 是 0–100 的连续值
 *   （实测 1445 条有值），拿它定半衰期才有分辨力。
 *
 * 二、`recallFidelity()` —— 三档「回想保真度」（fresh / fuzzy / trace）
 *   **只给注入时的措辞提示用，不参与检索打分、不落库**。
 *
 * 为什么坚持不落库（37 号 §5.1，lead 2026-10-29 拍板）：
 *   库里已经有 `weight`（exp 衰减）、`imp`（五因子 0–100）、检索时现算的 `nodeWeight`
 *   三个数值了。再加一个离散枚举档位，四者一旦不同步，日志里就会同时出现
 *   「imp 说重要 / clarity 说模糊 / 检索权重说中等」，而**没有任何一条能判定谁对**。
 *   所以保真度是"算出来的视图"，不是"存下来的状态"：零迁移、零新字段、改公式不必回填。
 *
 * 为什么还是要露（lead 的理由，我认同）：
 *   现在 1733 条对她只有两种状态 —— 召回到（当确凿事实说）/ 没召回到（当没这回事）。
 *   中间那档「我记得好像有这么回事，但细节不准」正是人最常待的地方，
 *   也是她最需要老实的地方（主人原话：「反问不丢人，猜错十次才丢人」）。
 *
 * 纯 ESM TypeScript、零依赖、零模型调用，可离线算。
 */
import type { Entry } from './types.ts';
import { normalizeLevel } from './store.ts';

const DAY = 86_400_000;

/** 保真度三档。注意：**不是** level，也不是 clarity，只是渲染时的措辞提示。 */
export type RecallFidelity = 'fresh' | 'fuzzy' | 'trace';

/**
 * τ（半衰期天数）按 imp 分档。imp 越高，忘得越慢。
 *
 * 阈值 70 / 45 不是拍脑袋 —— 直接对齐 `imp.ts:54-59` 的晋升阈值：
 *   T_CORE=70（core 门槛）→ 365 天
 *   T_IMP=45（important 门槛）→ 90 天
 *   其余 normal → 70 天
 * 这样「档位」和「遗忘速度」用同一套分界线，不会出现"升成 core 但 30 天就沉底"的矛盾。
 *
 * **normal 从 30 改成 70（v0.8.22，2026-11-06）**：
 * 拿它跟 `cortico-world-memory-weight` 对了一遍，我们的「清楚期」只有它的 43%，
 * 而且这个差**全部来自 τ**（它 77 天、我们 30 天），跟阈值设计无关
 * —— 两边「清楚期」都只占自己 τ 的 0.32–0.36。
 * 30 天意味着一条普通记忆 10.7 天就开始说不出细节，对「她记得我们的事」这个目标太急了。
 * 70 天 → 清楚 25.0 天（跟它的自动卡 24.8 持平）、只剩印象 73.5 天。
 * 换算口诀：**清楚天数 = τ × 0.3567**，想要几天自己反解（配置 `memory.recall.tauDays`）。
 */
export const TAU_DEFAULTS = {
  core: 365,
  important: 90,
  normal: 70,
} as const;

/** 运行时覆盖（`world.start()` 从配置里读一次；进程级，别在热路径里改）。 */
export type TauDays = { core: number; important: number; normal: number };

let CURRENT_TAU: TauDays = { ...TAU_DEFAULTS };

/** 覆盖 τ。传 `undefined` 的档位保持默认；传 0/负数/nan 忽略。 */
export function setTauDays(over?: Partial<TauDays> | null): TauDays {
  const next: TauDays = { ...TAU_DEFAULTS };
  for (const k of ['core', 'important', 'normal'] as const) {
    const v = Number(over?.[k]);
    if (Number.isFinite(v) && v > 0) next[k] = Math.max(1, Math.min(3650, v));
  }
  CURRENT_TAU = next;
  return next;
}

/** 当前生效的 τ（面板/自检要看它，别去读常量）。 */
export function currentTauDays(): TauDays {
  return { ...CURRENT_TAU };
}

/** 与 imp.ts 的 T_CORE / T_IMP 保持一致（那边改了这边要跟）。 */
export const IMP_CORE = 70;
export const IMP_IMPORTANT = 45;

/** 保真度阈值：≥0.70 直接引用；0.35~0.70 加软化词；<0.35 只说印象。 */
export const FIDELITY_FRESH_MIN = 0.7;
export const FIDELITY_FUZZY_MIN = 0.35;

/** 复习底上限：recallCount 每 +1 加 0.02，最多加 0.12（对齐 SurfCore `min(12, recallCount*2)`）。 */
export const REVIEW_STEP = 0.02;
export const REVIEW_CAP = 0.12;

/** 注入时给模型的措辞提示（**提示，不是台词**：让模型自己组织句子，别硬编码这句）。 */
export const FIDELITY_HINT: Record<RecallFidelity, string> = {
  fresh: '（这条记清楚，可以直接引用细节）',
  fuzzy: '（这条有点模糊：说的时候加"我记得好像""大概""印象里"这类软化词，别把它当确凿事实）',
  trace: '（这条只剩印象：只说个大概方向，别给细节；被追问就说记不太清了）',
};

/** τ 取多少天：优先看 imp，没有 imp 的历史条目退回 level（与 search.ts 的 TAU_DAYS 兼容）。 */
export function tauDaysFor(entry: Entry): number {
  const tau = CURRENT_TAU;
  const imp = Number(entry.imp);
  if (Number.isFinite(imp) && entry.imp !== undefined && entry.imp !== null) {
    if (imp >= IMP_CORE) return tau.core;
    if (imp >= IMP_IMPORTANT) return tau.important;
    return tau.normal;
  }
  const lv = normalizeLevel(entry.level);
  if (lv === 'core') return tau.core;
  if (lv === 'important') return tau.important;
  return tau.normal;
}

/** 复习底：被联想/召回得越多，衰减越慢（最多 +0.12）。 */
export function reviewBoostOf(entry: Entry): number {
  const n = Number(entry.recallCount || 0);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.min(REVIEW_CAP, n * REVIEW_STEP);
}

/** 衰减的计时锚点：最近一次被"碰"的时间 → 最近一次被注入的时间 → 说话时间。 */
export function decayAnchorOf(entry: Entry): number {
  const raw = entry.lastSeenAt || entry.lastHitAt || entry.t;
  const ts = raw ? Date.parse(raw) : NaN;
  return Number.isFinite(ts) ? ts : Date.now();
}

/**
 * 连续衰减值 0~1：`exp(-Δt/τ) + 复习底`，夹在 [0,1]。
 *
 * 注意它**不乘 level 权重**（`W_LEVEL`）也不乘主人加成 —— 那些是排序的事，
 * 在 `search.ts` 里做；这里只回答"这条记忆还剩多少新鲜度"。
 */
export function decayOf(entry: Entry, now: number = Date.now()): number {
  const tau = tauDaysFor(entry);
  const deltaDays = Math.max(0, (now - decayAnchorOf(entry)) / DAY);
  const base = Math.exp(-deltaDays / tau);
  return Math.max(0, Math.min(1, base + reviewBoostOf(entry)));
}

/** 是否属于"永远不许说记不清"的条目：人工置顶，或 imp 已到 core 档。 */
export function isPinnedOrCore(entry: Entry): boolean {
  const pinned = entry.pinned === true || (entry as Entry & { pin?: unknown }).pin === true;
  if (pinned) return true;
  const imp = Number(entry.imp);
  return Number.isFinite(imp) && entry.imp !== undefined && imp >= IMP_CORE;
}

/**
 * 三档保真度。纯函数，两个入参之外无状态。
 *
 * 约束（lead 2026-10-29 拍板的三条）：
 *  ① 不落库：每次现算，零迁移；
 *  ② 不改 `cov` / `rank`：检索判据和话术彻底解耦；
 *  ③ `pinned` 与 `imp ≥ 70` 恒 fresh —— 主人交代过的事不许说"我记不清了"。
 */
export function recallFidelity(entry: Entry, now: number = Date.now()): RecallFidelity {
  if (isPinnedOrCore(entry)) return 'fresh';
  const d = decayOf(entry, now);
  if (d >= FIDELITY_FRESH_MIN) return 'fresh';
  if (d >= FIDELITY_FUZZY_MIN) return 'fuzzy';
  return 'trace';
}

/** 给一条命中算「该怎么措辞」，注入层直接拼在记忆行后面。 */
export function fidelityHintOf(entry: Entry, now: number = Date.now()): string {
  return FIDELITY_HINT[recallFidelity(entry, now)];
}
