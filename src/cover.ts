/**
 * cover.ts —— 翻唱点歌（对接本机既有的 cover-queue runner，2026-10-30）
 *
 * 为什么换掉原来的 song.ts：
 *   原来那套是「B 站搜歌 → ffmpeg 抽音频 → 自己用 OneBot 发语音条」，发的是**原曲**，
 *   她并不会唱。本机已经有一台更合适的机器：`cover-queue` 的 runner
 *   （下载原曲 → UVR 分离人声 → SVC 推理成她的音色 → 自己发语音条），
 *   成品还会登记进 `workspace\songbook`，面板「歌曲库」能直接试听。
 *   所以这里**只负责下单**，不下载、不推理、不自己发。
 *
 * 协议（从 `cover-queue\ticket.mjs` 和 `runner.mjs` 里核对出来的，不是猜的）：
 *   往队列目录写 `ticket-<毫秒>[-唯一后缀].json`，字段：
 *     sing        歌名 —— runner 自己去搜原曲、按重复度挑副歌（最常用）
 *     dur         片段秒数；`0` 或 `full:true` = 整首
 *     full        true = 整首，不切副歌
 *     acapella    true = 只要干声（纯人声）
 *     force       true = 不认歌单命中，强制重做
 *     qq          主 QQ（成品发给谁；失败也提示给谁）
 *     group       群号（给了就发群里，否则按 qq 私聊）
 *     title       覆盖显示名
 *     send_only + file  不翻唱，直接把现成音频当语音条发出去
 *     url / reuseUrl + start  指定 B 站视频与起点（一般不用，让 runner 自己搜）
 *     sig         队列密钥 = `<队列目录>\.queue.key` 的内容；**没有它 runner 直接拒单**
 *
 * 三个必须知道的现实：
 *   ① 出成品要 **2–3 分钟**（下载 + UVR 分离 + SVC 推理），不是坏了；
 *   ② runner 是**独立进程**（`runner.lock` 里记着 pid），它挂了我们下单也没人捡；
 *   ③ 同一首歌重复点会命中歌单直接发（除非 `force`）。
 *
 * 纯 ESM TypeScript、只依赖 Node 内置模块。
 */
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';

/** 显式配置的备选队列目录（默认空；不硬编码本机外部路径）。 */
export const FALLBACK_QUEUE_DIRS: string[] = [];

export type CoverTicket = {
  sing?: string;
  dur?: number;
  full?: boolean;
  acapella?: boolean;
  force?: boolean;
  qq?: string | number;
  group?: string | number;
  title?: string;
  send_only?: boolean;
  file?: string;
  url?: string;
  reuseUrl?: string;
  start?: number;
};

export type CoverStatus = {
  enabled: boolean;
  queueDir: string;
  /** 队列密钥读到了没有（读不到 = 下单必被拒） */
  keyOk: boolean;
  runnerAlive: boolean;
  runnerPid?: number;
  /** runner 启动到现在的分钟数（太大说明可能是挂住的僵尸进程） */
  runnerAgeMin?: number;
  /** 队列里还没被捡走的票数 */
  pending: number;
  /** 歌单里有多少首成品 */
  songbook: number;
  error?: string;
};

/** 候选队列目录：配置的优先，其次 runner 也盯的开发副本。 */
export function queueDirs(configured?: string): string[] {
  const out: string[] = [];
  const c = String(configured ?? '').trim();
  if (c) out.push(c);
  for (const d of FALLBACK_QUEUE_DIRS) if (!out.includes(d)) out.push(d);
  return out;
}

/** 读队列密钥（.queue.key）。返回第一个读到的。 */
export function readQueueKey(dirs: string[]): { key: string; dir: string } | null {
  for (const d of dirs) {
    try {
      const k = readFileSync(join(d, '.queue.key'), 'utf8').trim();
      if (k) return { key: k, dir: d };
    } catch {
      /* 没有就试下一个 */
    }
  }
  return null;
}

