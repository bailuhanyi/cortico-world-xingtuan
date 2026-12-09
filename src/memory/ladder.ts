/**
 * ladder.ts —— 「这条记忆现在还剩多少」的唯一出口（C 批，2026-11-06）
 *
 * 以前同一个问题有四个答案：
 *   `weight`（写进去的惊讶度，还会被晋升 ×1.2、自降 ×0.9/×0.5 继续改）
 *   `imp`（五因子 0–100）
 *   `search.nodeWeight`（W_LEVEL × 主人加成 × exp 衰减）
 *   `decay.decayOf`（exp 衰减 + 复习底）
 * 四个数被不同地方读，一旦不同步，日志里就会出现
 * 「imp 说重要 / 保真度说模糊 / 检索权重说中等」而**没有任何一条能判定谁对**
 * —— 这句是 decay.ts:15-19 自己写的隐患，这里把它收掉。
 *
 * 现在所有「她记不记得清」都从 `ladderOf()` 出：面板的清晰度、注入的措辞、
 * 常驻块的形态（A 批）、待办的呈现（B 批）。
 *
 * 两个概念分开，别再混：
 *   ① `weightOf()`  ——「这条本身有多重」：惊讶度 + 晋升 + 自降的累加，给排序 / 二爻用；
 *   ② `ladderOf()`  ——「它现在还剩多新鲜」：时间衰减，给呈现用。
 *   检索权重 = ① × ② 才是对的，但**呈现只该看 ②**（一条很重要的旧事一样会变模糊）。
 *
 * 权重版本 `wv`：
 *   `0`（缺省）= 老条目：`weight` 里已经烤进了 ×1.2 / ×0.9，`weightOf` 原样返回；
 *   `2`        = 新条目（2026-11-06 起）：`weight` 只存 `base × (1 + 惊讶度)`，
 *                晋升/自降**每次现算** —— 以后改公式不用回填库。
 *
 * 这样 528 条老条目一个字节都不用动（零迁移），新条目从出生就是「零回填」。
 * 想彻底切到 wv=2，只需要跑一天 `tools/reweight.mjs`（把老条目的 weight 除以
 * 它已经烤进去的倍数），不必改这里的任何一行。
 *
 * 纯 ESM TypeScript、零依赖、零模型调用。
 */
import type { Entry } from './types.ts';
import { baseWeight, normalizeLevel } from './store.ts';
import {
  decayOf, decayAnchorOf, tauDaysFor, recallFidelity,
  FIDELITY_FRESH_MIN, FIDELITY_FUZZY_MIN,
  type RecallFidelity,
} from './decay.ts';

/** 当前写入的权重版本。老条目没有这个字段 → 视为 0。 */
export const WEIGHT_VERSION = 2;

/** 晋升一档乘多少（老口径 imp.ts:214 / consolidate.ts:130 都是 ×1.2）。 */
export const PROMOTE_STEP = 1.2;

/** 主动回忆自测失败一次乘多少（selfrecall.ts:174 的 ×0.9）。 */
export const SELF_MISS_STEP = 0.9;

/** 档位序号：normal 0 / important 1 / core 2。 */
const LV_RANK: Record<string, number> = { normal: 0, important: 1, core: 2 };

const DAY = 86_400_000;

/** 这条的基线：主人 4.0 / 其他人 1.5（store.baseWeight 的口径，别在别处重写）。 */
export function baseOf(e: Entry, ownerId?: string): number {
  return baseWeight(ownerId || e.ownerId, e.src?.speakerId);
}

/** 晋升倍率：1.2^档位。档位由 `level` 表达，所以不用再往 weight 里烤一遍。 */
export function promoteBoostOf(e: Entry): number {
  return PROMOTE_STEP ** (LV_RANK[normalizeLevel(e.level)] ?? 0);
}

/** 自降倍率：0.9^失败次数（`selfMiss` 是条目自己的字段，可直接推导）。 */
export function selfPenaltyOf(e: Entry): number {
  const miss = Math.max(0, Number((e as Entry & { selfMiss?: number }).selfMiss) || 0);
  return SELF_MISS_STEP ** miss;
}

/** 权重版本：没有 `wv` 的都是老条目（weight 里已烤进倍率）。 */
export function weightVersionOf(e: Entry): number {
  const v = Number((e as Entry & { wv?: number }).wv);
  return Number.isFinite(v) && v > 0 ? v : 0;
}

/**
 * 惊讶度 0~1：`weight` 相对基线的超出部分。
 *
 * 新条目（wv=2）可以直接除出来；老条目（wv=0）的 weight 里混着晋升倍数，
 * 但 imp.ts 一直就是这么反推的（`w / bw - 1`），这里保持一致 —— **不要为了
 * 「更准」改老条目的口径**，那会让 528 条的 imp 全跳一次。
 */
export function surpriseOf(e: Entry, base?: number): number {
  const bw = base ?? baseOf(e);
  const w = Number(e.weight);
  if (!Number.isFinite(w) || w <= 0) return 0;
  return Math.max(0, Math.min(1, w / bw - 1));
}

/**
 * 这条记忆本身有多重（排序 / 二爻 的输入）。
 *
 * wv=2：`base × (1 + 惊讶度) × 晋升 × 自降` —— 后两项每次现算，改公式零回填；
 * wv=0：返回写进去的 `weight`，一个数都不改（老库原样）。
 */
