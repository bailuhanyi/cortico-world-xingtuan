/**
 * cost.ts —— 花费守门（xingtuan 的一个小时钟）
 *
 * 读 Coopanion 的 `data/usage.jsonl`（每次模型调用一行，含美元金额），
 * 按 `config.json` 的 `usage.rates.CNY` 折成人民币，算「今天花了多少」。
 * 每涨 ¥1 给青推一条内部事件（她会当成「想起来了」那样读进上下文），
 * 到每天上限时再推一条「额度用完」。
 *
 * 只做三件事：读文件、写一个很小的状态文件、返回要推的文本。
 * 不碰配置、不发 QQ、不重启任何东西 —— 推送由 world.ts 做。
 */

import { closeSync, existsSync, openSync, readFileSync, readSync, statSync, writeFileSync } from 'node:fs';

const PAD = (n: number): string => String(n).padStart(2, '0');

/** 本地日期（跟日报同一个口径：Asia/Shanghai 的「今天」）。 */
export function localDay(ms: number, timeZone = 'Asia/Shanghai'): string {
  try {
    const p = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ms));
    return p; // en-CA 是 YYYY-MM-DD
  } catch {
    const d = new Date(ms);
    return `${d.getFullYear()}-${PAD(d.getMonth() + 1)}-${PAD(d.getDate())}`;
  }
}

export interface CostGuardState {
  /** 本地日期 YYYY-MM-DD */
  date: string;
  /** 已经提醒到第几档（¥1 一档，上限档 = budget） */
  level: number;
  /** 当天是否已经报过「额度用完」 */
  over: boolean;
}

export interface CostGuardOptions {
  /** usage.jsonl 路径 */
  usageFile: string;
  /** 状态文件路径（很小的 JSON） */
  stateFile: string;
  /** 阈值设置文件（`{budgetCny, stepCny}`，可缺省；改它不用重启应用） */
  settingsFile?: string;
  /** 人民币汇率（config.json 的 usage.rates.CNY） */
  rateCny: number;
  /** 每天上限（元） */
  budgetCny?: number;
  /** 每涨多少元提醒一次 */
  stepCny?: number;
  /** 取「现在」用的时钟，测试可注入 */
  now?: () => number;
}

export const COST_GUARD_DEFAULTS = { budgetCny: 5, stepCny: 1 };

/**
 * 官方价目（美元 / 百万 token）：缓存输入 / 未缓存输入 / 输出，[平时, 高峰]。
 *
 * 为什么要有这张表：应用自带的价目表不认识 0.2.16 之后出现的
 * `deepseek-v4.1-flash` / `deepseek-v4-pro`，这些调用在 usage.jsonl 里 `charges` 为空。
 * 只认 charges 的话守门一整天都停在第 0 档、一条都不响 —— 2026-10-31 实际就是这样：
 * 当天 230 次调用全记 ¥0，她「看不见自己花了多少」。所以这里按官方价补一个估算兜底。
 * 表与 `tools/cost-report.mjs` 同一份；来源 https://api-docs.deepseek.com/quick_start/pricing（2026-10 核对）。
 */
export const COST_PRICES: Record<string, { cached: [number, number]; uncached: [number, number]; output: [number, number] }> = {
  'deepseek-flash': { cached: [0.003, 0.006], uncached: [0.15, 0.3], output: [0.6, 1.2] },
  'deepseek-v4.1-flash': { cached: [0.003, 0.006], uncached: [0.15, 0.3], output: [0.6, 1.2] },
  'deepseek-v4-flash': { cached: [0.003, 0.006], uncached: [0.15, 0.3], output: [0.6, 1.2] },
  'deepseek-v4-pro': { cached: [0.022, 0.044], uncached: [0.66, 1.32], output: [1.98, 3.96] },
};

/** 高峰：北京时间（Asia/Shanghai）周一至周五 09:00–12:00 / 14:00–18:00，2 倍价。 */
export function isPeakAt(ms: number, timeZone = 'Asia/Shanghai'): boolean {
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone, weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    }).formatToParts(new Date(ms));
    const get = (type: string): string => parts.find((p) => p.type === type)?.value ?? '';
    const wd = get('weekday');
    if (wd === 'Sat' || wd === 'Sun') return false;
    const min = (Number(get('hour')) % 24) * 60 + Number(get('minute'));
    return (min >= 540 && min < 720) || (min >= 840 && min < 1080);
  } catch {
    return false;
  }
}

