/**
 * capacity.ts —— 容量闸（2026-10-30，从 1.0 的 maintain.ts 里摘出来的那一段）
 *
 * 为什么单独一个文件：1.0 把「夜巩固 + 容量 + 边表」都塞在 maintain.ts（327 行）里，
 * 我们只要容量这一块 —— 巩固已经有 consolidate.ts 在跑，不该为了容量再引一整套调度。
 *
 * 口径：
 *   · 有效条数 ≥ softLimit（默认 8000）→ `soft`：告警 + 允许下沉（consolidate 的容量下沉本来就在跑）
 *   · 有效条数 ≥ hardLimit（默认 12000）→ `hard`：**停止摄入**，只留合并/字段更新
 *   · 同一档位只喊一次，降回 ok 后再越线才会重新喊（否则每 2 分钟刷一行日志）
 *
 * 纯 ESM TypeScript，只依赖 node:fs 和 store 的原子写。
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { writeTextAtomic } from './store.ts';
import type { Entry } from './store.ts';

export type CapacityConfig = {
  enabled?: boolean;
  softLimit?: number;
  hardLimit?: number;
};

export const CAPACITY_DEFAULTS: Required<CapacityConfig> = {
  enabled: true,
  softLimit: 8000,
  hardLimit: 12000,
};

export type CapacityLevel = 'ok' | 'soft' | 'hard';

export type CapacityCheck = {
  level: CapacityLevel;
  valid: number;
  total: number;
  softLimit: number;
  hardLimit: number;
};

export type CapacityState = CapacityCheck & {
  at: string;
  /** 当前档位已经喊过了 */
  warned?: boolean;
};

export function capacityCfg(c?: CapacityConfig): Required<CapacityConfig> {
  const out = { ...CAPACITY_DEFAULTS };
  if (c) {
    for (const k of ['enabled', 'softLimit', 'hardLimit'] as const) {
      const v = c[k];
      if (v !== undefined && v !== null) (out as Record<string, unknown>)[k] = v;
    }
  }
  // 顺序保护：硬上限不许低于软上限（配反了会让软闸永远不触发）
  if (Number(out.hardLimit) < Number(out.softLimit)) out.hardLimit = out.softLimit;
  return out;
}

/** 纯函数：只数数，不改任何东西。world.ts 在写入前调它。 */
export function checkCapacity(entries: Entry[], c?: CapacityConfig): CapacityCheck {
  const cfg = capacityCfg(c);
  let valid = 0;
  for (const e of entries) if (!e.invalid) valid++;
  const total = entries.length;
  let level: CapacityLevel = 'ok';
  if (cfg.enabled) {
    if (valid >= cfg.hardLimit) level = 'hard';
    else if (valid >= cfg.softLimit) level = 'soft';
  }
  return { level, valid, total, softLimit: cfg.softLimit, hardLimit: cfg.hardLimit };
}

/** 硬上限还收不收新命题。 */
export function shouldIngest(chk: CapacityCheck): boolean {
  return chk.level !== 'hard';
}

/** 状态文件：放记忆目录里，跟 .hits.json / .ingest-state.json 同一层。 */
export function capacityStateFile(dir: string): string {
  return join(String(dir || ''), '.capacity.json');
}

export function loadCapacityState(dir: string): CapacityState | null {
  const file = capacityStateFile(dir);
  if (!dir || !existsSync(file)) return null;
  try {
    const st = JSON.parse(readFileSync(file, 'utf8')) as CapacityState;
    return st && typeof st === 'object' ? st : null;
  } catch {
    return null;
  }
}

/** 把一次判定写进状态文件，并回答「要不要喊一嗓子」。 */
export function recordCapacity(dir: string, chk: CapacityCheck): { state: CapacityState; shout: boolean } {
  const prev = loadCapacityState(dir);
  const state: CapacityState = {
    ...chk,
    at: new Date().toISOString(),
    // 同一档位只喊一次；降回 ok 之后再次越线会重新喊
    warned: prev && prev.level === chk.level ? prev.warned === true : false,
  };
  const shout = chk.level !== 'ok' && state.warned !== true;
  if (shout) state.warned = true;
  try {
    if (dir) writeTextAtomic(capacityStateFile(dir), JSON.stringify(state) + '\n');
  } catch {
    /* 状态写不下不影响主流程：最坏情况是多喊一次 */
  }
  return { state, shout };
}

/** 给面板 / 日志的一句人话。 */
export function formatCapacityHint(chk: CapacityCheck): string {
  if (chk.level === 'ok') return `${chk.valid} 条（软 ${chk.softLimit} / 硬 ${chk.hardLimit}）`;
  if (chk.level === 'soft') return `${chk.valid} 条，已过软上限 ${chk.softLimit}（开始下沉）`;
  return `${chk.valid} 条，已到硬上限 ${chk.hardLimit}（**停止摄入**，只合并/改字段）`;
}