/** runner 活着没：runner.lock 里有 pid，用 signal 0 探活。 */
export function runnerInfo(dir: string): { alive: boolean; pid?: number; ageMin?: number } {
  const file = join(dir, 'runner.lock');
  if (!existsSync(file)) return { alive: false };
  let pid = 0;
  let started = '';
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8')) as { pid?: number; started?: string };
    pid = Number(raw?.pid) || 0;
    started = String(raw?.started ?? '');
  } catch {
    return { alive: false };
  }
  if (!pid) return { alive: false };
  let alive = false;
  try {
    process.kill(pid, 0);
    alive = true;
  } catch (err) {
    // EPERM = 进程在，但没权限发信号（Windows 上少见）；ESRCH = 确实没了
    alive = (err as NodeJS.ErrnoException).code === 'EPERM';
  }
  const ageMin = started ? Math.round((Date.now() - (Date.parse(started) || Date.now())) / 60000) : undefined;
  return { alive, pid, ageMin };
}

/** 队列里还没处理的票数（按文件名数，不读内容）。 */
export function pendingCount(dir: string): number {
  try {
    return readdirSync(dir).filter((f) => f.endsWith('.json') && !f.startsWith('.')).length;
  } catch {
    return 0;
  }
}

/** 歌单成品数（读 songbook/index.json；结构不认识就返回 0，不编数）。 */
export function songbookCount(dir: string): number {
  const file = join(dir, 'index.json');
  if (!existsSync(file)) return 0;
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8')) as unknown;
    const arr = Array.isArray(raw)
      ? raw
      : raw && typeof raw === 'object'
        ? ((raw as { songs?: unknown[]; items?: unknown[] }).songs ?? (raw as { items?: unknown[] }).items ?? [])
        : [];
    return Array.isArray(arr) ? arr.length : 0;
  } catch {
    return 0;
  }
}

/** 取一次完整状态（灯和提示词都用它，保证两边说的是同一件事）。 */
export function coverStatus(input: {
  enabled: boolean;
  queueDir?: string;
  songbookDir?: string;
}): CoverStatus {
  const dirs = queueDirs(input.queueDir);
  const key = readQueueKey(dirs);
  // 优先用「读到密钥的那个目录」：那才是 runner 真正在收的地方
  const queueDir = key?.dir ?? dirs[0] ?? '';
  const runner = queueDir ? runnerInfo(queueDir) : { alive: false };
  return {
    enabled: input.enabled,
    queueDir,
    keyOk: Boolean(key),
    runnerAlive: runner.alive,
    runnerPid: runner.pid,
    runnerAgeMin: runner.ageMin,
    pending: queueDir ? pendingCount(queueDir) : 0,
    songbook: input.songbookDir ? songbookCount(input.songbookDir) : 0,
  };
}

/** 灯：缺什么就说什么，绝不假装绿。 */
export function coverLamp(s: CoverStatus): { state: 'online' | 'offline' | 'error'; hint: string } {
  if (!s.enabled) return { state: 'offline', hint: '翻唱点歌关着' };
  if (!s.queueDir) return { state: 'error', hint: '找不到翻唱队列目录（cover-queue）' };
  if (!s.keyOk) return { state: 'error', hint: `队列里没有 .queue.key，下单会被拒（${s.queueDir}）` };
  if (!s.runnerAlive) {
    return { state: 'error', hint: `runner 没在跑（${s.queueDir}\\runner.lock）→ 下单没人捡，先启动 cover-queue` };
  }
  const age = typeof s.runnerAgeMin === 'number' && s.runnerAgeMin > 0 ? ` · 已跑 ${s.runnerAgeMin} 分钟` : '';
  const pend = s.pending > 0 ? ` · 排队 ${s.pending}` : '';
  return {
    state: 'online',
    hint: `runner 在跑（pid ${s.runnerPid}）${age}${pend} · 歌单 ${s.songbook} 首 · 出成品约 2–3 分钟`,
  };
}

export type EnqueueResult = { ok: true; file: string; ahead: number; duplicate?: boolean } | { ok: false; error: string };