/** 读一条记录的已计价美元金额（应用自带价目表算的）；没有就 0。 */
function chargesOf(row: unknown): number {
  const r = row as { attempt?: { charges?: Array<{ knownAmount?: number; amount?: number }> } };
  const charges = r?.attempt?.charges;
  if (!Array.isArray(charges)) return 0;
  let sum = 0;
  for (const c of charges) sum += Number(c?.knownAmount ?? c?.amount ?? 0) || 0;
  return sum;
}

/**
 * 按官方价目估算一条记录（美元）。账本没计价（charges 为空）时用它兜底；
 * 模型不在表里、或没有 token 字段 → 0（宁可低报，也不瞎猜）。
 */
export function estimateUsdOf(row: unknown, nowMs: number): number {
  const r = row as { model?: string; promptTokens?: number; completionTokens?: number; cacheHitTokens?: number };
  const price = COST_PRICES[String(r?.model ?? '')];
  if (!price) return 0;
  const peak = isPeakAt(nowMs) ? 1 : 0;
  const cached = Math.max(0, Number(r?.cacheHitTokens ?? 0) || 0);
  const prompt = Math.max(0, Number(r?.promptTokens ?? 0) || 0);
  const uncached = Math.max(0, prompt - cached);
  const output = Math.max(0, Number(r?.completionTokens ?? 0) || 0);
  return cached * price.cached[peak] / 1e6
    + uncached * price.uncached[peak] / 1e6
    + output * price.output[peak] / 1e6;
}

/** 一天的小账：美元总额里有多少是估算的、一共几次调用。 */
interface DayBucket {
  usd: number;
  est: number;
  calls: number;
}

/**
 * 增量读账本：记住上次读到哪（文件大小），只解析新追加的行。
 * 文件被清空/换掉（变小）时整份重读。
 */
class UsageTail {
  private size = 0;
  private readonly byDay = new Map<string, DayBucket>();
  private readonly file: string;

  constructor(file: string) {
    this.file = file;
  }

  /** 某一天（本地）的小账；没有就是全 0。 */
  bucketOn(day: string): DayBucket {
    try {
      const st = statSync(this.file);
      if (st.size < this.size) {
        this.size = 0;
        this.byDay.clear();
      }
      if (st.size === this.size) return this.byDay.get(day) ?? { usd: 0, est: 0, calls: 0 };
      const len = st.size - this.size;
      const buf = Buffer.allocUnsafe(len);
      const fd = openSync(this.file, 'r');
      try {
        let read = 0;
        while (read < len) {
          const n = readSync(fd, buf, read, len - read, this.size + read);
          if (n <= 0) break;
          read += n;
        }
        this.size += read;
        this.ingest(buf.subarray(0, read));
      } finally {
        closeSync(fd);
      }
    } catch {
      // 文件读不到（应用没建、权限、正在轮转）就沿用上次的账；下一次再试。
    }
    return this.byDay.get(day) ?? { usd: 0, est: 0, calls: 0 };
  }

  private ingest(chunk: Buffer): void {
    const text = chunk.toString('utf8');
    const lines = text.split(/\r?\n/);
    // 最后一段可能是写了一半的行：把接不上的尾巴还给 size，下次重读（usage.jsonl 是逐行 append）。
    let tail = 0;
    if (!text.endsWith('\n') && lines.length) {
      tail = Buffer.byteLength(lines[lines.length - 1]!, 'utf8');
      this.size -= tail;
      lines.pop();
    }
    for (const line of lines) {
      if (!line.trim()) continue;
      try {
        const row = JSON.parse(line) as { ts?: string };
        const t = Date.parse(String(row.ts ?? ''));
        if (!Number.isFinite(t)) continue;
        // 账本计价了就以账本为准；没计价（新模型名没有价目）才按官方价估算。
        const recorded = chargesOf(row);
        const est = recorded > 0 ? 0 : estimateUsdOf(row, t);
        const day = localDay(t);
        const b = this.byDay.get(day) ?? { usd: 0, est: 0, calls: 0 };
        b.usd += recorded + est;
        b.est += est;
        b.calls += 1;
        this.byDay.set(day, b);
        // 顺带清掉很老的日期，别让 Map 无限长
        if (this.byDay.size > 400) {
          const cutoff = localDay(Date.now() - 120 * 86400000);
          for (const k of this.byDay.keys()) if (k < cutoff) this.byDay.delete(k);
        }
      } catch { /* 坏行跳过 */ }
    }
  }
}

function readState(file: string): CostGuardState | null {
  try {
    const s = JSON.parse(readFileSync(file, 'utf8')) as CostGuardState;
    if (typeof s?.date === 'string' && typeof s?.level === 'number' && typeof s?.over === 'boolean') return s;
  } catch { /* 没状态文件 = 第一次 */ }
  return null;
}

