/**
 * imp.ts —— 重要度打分与带迟滞的等级映射（W4）
 *
 * 为什么换掉 `hits>=4→important` / `hits>=12→core`（22 号 §(a)(b) 的实证）：
 * - 旧判据用的是**召回偏置**，不是重要度：178 次召回 / 9 小时里单条最高只命中 5 次，
 *   全库 `hits>=4` 的 0 条、`hits>=12` 的只有「@我 叫妈妈」一条 5 字口水话。
 * - 召回只碰 5.0% 的库，所以「被召回 4 次」≈「碰巧落在能匹配的会话里」。
 *
 * 新判据 = 五因子（22 号）+ 第六因子 l2support（35 号合流要求）：
 *   imp = 100 × (0.35·freq + 0.20·src + 0.15·manual + 0.15·fresh + 0.10·surprise + 0.05·l2support)
 *
 * 迟滞（防抖）：
 *   - 升档需连续 2 夜达标（第一夜只记 streak，不动 level）→ 天然留一夜 shadow 观察期
 *   - 降档需连续 2 夜低于阈值×0.8
 *   - 一夜最多动一档；`pin` 免疫（永远 core，且不参与降档）
 *
 * 纯 ESM TypeScript、零依赖、零模型调用，可离线算。
 */
import type { Entry, EntryLevel } from './types.ts';
import { normalizeLevel } from './store.ts';
import { surpriseOf, weightVersionOf, WEIGHT_VERSION } from './ladder.ts';

export type ImpOpts = {
  /** 用于 fresh 计算的「现在」 */
  now?: number;
  /** 主人 QQ（src 因子 1.00） */
  ownerIds?: string[];
  /** 她自己 QQ（src 因子 0.70） */
  selfIds?: string[];
  /** entryId -> 被几条 active L2 命题引用（第六因子）。缺省视为 0。 */
  l2Support?: Map<string, number>;
  /** l2support 归一化上限：被 3 条命题引用就满分 */
  l2Max?: number;
  /** true = 只算不写 level（22 号 §155 建议第一周 shadow） */
  shadow?: boolean;
};

export type ImpStats = {
  scored: number;
  promoted: number;
  demoted: number;
  changed: number;
  /** 本夜达标但因迟滞还没升档的条数（下一夜会升） */
  pendingUp: number;
  tookMs: number;
};

// 默认不写死任何人：主人 QQ / 她自己 QQ 一律由配置传进来。
// （1.0 的默认值里硬编码了某台机器的号，装到别处会把陌生人当主人 —— 这里去掉。）
const DEFAULT_OWNER: string[] = [];
const DEFAULT_SELF: string[] = [];
/**
 * 她自己：昵称兜底（只有配置没给 selfIds 时才用，比裸 QQ 号更不易误伤）。
 * 2026-10-30：按主人要求改成「青 / 记忆星团」。单字昵称必须**完全相同**才算
 * （否则「青」会误伤「青涩」「小青」「青龙」这类群友的名字），多字昵称才用包含匹配。
 * 最稳的仍是配置 `memory.selfId`（她的 QQ 号），昵称只是没配时的兜底。
 */
const SELF_NICKS = ['青', '记忆星团'];

/** 昵称兜底匹配：单字 → 完全相同；多字 → 包含。 */
function selfNickMatch(speaker: string): boolean {
  const sp = String(speaker ?? '');
  if (!sp) return false;
  return SELF_NICKS.some((n) => (n.length <= 1 ? sp === n : sp.includes(n)));
}

/** 档位序号：normal 0 / important 1 / core 2 */
const LV_RANK: Record<EntryLevel, number> = { normal: 0, important: 1, core: 2 };
const RANK_LV: EntryLevel[] = ['normal', 'important', 'core'];

const T_IMP = 45;
const T_CORE = 70;
const T_CORE_HITS = 3;
/** 降档阈值 = 阈值 × 0.8 */
const T_IMP_DOWN = Math.round(T_IMP * 0.8);
const T_CORE_DOWN = Math.round(T_CORE * 0.8);