/** 歌名归一：去标点/空白、转小写，只用于判重。 */
function normName(s?: string): string {
  return String(s ?? '')
    .replace(/[《》「」『』【】\[\]()（）"'“”‘’·•\-—_~～!！?？,，.。:：;；/\\|]/g, '')
    .replace(/\s+/g, '')
    .toLowerCase();
}

function requestKey(ticket: CoverTicket): string | null {
  const name = normName(ticket.sing);
  const file = String(ticket.file ?? '').trim();
  if (!name && !(ticket.send_only && file)) return null;
  const group = String(ticket.group ?? '').trim();
  const full = ticket.full === true || (ticket.dur !== undefined && Number(ticket.dur) === 0);
  return JSON.stringify([
    name,
    group ? ['group', group] : ['private', String(ticket.qq ?? '').trim()],
    full ? 0 : Math.min(300, Math.max(5, Number(ticket.dur) || 45)),
    ticket.acapella === true,
    ticket.send_only === true,
    file,
    String(ticket.url ?? '').trim(),
    String(ticket.reuseUrl ?? '').trim(),
    ticket.start ?? null,
    String(ticket.title ?? '').trim(),
  ]);
}

function findPendingSame(dir: string, ticket: CoverTicket): string | null {
  const request = requestKey(ticket);
  if (!request) return null;
  let files: string[] = [];
  try {
    files = readdirSync(dir).filter((f) => f.endsWith('.json'));
  } catch {
    return null;
  }
  for (const f of files) {
    try {
      const pending = JSON.parse(readFileSync(join(dir, f), 'utf8')) as CoverTicket;
      if (pending && typeof pending === 'object' && requestKey(pending) === request) return join(dir, f);
    } catch {
      /* 写了一半的票读不出来就跳过 */
    }
  }
  return null;
}

function writeTicket(dir: string, stamp: number, job: CoverTicket & { sig: string }): string {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const suffix = attempt === 0 ? '' : `-${randomUUID()}`;
    const file = join(dir, `ticket-${stamp}${suffix}.json`);
    try {
      writeFileSync(file, JSON.stringify(job, null, 2), { encoding: 'utf8', flag: 'wx' });
      return file;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
  }
  throw new Error('无法创建唯一的翻唱票据');
}

/**
 * 下单。只写票，不做别的。
 * @returns ahead = 我们这张票前面还排着几单（给提示词用，如实报）
 */
export function enqueueCover(ticket: CoverTicket, opts: { queueDir?: string; now?: number } = {}): EnqueueResult {
  const dirs = queueDirs(opts.queueDir);
  const key = readQueueKey(dirs);
  if (!key) {
    return { ok: false, error: `队列里没有 .queue.key（找过：${dirs.join('、')}）—— 没有它 runner 会拒单` };
  }
  const job: CoverTicket & { sig: string } = { ...ticket, sig: key.key };
  // 字段擦干净：空串 / undefined / NaN 一律不写，免得 runner 那边判断成「给了个空值」
  for (const k of Object.keys(job) as (keyof typeof job)[]) {
    const v = job[k];
    if (v === undefined || v === '' || (typeof v === 'number' && !Number.isFinite(v))) delete job[k];
  }
  const ahead = pendingCount(key.dir);
  // 去重：队列里已经有同一请求的票（还没被 runner 捡走）就不再写第二张。
  // 2026-11-01：同一句「唱…」被桥接层和这个工具各下一单，结果发出两条一模一样的语音条。
  const dup = job.force === true ? null : findPendingSame(key.dir, job);
  if (dup) return { ok: true, file: dup, ahead, duplicate: true };
  const stamp = opts.now ?? Date.now();
  try {
    const file = writeTicket(key.dir, stamp, job);
    return { ok: true, file, ahead };
  } catch (err) {
    // 写不进去再试下一个候选目录（runner 两个都盯）
    for (const d of dirs) {
      if (d === key.dir) continue;
      try {
        if (!existsSync(d)) continue;
        const alt = writeTicket(d, stamp, job);
        return { ok: true, file: alt, ahead };
      } catch {
        /* 继续试 */
      }
    }
    return { ok: false, error: `写不进队列：${(err as Error).message}` };
  }
}

/** 给日志/工具返回的一句人话。 */
export function describeTicket(t: CoverTicket): string {
  const name = String(t.title || t.sing || '').trim();
  if (t.send_only) return `直接发成品《${name || '未知'}》`;
  const when = t.full || Number(t.dur) === 0 ? '整首' : `${Number(t.dur) || 45} 秒`;
  const extra = [t.acapella ? '干声' : '', t.force ? '强制重做' : ''].filter(Boolean).join('/');
  return `《${name || '点唱'}》${when}${extra ? ` · ${extra}` : ''}`;
}