function writeState(file: string, state: CostGuardState): void {
  try { writeFileSync(file, `${JSON.stringify(state, null, 2)}\n`, 'utf8'); } catch { /* 写不进就下次再试 */ }
}

const yuan = (n: number): string => n.toFixed(2);

/** 一天的小账（人民币）。estimatedCny = 其中按官方价目估算的部分。 */
export interface CostDay {
  /** 本地日期 YYYY-MM-DD */
  day: string;
  cny: number;
  estimatedCny: number;
  /** 当天调用次数 */
  calls: number;
}

export interface CostReportInput {
  /** 按日期升序；最后一条是今天 */
  days: CostDay[];
  budget: number;
  step: number;
  over: boolean;
}

const countText = (n: number): string => n.toLocaleString('en-US');

/**
 * 把日账排成给青看的文本（`xingtuan_cost` 工具的唯一出口）。
 * 口径：实数 + 说明哪部分是估的；绝不把估算说成账单。
 */
export function formatCostReport(r: CostReportInput): string {
  const budget = Math.max(0.01, Number(r.budget) || COST_GUARD_DEFAULTS.budgetCny);
  const days = Array.isArray(r.days) ? r.days : [];
  const today = days[days.length - 1];
  const todayMd = today ? today.day.slice(5) : '--';
  if (!today || !today.calls) {
    return `今天（${todayMd}）账本里还没有调用记录，¥0.00；每天上限 ¥${yuan(budget)}。`
      + '查不到就说今天还没花，别编数。';
  }
  const left = budget - today.cny;
  const head = r.over || left <= 0
    ? `今天（${todayMd}）已经花了 ¥${yuan(today.cny)}（${countText(today.calls)} 次调用），超过每天上限 ¥${yuan(budget)} 了。接下来能省就省。`
    : `今天（${todayMd}）花了 ¥${yuan(today.cny)}（${countText(today.calls)} 次调用），每天上限 ¥${yuan(budget)}，还剩 ¥${yuan(left)}。`;
  const est = today.estimatedCny > 0
    ? `其中 ¥${yuan(today.estimatedCny)} 是按官方价目估算的（应用价目表不认识这些模型名，账本原本记 ¥0）—— 是估算，不是扣款单。`
    : '';
  const trend = days.length > 1
    ? ['最近几天的日账：', ...days.map((d) => `- ${d.day.slice(5)} ¥${yuan(d.cny)}（${d.calls ? `${countText(d.calls)} 次调用` : '没有调用'}）`)].join('\n')
    : '';
  return [head, est, trend, '这是按本机 usage.jsonl + 官方价目算的，不是账单；被问就照这个说，别自己加减。']
    .filter(Boolean)
    .join('\n');
}

export interface CostGuardHit {
  /** 要推给青的文本 */
  text: string;
  /** 现在花了多少（元） */
  cny: number;
  /** 第几档 */
  level: number;
  /** 是否「额度用完」那条 */
  over: boolean;
}

/**
 * 花费守门。`check()` 每 60s 调一次：没跨档返回 null，跨了就返回一条要推的文本。
 * 同一天同一档只报一次（状态文件记住）；跨到 0 点时自动重来。
 */
export class CostGuard {
  private readonly tail: UsageTail;
  private readonly opts: CostGuardOptions;
  /** 设置文件的缓存（按 mtime 失效）：改 `*.settings.json` 不用重启应用。 */
  private tuningCache: { at: number; budget: number; step: number } | null = null;
  private state: CostGuardState | null;

  constructor(opts: CostGuardOptions) {
    this.opts = opts;
    this.tail = new UsageTail(opts.usageFile);
    this.state = readState(opts.stateFile);
    // 第一次跑就把默认值写成文件，以后调阈值只改这个文件（不用动代码、不用重启）。
    try {
      if (opts.settingsFile && !existsSync(opts.settingsFile)) {
        writeFileSync(opts.settingsFile, `${JSON.stringify({ budgetCny: this.opts.budgetCny ?? COST_GUARD_DEFAULTS.budgetCny, stepCny: this.opts.stepCny ?? COST_GUARD_DEFAULTS.stepCny }, null, 2)}\n`, 'utf8');
      }
    } catch { /* 写不进就用传入的默认值 */ }
  }

