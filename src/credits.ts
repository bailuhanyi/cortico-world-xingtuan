/**
 * credits.ts —— 积分守门（xingtuan 的第二只小时钟，2026-10-29）
 *
 * 主人定的硬预算：WorkBuddy 桥（127.0.0.1:8790）每天最多 200 积分。
 * 与 cost.ts 的分工：cost.ts 读 usage.jsonl 报「花了多少钱」，管官方 API 那条路；
 * 这里读桥的 /v1/usage 报「烧了多少积分」，管桥那条路。换桥后 cost.ts 会静默失效，
 * 所以两只钟并存，各报各的。
 *
 * 只做三件事：读接口、写一个很小的状态文件、返回要推的文本。
 * 不碰配置、不发 QQ、不重启任何东西 —— 桥没起/读不到就静默跳过，
 * 绝不把「没数据」报成「花了 0」。
 */
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { localDay } from './cost.ts';

export interface CreditGuardState {
  /** 本地日期 YYYY-MM-DD */
  date: string;
  /** 已经提醒到第几档（step 一档，上限档 = budget） */
  level: number;
  /** 当天是否已经报过「到上限」 */
  over: boolean;
}

export interface CreditGuardOptions {
  /** 桥的地址，默认 http://127.0.0.1:8790 */
  bridgeUrl?: string;
  /** 本地令牌文件，默认 <home>/.workbuddy-bridge/bridge-token */
  tokenFile?: string;
  /** 状态文件（很小的 JSON） */
  stateFile: string;
  /** 阈值设置文件（{budgetCredits, stepCredits}，可缺省；改它不用重启应用） */
  settingsFile?: string;
  /** 每天上限（积分） */
  budgetCredits?: number;
  /** 每涨多少积分提醒一次 */
  stepCredits?: number;
  /** 取「现在」用的时钟，测试可注入 */
  now?: () => number;
}

export const CREDIT_GUARD_DEFAULTS = { budgetCredits: 200, stepCredits: 100 };

export interface CreditGuardHit {
  /** 要推给青的文本 */
  text: string;
  /** 现在烧了多少积分 */
  credit: number;
  /** 今天的调用次数（只用来写日志） */
  calls: number;
  /** 第几档 */
  level: number;
  /** 是否「到上限」那条 */
  over: boolean;
}

function readState(file: string): CreditGuardState | null {
  try {
    const s = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, '')) as CreditGuardState;
    if (typeof s?.date === 'string' && typeof s?.level === 'number' && typeof s?.over === 'boolean') return s;
  } catch { /* 没状态文件 = 第一次 */ }
  return null;
}

function writeState(file: string, state: CreditGuardState): void {
  try { writeFileSync(file, `${JSON.stringify(state, null, 2)}\n`, 'utf8'); } catch { /* 写不进就下次再试 */ }
}

const credits = (n: number): string => (Number.isFinite(n) ? n.toFixed(1) : '0.0');

/**
 * 积分守门。`check()` 每 60s 调一次：没跨档返回 null，跨了就返回一条要推的文本。
 * 同一天同一档只报一次（状态文件记住）；跨到 0 点时自动重来。
 * 桥没起 / 令牌读不到 / 接口报错 → 返回 null（静默），不要把失败当成 0 积分。
 */
export class CreditGuard {
  private readonly opts: CreditGuardOptions;
  private readonly base: string;
  private readonly tokenPath: string;
  private tokenCache: { at: number; value: string } | null = null;
  private tuningCache: { at: number; budget: number; step: number } | null = null;
  private state: CreditGuardState | null;

  constructor(opts: CreditGuardOptions) {
    this.opts = opts;
    this.base = (opts.bridgeUrl ?? 'http://127.0.0.1:8790').replace(/\/+$/, '');
    this.tokenPath = opts.tokenFile ?? join(homedir(), '.workbuddy-bridge', 'bridge-token');
    this.state = readState(opts.stateFile);
    // 只有第一次才把默认值写成文件；之后调阈值只改这个文件（不动代码、不重启）。
    try {
      if (opts.settingsFile && !existsSync(opts.settingsFile)) {
        writeFileSync(opts.settingsFile, `${JSON.stringify({
          budgetCredits: Number(opts.budgetCredits ?? CREDIT_GUARD_DEFAULTS.budgetCredits),
          stepCredits: Number(opts.stepCredits ?? CREDIT_GUARD_DEFAULTS.stepCredits),
        }, null, 2)}\n`, 'utf8');
      }
    } catch { /* 写不进就用传入的默认值 */ }
  }