function clamp01(x: number): number {
  if (!Number.isFinite(x)) return 0;
  return x < 0 ? 0 : x > 1 ? 1 : x;
}

/** 五因子 + l2support 的明细（「记忆检视」要把「为什么是这个 imp」摊开看）。 */
export type ImpFactors = {
  /** 每个因子 0~1 */
  freq: number;
  src: number;
  manual: number;
  fresh: number;
  surprise: number;
  l2: number;
  /** 加权后的 0~100 整数，与 scoreImportance 完全一致 */
  score: number;
};

/** 五因子 + l2support 打分明细（0~1 + 总分）。scoreImportance 就是取它的 score。 */
export function importanceFactors(e: Entry, opts: ImpOpts = {}): ImpFactors {
  const now = opts.now ?? Date.now();
  const ownerIds = opts.ownerIds ?? DEFAULT_OWNER;
  const selfIds = opts.selfIds ?? DEFAULT_SELF;

  // freq：命中次数，12 次封顶（与 08 的 core 阈值同口径）
  // 注意：历史 `hits` 里混着「合并时 +1」（consolidate 旧版 :67）与人工脚本留下的假值，
  // 真实召回命中一定会同时写 `lastHitAt`（hits.ts 的 foldHits 负责折叠成主库）。
  // 所以没有 `lastHitAt` 的 hits 一律打 5 折，避免「@我 叫妈妈」那种 5 字口水话靠假 hits=13 升档。
  const hits = Math.max(0, Number(e.hits || 0));
  const realHit = Boolean(e.lastHitAt);
  const freq = clamp01((Math.log1p(hits) / Math.log1p(12)) * (realHit ? 1 : 0.5));

  // src：谁说的（0.20 权重是「底噪」，防止群友口水话靠频次爬上来）
  // 只看 speaker：`ownerId` 是「这条记忆归属于谁」（几乎全是主人），拿它判断会把人人的话都算成主人说的。
  const sp = String(e.src?.speaker ?? '');
  const batch = String(e.batch ?? '');
  let src = 0.45;
  if (ownerIds.some((o) => o && sp.includes(o)) || sp.includes('主人')) src = 1.0;
  else if (selfIds.some((s) => s && sp.includes(s)) || selfNickMatch(sp)) src = 0.7;
  else if (batch.startsWith('qqa')) src = 0.2;

  // manual：主人显式记号
  const manual = (e as Entry & { pin?: true }).pin ? 1.0 : 0;

  // fresh：慢衰减，只做微调，不靠它排序
  const t = Date.parse(String(e.t || '')) || now;
  const ageDays = Math.max(0, (now - t) / 86400000);
  const fresh = clamp01(Math.exp(-ageDays / 45));

  // surprise：用写入时的 w0 = base × (1 + s) 反推。
  // C 批（2026-11-06）：口径收进 ladder.surpriseOf 一处 —— 新条目（wv=2）的 weight
  // 是纯原子值，老条目的 weight 里混着历史晋升倍数，两种都由那个函数按同一把尺子处理。
  // 别在这里再写一遍 `w / bw - 1`：两处口径一旦分叉，就是 decay.ts 警告过的「四个数打架」。
  const bw = src >= 1 ? 4.0 : 1.5;
  const surprise = clamp01(surpriseOf(e, bw));

  // l2support：被几条 active L2 命题引用（35 号要求补的第六因子）
  const sup = opts.l2Support?.get(e.id) ?? 0;
  const l2 = clamp01(sup / Math.max(1, opts.l2Max ?? 3));

  const raw = 0.35 * freq + 0.2 * src + 0.15 * manual + 0.15 * fresh + 0.1 * surprise + 0.05 * l2;
  return { freq, src, manual, fresh, surprise, l2, score: Math.round(100 * clamp01(raw)) };
}

/** 五因子 + l2support 打分（0~100 整数） */
export function scoreImportance(e: Entry, opts: ImpOpts = {}): number {
  return importanceFactors(e, opts).score;
}