  /** 每天上限与提醒步长；以设置文件为准，缺项/坏文件回退到构造参数。 */
  private tuning(): { budget: number; step: number } {
    const fallback = {
      budget: Math.max(0.01, Number(this.opts.budgetCny ?? COST_GUARD_DEFAULTS.budgetCny)),
      step: Math.max(0.01, Number(this.opts.stepCny ?? COST_GUARD_DEFAULTS.stepCny)),
    };
    const file = this.opts.settingsFile;
    if (!file) return fallback;
    try {
      const st = statSync(file);
      if (this.tuningCache && this.tuningCache.at === st.mtimeMs) return this.tuningCache;
      const s = JSON.parse(readFileSync(file, 'utf8')) as { budgetCny?: unknown; stepCny?: unknown };
      const budget = Number(s?.budgetCny);
      const step = Number(s?.stepCny);
      const out = {
        budget: Number.isFinite(budget) && budget > 0 ? budget : fallback.budget,
        step: Number.isFinite(step) && step > 0 ? step : fallback.step,
      };
      this.tuningCache = { at: st.mtimeMs, ...out };
      return out;
    } catch {
      return fallback;
    }
  }

  /** 今天花了多少元（只读账本，不改状态）。 */
  todayCny(now = this.now()): number {
    return this.tail.bucketOn(localDay(now)).usd * this.rate();
  }

  /**
   * 最近 n 天（含今天）的日账，按日期升序。
   * 用来回答「这几天每天各花了多少」；没有记录的那天也在列表里（calls=0）。
   */
  recentDays(n: number, now = this.now()): CostDay[] {
    const count = Math.max(1, Math.min(31, Math.floor(n) || 1));
    const rate = this.rate();
    const out: CostDay[] = [];
    for (let i = count - 1; i >= 0; i -= 1) {
      const day = localDay(now - i * 86400000);
      const b = this.tail.bucketOn(day);
      out.push({ day, cny: b.usd * rate, estimatedCny: b.est * rate, calls: b.calls });
    }
    return out;
  }

  /** 只看不动：给面板/日志/工具用。 */
  peek(now = this.now()): {
    cny: number; estimatedCny: number; calls: number; level: number; budget: number; step: number; over: boolean;
  } {
    const t = this.tuning();
    const b = this.tail.bucketOn(localDay(now));
    const cny = b.usd * this.rate();
    return {
      cny,
      estimatedCny: b.est * this.rate(),
      calls: b.calls,
      level: this.levelOf(cny, t),
      budget: t.budget,
      step: t.step,
      over: cny >= t.budget - 1e-9,
    };
  }

  check(now = this.now()): CostGuardHit | null {
    const t = this.tuning();
    const cny = this.todayCny(now);
    const day = localDay(now);
    const level = this.levelOf(cny, t);
    const over = cny >= t.budget - 1e-9;

    // 跨天：档位归零，但「今天已经花了多少」不补报历史档 —— 只按现在的档位报一次。
    if (!this.state || this.state.date !== day) {
      this.state = { date: day, level, over };
      writeState(this.opts.stateFile, this.state);
      if (level <= 0 && !over) return null;
      return this.hit(cny, level, over, true, t);
    }

    if (over && !this.state.over) {
      this.state.over = true;
      this.state.level = Math.max(this.state.level, level);
      writeState(this.opts.stateFile, this.state);
      return this.hit(cny, level, true, false, t);
    }
    if (level > this.state.level) {
      this.state.level = level;
      writeState(this.opts.stateFile, this.state);
      return this.hit(cny, level, false, false, t);
    }
    return null;
  }

  private rate(): number {
    const r = Number(this.opts.rateCny);
    return Number.isFinite(r) && r > 0 ? r : 7.69;
  }

  private levelOf(cny: number, t: { budget: number; step: number }): number {
    const cap = Math.max(1, Math.ceil(t.budget / t.step));
    return Math.max(0, Math.min(cap, Math.floor((cny + 1e-9) / t.step)));
  }

  private now(): number {
    return this.opts.now ? this.opts.now() : Date.now();
  }

  private hit(cny: number, level: number, over: boolean, catchingUp: boolean, t: { budget: number; step: number }): CostGuardHit {
    const left = Math.max(0, t.budget - cny);
    const head = catchingUp ? '（补一次：应用刚起来，先把现在的额度报给你）\n' : '';
    const text = over
      ? `${head}【花费提醒 · 额度用完】今天已经花了 ¥${yuan(cny)}，每天上限是 ¥${yuan(t.budget)}。`
        + '接下来不是主人直接找你、不是非回不可的，都先停一停：别主动翻记忆、别点歌、别在星邮刷屏，'
        + '能一句说完就别展开。明天 0 点重新算。'
      : `${head}【花费提醒】今天已经花了 ¥${yuan(cny)}（每天上限 ¥${yuan(t.budget)}，还剩 ¥${yuan(left)}）。`
        + `每涨 ¥${yuan(t.step)} 会再提醒你一次。现在开始能省就省：少开新话题、少调工具、话短一点。`;
    return { text, cny, level, over };
  }
}