export function weightOf(e: Entry, opts?: { ownerId?: string }): number {
  const base = baseOf(e, opts?.ownerId);
  if (weightVersionOf(e) >= WEIGHT_VERSION) {
    const w = base * (1 + surpriseOf(e, base)) * promoteBoostOf(e) * selfPenaltyOf(e);
    return Math.max(0.1, Math.min(99, Math.round(w * 100) / 100));
  }
  const stored = Number(e.weight);
  return Number.isFinite(stored) && stored > 0 ? stored : base;
}

/** 保真度 → 呈现档位。三档同名，但这里明确它是「呈现」不是「状态」（不落库）。 */
export type LadderStage = RecallFidelity;

/** 给定衰减值算档位（阈值只在 decay.ts 里定义一次）。 */
export function stageOf(decay: number, pinned = false): LadderStage {
  if (pinned) return 'fresh';
  if (decay >= FIDELITY_FRESH_MIN) return 'fresh';
  if (decay >= FIDELITY_FUZZY_MIN) return 'fuzzy';
  return 'trace';
}

/**
 * 从现在起还要多少天才会掉到 `target` 以下（**相对现在**，不是相对锚点）。
 *
 * 反解 `exp(-t/τ) + 复习底 = target`：`t = -τ · ln(target - boost)`，
 * 那个 t 是从锚点算的，再减去已经过去的 `ageDays` 才是「还有几天」。
 * 复习底已经把 target 顶穿了（`target <= boost`）时返回 0 —— 它永远不会掉下去。
 * 返回 `null` 表示「算不出来」（τ 读不出来）。
 */
export function daysUntil(e: Entry, target: number, now = Date.now()): number | null {
  const tau = tauDaysFor(e);
  if (!(tau > 0)) return null;
  const ageDays = Math.max(0, (now - decayAnchorOf(e)) / DAY);
  const base = Math.exp(-ageDays / tau);
  const boost = Math.max(0, decayOf(e, now) - base);
  const head = target - boost;
  if (!Number.isFinite(head)) return null;
  if (head <= 0) return 0;          // 复习底已经把它顶在阈值之上，永远不会掉
  if (head >= 1) return 0;          // 阈值 ≥ 当前值，等于已经掉了
  return Math.max(0, Math.round((-tau * Math.log(head) - ageDays) * 10) / 10);
}

export type Ladder = {
  /** 基线：主人 4.0 / 其他人 1.5 */
  base: number;
  /** 惊讶度 0~1 */
  surprise: number;
  /** 晋升倍率 1.2^档位（wv=2 时才真的乘进 weight） */
  promote: number;
  /** 自降倍率 0.9^失败次数 */
  selfPenalty: number;
  /** 权重（排序 / 二爻 用；见 weightOf） */
  weight: number;
  /** τ（天） */
  tau: number;
  /** 衰减值 0~1（呈现用；见 decayOf） */
  decay: number;
  /** 呈现档位 */
  stage: LadderStage;
  /** 距锚点多少天 */
  ageDays: number;
  /** 锚点（毫秒） */
  anchor: number;
  /** 还要几天掉出 fresh / 掉出 fuzzy（0 = 已经掉了，null = 算不出） */
  daysToFuzzy: number | null;
  daysToTrace: number | null;
  /** 人工置顶或 imp 到 core 档：永远 fresh、不许说「记不清」 */
  pinned: boolean;
  /** 为什么是这个值（面板「记忆检视」摊开给人看，模型看不到） */
  why: { imp: number | null; level: string; hits: number; recallCount: number; weightVersion: number };
};

/**
 * 一次算全：她把这条记成什么样，全看这个函数的返回值。
 *
 * @param e 条目（只读，绝不改）
 * @param now 「现在」（测试里传固定值）
 * @param opts.ownerId 主人 QQ；不给就用条目自己的 `ownerId`
 */
export function ladderOf(e: Entry, now = Date.now(), opts?: { ownerId?: string }): Ladder {
  const base = baseOf(e, opts?.ownerId);
  const tau = tauDaysFor(e);
  const decay = decayOf(e, now);
  const pinned = e.pinned === true
    || (e as Entry & { pin?: boolean }).pin === true
    || (Number.isFinite(Number(e.imp)) && e.imp !== undefined && Number(e.imp) >= 70);
  return {
    base,
    surprise: surpriseOf(e, base),
    promote: promoteBoostOf(e),
    selfPenalty: selfPenaltyOf(e),
    weight: weightOf(e, opts),
    tau,
    decay,
    stage: stageOf(decay, pinned),
    ageDays: Math.max(0, (now - decayAnchorOf(e)) / DAY),
    anchor: decayAnchorOf(e),
    daysToFuzzy: daysUntil(e, FIDELITY_FRESH_MIN, now),
    daysToTrace: daysUntil(e, FIDELITY_FUZZY_MIN, now),
    pinned,
    why: {
      imp: Number.isFinite(Number(e.imp)) ? Number(e.imp) : null,
      level: String(normalizeLevel(e.level)),
      hits: Math.max(0, Number(e.hits) || 0),
      recallCount: Math.max(0, Number(e.recallCount) || 0),
      weightVersion: weightVersionOf(e),
    },
  };
}