  /** 本地令牌（按 mtime 缓存；读不到返回空串）。 */
  private token(): string {
    try {
      const st = statSync(this.tokenPath);
      if (this.tokenCache && this.tokenCache.at === st.mtimeMs) return this.tokenCache.value;
      const value = readFileSync(this.tokenPath, 'utf8').trim();
      this.tokenCache = { at: st.mtimeMs, value };
      return value;
    } catch {
      return '';
    }
  }

  /** 每天上限与提醒步长；以设置文件为准，缺项/坏文件回退到构造参数。 */
  private tuning(): { budget: number; step: number } {
    const fallback = {
      budget: Math.max(1, Number(this.opts.budgetCredits ?? CREDIT_GUARD_DEFAULTS.budgetCredits)),
      step: Math.max(1, Number(this.opts.stepCredits ?? CREDIT_GUARD_DEFAULTS.stepCredits)),
    };
    const file = this.opts.settingsFile;
    if (!file) return fallback;
    try {
      const st = statSync(file);
      if (this.tuningCache && this.tuningCache.at === st.mtimeMs) return this.tuningCache;
      const s = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, '')) as { budgetCredits?: unknown; stepCredits?: unknown };
      const budget = Number(s?.budgetCredits);
      const step = Number(s?.stepCredits);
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

  /** 今天烧了多少积分；读不到返回 null（不是 0）。 */
  async todayCredit(now = this.now()): Promise<{ credit: number; calls: number } | null> {
    const token = this.token();
    if (!token) return null;
    try {
      const res = await fetch(`${this.base}/v1/usage?days=1`, {
        headers: { authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(8000),
      });
      if (!res.ok) return null;
      const json = await res.json() as { days?: Array<{ day?: unknown; credit?: unknown; calls?: unknown }> };
      const days = Array.isArray(json?.days) ? json.days : [];
      const day = localDay(now);
      const row = days.find((d) => String(d?.day ?? '') === day);
      if (!row) return null;
      return { credit: Number(row.credit) || 0, calls: Number(row.calls) || 0 };
    } catch {
      return null;
    }
  }

  /** 只看不动：给日志用。 */
  async peek(now = this.now()): Promise<{ credit: number; calls: number; level: number; budget: number; step: number } | null> {
    const t = this.tuning();
    const today = await this.todayCredit(now);
    if (!today) return null;
    return { ...today, level: this.levelOf(today.credit, t), budget: t.budget, step: t.step };
  }

  async check(now = this.now()): Promise<CreditGuardHit | null> {
    const t = this.tuning();
    const today = await this.todayCredit(now);
    if (!today) return null;
    const day = localDay(now);
    const credit = today.credit;
    const level = this.levelOf(credit, t);
    const over = credit >= t.budget - 1e-9;

    // 跨天：档位归零，只按现在的档位报一次。
    if (!this.state || this.state.date !== day) {
      this.state = { date: day, level, over };
      writeState(this.opts.stateFile, this.state);
      if (level <= 0 && !over) return null;
      return this.hit(credit, today.calls, level, over, true, t);
    }

    if (over && !this.state.over) {
      this.state.over = true;
      this.state.level = Math.max(this.state.level, level);
      writeState(this.opts.stateFile, this.state);
      return this.hit(credit, today.calls, level, true, false, t);
    }
    if (level > this.state.level) {
      this.state.level = level;
      writeState(this.opts.stateFile, this.state);
      return this.hit(credit, today.calls, level, false, false, t);
    }
    return null;
  }

  private now(): number {
    return this.opts.now ? this.opts.now() : Date.now();
  }

  private levelOf(credit: number, t: { budget: number; step: number }): number {
    const cap = Math.max(1, Math.ceil(t.budget / t.step));
    return Math.max(0, Math.min(cap, Math.floor((credit + 1e-9) / t.step)));
  }

  private hit(credit: number, calls: number, level: number, over: boolean, catchingUp: boolean, t: { budget: number; step: number }): CreditGuardHit {
    const left = Math.max(0, t.budget - credit);
    const head = catchingUp ? '（补一次：应用刚起来，先把现在的积分报给你）\n' : '';
    const text = over
      ? `${head}【积分提醒 · 到上限】今天已经烧了 ${credits(credit)} 积分，每天上限是 ${credits(t.budget)}。`
        + '接下来别再主动冒泡、别翻记忆、别点歌、别在星邮刷屏，能一句说完就别展开；主人直接找你，照常回。明天 0 点重新算。'
      : `${head}【积分提醒】今天已经烧了 ${credits(credit)} 积分（每天上限 ${credits(t.budget)}，还剩 ${credits(left)}）。`
        + `每涨 ${credits(t.step)} 会再提醒你一次。接下来把工具调用收一收：少翻长列表、少重复查询；有人搭话、该回的话照常回，一两句就够。`;
    return { text, credit, calls, level, over };
  }
}