/**
 * 用一次打分结果更新表里的 imp / impAt / impStreak；shadow 模式下不动 level。
 *
 * impStreak 语义：正数 = 连续达标夜数，负数 = 连续不达标夜数，0 = 不连续。
 * 升档条件 `streak >= 1` 意味着「上一夜也达标」，所以第一夜绝不会升 —— 这就是 shadow 期。
 */
export function applyImportance(entries: Entry[], opts: ImpOpts = {}): ImpStats {
  const t0 = Date.now();
  const now = opts.now ?? Date.now();
  const at = new Date(now).toISOString();
  const shadow = opts.shadow === true;
  const stats: ImpStats = { scored: 0, promoted: 0, demoted: 0, changed: 0, pendingUp: 0, tookMs: 0 };

  for (const e of entries) {
    if (e.invalid) continue;

    const imp = scoreImportance(e, opts);
    const cur = normalizeLevel(e.level);
    const hits = Math.max(0, Number(e.hits || 0));
    const pin = Boolean((e as Entry & { pin?: true; impStreak?: number }).pin);
    const prevStreak = Number((e as Entry & { pin?: true; impStreak?: number }).impStreak || 0);

    // 达标判定
    const upCore = imp >= T_CORE && hits >= T_CORE_HITS;
    const upImp = imp >= T_IMP;
    const targetRank = pin ? 2 : upCore ? 2 : upImp ? 1 : 0;
    const curRank = LV_RANK[cur];

    // streak：比当前档更高 → 正；比当前档更低且低于降档线 → 负；否则归零（不连续）
    let streak: number;
    if (pin) {
      streak = Math.max(1, prevStreak);
    } else if (targetRank > curRank) {
      streak = (prevStreak > 0 ? prevStreak : 0) + 1;
    } else if (targetRank < curRank) {
      const downLine = curRank === 2 ? T_CORE_DOWN : T_IMP_DOWN;
      streak = imp < downLine ? (prevStreak < 0 ? prevStreak : 0) - 1 : 0;
    } else {
      streak = 0;
    }

    // 决定是否动档（一夜最多一档）
    // QQA 人物卡（batch=qqa-*，weight=3，人工维护的高价值资产）免疫降档：
    // 它们本来是 08 设计里的 L2/L3 层，不该被「有没有被召回」这条判据打下来。
    const personaLike = String(e.batch ?? '').startsWith('qqa') && curRank > 0;
    let nextRank = curRank;
    if (pin) {
      nextRank = 2;
    } else if (targetRank > curRank && prevStreak >= 1) {
      nextRank = curRank + 1;
    } else if (targetRank < curRank && prevStreak <= -1 && !personaLike) {
      nextRank = curRank - 1;
    }

    if (targetRank > curRank && prevStreak < 1) stats.pendingUp++;

    const nextLevel = RANK_LV[Math.max(0, Math.min(2, nextRank))];
    const changedLevel = nextLevel !== cur;

    const row = e as Entry & { imp?: number; impAt?: string; impStreak?: number };
    row.imp = imp;
    row.impAt = at;
    row.impStreak = streak;

    stats.scored++;

    if (!shadow) {
      if (changedLevel) {
        if (RANK_LV.indexOf(nextLevel) > curRank) {
          e.level = nextLevel;
          // C 批（2026-11-06）：新条目（wv=2）不再把晋升倍数烤进 weight ——
          // `ladder.weightOf()` 会按 level 现乘 1.2^档位，改公式零回填。
          // 老条目（没有 wv）保持原行为，否则 528 条的权重会在下次巩固时集体掉一截。
          if (weightVersionOf(e) < WEIGHT_VERSION) e.weight = Math.min(Number(e.weight || 1) * 1.2, 99);
          stats.promoted++;
        } else {
          e.level = nextLevel;
          stats.demoted++;
        }
        stats.changed++;
      }
    }
  }

  stats.tookMs = Date.now() - t0;
  return stats;
}
