/**
 * filter.ts —— 记忆星团的过滤层：**入库准入** + **自动注入质量**（2026-11-01）
 *
 * 为什么要有这一层（实测依据，不是拍脑袋）：
 *   · 435 条记忆里 224 条（53.6%）来自群聊；12% 正文不到 8 字；14.5% 是纯疑问句；
 *     10 条是「[图片内容…]」这种视觉转述，3 条是裸链接，还有 1 条十六进制乱码。
 *   · 现有过滤只在两处：extract.ts 的 isFactSentence（**句法**启发式）、gate.ts 的四道闸
 *     （**检索之后**）。中间这一段——「这句话值不值得进长期库」——是空的。
 *   · retrieve.jsonl 最新 208 次回想里 180 次都注入了（87.8%），平均 1.55 条：
 *     她不是想不起来，是**太容易想起来**，而且想起来的多半是群友闲聊。
 *
 * 所以分两种用法，共用一套打分（同一个判断口径，避免两边打架）：
 *   1) applyAdmission()  —— 入库前打分，写 Entry.state：archived / pending / active。
 *      **不删行、不改历史**：entries.jsonl 只追加，state 不对就不参与检索（store.isActiveEntry）。
 *   2) admitHits()       —— 自动回想拿到 gateHits 的结果后，再按同一套分数卡一道质量门槛。
 *      工具 xingtuan_memory（她自己主动查）不卡：她问了就给她。
 *
 * shadow 模式：只打分、只写 filter.jsonl 台账，不改任何 state。先跑几天看台账再开闸。
 *
 * 纯本地规则、零模型调用、零依赖（只复用 gua.ts 的 jaccard），整个函数可在 selftest 里单测。
 */
import { appendFileSync, mkdirSync, readFileSync, renameSync, statSync } from 'node:fs';
import { join } from 'node:path';

export type FilterConfig = {
  enabled: boolean;
  /** 只打分不改 state，台账写 filter.jsonl */
  shadow: boolean;
  /** 分数低于它 → archived（不进检索，可留档） */
  archiveBelow: number;
  /** 分数低于它、又没到 archived → pending（进待审队列，人工过了才生效）。0 = 不用 pending */
  pendingBelow: number;
  /** 自动注入的质量门槛：一条都不够就这一次不注入。0 = 不卡 */
  injectMin: number;
  /** 形态级开关（默认只砍最没信息量的两类） */
  dropImageDesc: boolean;
  dropLinks: boolean;
  dropBareQuestion: boolean;
  /** 群策略：`群号或群名:skip` 整个群不进库；`fade` 只降权。逗号/空格分隔 */
  groupPolicy: string;
};

export const FILTER_DEFAULTS: FilterConfig = {
  enabled: true,
  // 2026-11-05 开闸：shadow 从 true 改成 false —— 从此它是真闸，不只是台账。
  // 开闸前拿 512 条 + 最近 200 次真实注入回放过：低于 28 的 39 条（7.6%）、
  // 注入会被 injectMin 丢掉 15.6%、整次注入跳过 6.5%（丢的都是「今天有点烦」「你现在在干嘛」这种）。
  // 想回到只看不动：面板里把 memory.filter.shadow 打开即可（旧行为一键回滚）。
  shadow: false,
  archiveBelow: 28,
  pendingBelow: 0,
  // 45 是拿 181 次真实回想回放出来的：注入量 100% → 79%，被跳过的全是
  // 图片转述、裸链接、群里别人的一句闲话。留着的都 ≥45（私聊里的约定/规矩/偏好）。
  injectMin: 45,
  dropImageDesc: true,
  dropLinks: true,
  dropBareQuestion: false,
  groupPolicy: '',
};

export type Verdict = 'active' | 'pending' | 'archived';

export type JudgeResult = { score: number; verdict: Verdict; why: string[] };

/** 打分只需要 Entry 的这几个字段（不 import 类型，避免循环依赖；结构兼容 store.Entry） */
export type JudgeEntry = {
  id?: string;
  text?: string;
  t?: string;
  region?: string;
  valence?: number;
  weight?: number;
  recallCount?: number;
  hits?: number;
  state?: string;
  src?: { file?: string; line?: number; speaker?: string; chat?: string; speakerId?: string };
};

export type JudgeCtx = {
  cfg?: FilterConfig;
  ownerId?: string;
  selfId?: string;
  /** 覆盖条目自己的 src.chat（入库时按文件推） */
  chat?: string;
  /** 最近若干条正文，用来算「是不是又在说同一句」 */
  recent?: string[];
  /** 铁律层原文（rules.md 的行），命中就加分 */
  rules?: string[];
  /** 现在（测试可注入） */
  now?: number;
};

const IMG_RE = /\[(?:图片|图片内容|动画表情|表情包)[^\]]{0,40}\]|\[blob log:[^\]]{0,80}\]/i;
/** 视觉模型把图「转述」成的一句话（「图片是一个蓝发女仆装…」），没有方括号前缀也要认出来 */
const VISION_RE = /^(?:这张|这幅|这个|那张)?图片\s*(?:是|里|中|上|显示|内容)/;
const LINK_RE = /https?:\/\/\S+/i;
const HEX_RE = /^[0-9A-F]{2}(?:\s[0-9A-F]{2}){4,}$/i;
const QUESTION_TAIL = /(吗|呢|嘛|吧|么|？|\?)\s*$/;
const RULE_RE = /(不许|不准|禁止|必须|一律|以后|记住|别忘|提醒|规矩|每天|每次|只能|不要|别再)/;
const PREF_RE = /(喜欢|讨厌|不喜欢|爱|怕|希望|愿意)/;
const HABIT_RE = /(每次|总是|经常|平时|一直|习惯|从来|如果|一.{0,3}就)/;
const FACT_RE = /(是|有|在|叫|开|换|加|删|给|带|做|买|卖|去|来|能|会|要|已经|正在|昨天|明天|今天|\d)/;
const GREET_RE = /^(在吗|在不在|你好|您好|早安|晚安|早|晚上好|哈哈+|嗯+|哦+|好的|好|行|可以|谢谢|收到)[。！!~～\s]*$/;

/** 剥掉 [图片]/[表情]/[blob log] 这类占位块（含嵌套），拿到「真正的内容」 */
export function coreText(text: string): string {
  let prev = '';
  let cur = String(text ?? '');
  while (cur !== prev) {
    prev = cur;
    cur = cur.replace(/\[[^[\]\n]*\]/g, '');
  }
  return cur.replace(/\s+/g, ' ').trim();
}

/** 会话归一：群名/群号/private:123 统一成 group:123 / private:123，群策略和统计都按这个比 */
export function chatKeyOf(chat: string): string {
  const s = String(chat ?? '');
  const m = /[（(](\d{5,})[）)]\s*$/.exec(s) || /^(?:private|group):(\d{5,})$/.exec(s);
  const digits = m ? m[1] : '';
  if (!digits) return s;
  if (/^私聊/.test(s) || /^private:/i.test(s)) return `private:${digits}`;
  return `group:${digits}`;
}

function isGroupChat(chat: string): boolean {
  const s = String(chat ?? '');
  if (/^私聊/.test(s) || /^private:/i.test(s)) return false;
  if (/^(?:群|group)/i.test(s)) return true;
  return /[（(]\d{5,}[）)]\s*$/.test(s); // 群名（123456）这种归档文件名默认当群
}

/** 群策略解析：`200000001:skip, 示例群:skip` → { skip:Set, fade:Set } */
export function parseGroupPolicy(policy: string): { skip: Set<string>; fade: Set<string> } {
  const skip = new Set<string>();
  const fade = new Set<string>();
  for (const raw of String(policy ?? '').split(/[,，;；\s]+/)) {
    const item = raw.trim();
    if (!item) continue;
    const m = /^(.+?)(?::|：)(skip|fade)$/i.exec(item);
    if (!m) continue;
    const key = m[1].replace(/[（）()]/g, '');
    (m[2].toLowerCase() === 'skip' ? skip : fade).add(key);
  }
  return { skip, fade };
}

function policyHit(chat: string, policy: { skip: Set<string>; fade: Set<string> }): 'skip' | 'fade' | '' {
  if (!policy.skip.size && !policy.fade.size) return '';
  const s = String(chat ?? '');
  const digits = (chatKeyOf(s).match(/(\d{5,})$/) || [])[1] ?? '';
  const name = s.replace(/[（(]\d{5,}[）)]\s*$/, '').trim();
  const has = (set: Set<string>): boolean =>
    (digits !== '' && set.has(digits)) || (name !== '' && set.has(name));
  if (has(policy.skip)) return 'skip';
  if (has(policy.fade)) return 'fade';
  return '';
}

/**
 * 给一条记忆命题打分（0–100，越高越值得留）。
 * 分数不是「相关性」，是「有没有长期价值」：谁的、在哪说的、长什么样、说了什么、是不是又重复。
 */
export function judgeEntry(e: JudgeEntry, ctx: JudgeCtx = {}): JudgeResult {
  const cfg = { ...FILTER_DEFAULTS, ...(ctx.cfg ?? {}) };
  const why: string[] = [];
  const text = String(e?.text ?? '');
  const core = coreText(text);
  const chat = String(ctx.chat ?? e?.src?.chat ?? '');
  const speakerId = String(e?.src?.speakerId ?? '').trim();
  const ownerId = String(ctx.ownerId ?? '').trim();
  const selfId = String(ctx.selfId ?? '').trim();

  let score = 50;

  // ① 谁说的：主人 > 她自己 > 群友 > 认不出的
  if (ownerId && speakerId && speakerId === ownerId) {
    score += 25;
    why.push('主人');
  } else if (selfId && speakerId && speakerId === selfId) {
    score += 10;
    why.push('她自己');
  } else if (!speakerId) {
    score -= 6;
  } else {
    score -= 3;
  }

  // ② 在哪说的：私聊比群聊值得记（群聊是「别人的话」的主场）
  if (isGroupChat(chat)) {
    score -= 10;
    why.push('群聊');
    // 群里别人说的话，长期价值最低 —— 这一条是实测里最大的一坨（224/419）
    if (speakerId && !(ownerId && speakerId === ownerId) && !(selfId && speakerId === selfId)) {
      score -= 6;
      why.push('群友');
    }
  } else {
    score += 6;
  }

  // ③ 群策略
  const pol = policyHit(chat, parseGroupPolicy(cfg.groupPolicy));
  if (pol === 'skip') {
    score -= 80;
    why.push('群策略skip');
  } else if (pol === 'fade') {
    score -= 15;
    why.push('群策略fade');
  }

  // ④ 长什么样：占位块 / 链接 / 乱码 / 极短 / 纯寒暄 / 纯问句
  if (IMG_RE.test(text) || VISION_RE.test(core)) {
    score -= cfg.dropImageDesc ? 25 : 8;
    why.push(cfg.dropImageDesc ? '图片转述' : '含图片');
  }
  if (LINK_RE.test(text)) {
    const bare = LINK_RE.test(text) && core.replace(LINK_RE, '').trim().length < 8;
    score -= cfg.dropLinks ? (bare ? 20 : 10) : 4;
    why.push(bare ? '裸链接' : '含链接');
  }
  if (HEX_RE.test(core)) {
    score -= 30;
    why.push('十六进制');
  }
  if (core.length < 8) {
    score -= 12;
    why.push('极短');
  }
  if (GREET_RE.test(core)) {
    score -= 8;
    why.push('寒暄');
  }
  if (cfg.dropBareQuestion && core.length <= 40 && QUESTION_TAIL.test(core)) {
    score -= 12;
    why.push('纯问句');
  } else if (isGroupChat(chat) && core.length <= 40 && QUESTION_TAIL.test(core)) {
    // 群里的一句问话（「在吗」「啥时候开」）几乎没有长期价值，但别一棍子打死：
    // 只在群聊里扣，私聊的问句（「你明天有空吗」）可能正是约定。
    score -= 7;
    why.push('群内问句');
  }

  // ⑤ 说了什么：规矩/偏好/习惯/事实信号
  if (RULE_RE.test(core)) {
    score += 18;
    why.push('规矩');
  }
  if (ctx.rules?.some((r) => r.length >= 4 && core.includes(r))) {
    score += 12;
    why.push('命中铁律');
  }
  if (PREF_RE.test(core)) {
    score += 10;
    why.push('偏好');
  }
  if (HABIT_RE.test(core)) {
    score += 8;
    why.push('习惯');
  }
  if (FACT_RE.test(core)) score += 4;
  if (Math.abs(Number(e?.valence ?? 0)) >= 0.5) {
    score += 6;
    why.push('情绪强');
  }

  // ⑥ 是不是又在说同一句（跟最近 200 条比）
  if (ctx.recent?.length) {
    let maxSim = 0;
    for (let i = ctx.recent.length - 1, n = 0; i >= 0 && n < 200; i--, n++) {
      const sim = jaccardLocal(core, String(ctx.recent[i] ?? ''));
      if (sim > maxSim) maxSim = sim;
      if (maxSim >= 0.92) break;
    }
    if (maxSim >= 0.85) {
      score -= 20;
      why.push('重复');
    } else if (maxSim >= 0.7) {
      score -= 8;
      why.push('近似重复');
    }
  }

  // ⑦ 太长：一次说一大段的多半是转述/复读
  if (core.length > 160) {
    score -= 6;
    why.push('过长');
  }

  score = Math.max(0, Math.min(100, Math.round(score)));
  const verdict: Verdict =
    score < cfg.archiveBelow ? 'archived' : cfg.pendingBelow > 0 && score < cfg.pendingBelow ? 'pending' : 'active';
  return { score, verdict, why };
}

/** 字符 bigram Jaccard（与 gua.ts 口径一致，这里内联一份，避免 filter 依赖打分链） */
function bigramsOf(s: string): Set<string> {
  const t = String(s ?? '').toLowerCase().replace(/[\s\p{P}\p{S}]/gu, '');
  const out = new Set<string>();
  if (t.length <= 2) {
    if (t) out.add(t);
    return out;
  }
  for (let i = 0; i + 1 < t.length; i += 1) out.add(t.slice(i, i + 2));
  return out;
}

export function jaccardLocal(a: string, b: string): number {
  const A = bigramsOf(a);
  const B = bigramsOf(b);
  if (!A.size || !B.size) return 0;
  let inter = 0;
  for (const g of A) if (B.has(g)) inter += 1;
  return inter / (A.size + B.size - inter);
}

export type FilterLogRow = {
  at: string;
  id: string;
  score: number;
  verdict: Verdict;
  applied: boolean;
  why: string;
  chat: string;
  speaker: string;
  text: string;
};

/**
 * 入库准入：给一批待写命题打分。
 * - shadow（默认）：只出 log，entries 原样返回，一个字都不改；
 * - enforce：verdict 不是 active 的写进 state（archived / pending），其它字段不动。
 * 已经带状态（strict 模式的 pending、导入的 archived）的条目不覆盖 —— 那是人的决定。
 */
export function applyAdmission(
  entries: JudgeEntry[],
  opts: JudgeCtx & { at?: string },
): { entries: JudgeEntry[]; log: FilterLogRow[]; stats: { active: number; pending: number; archived: number } } {
  const cfg = { ...FILTER_DEFAULTS, ...(opts.cfg ?? {}) };
  const stats = { active: 0, pending: 0, archived: 0 };
  if (!cfg.enabled) return { entries, log: [], stats };

  const at = opts.at ?? new Date().toISOString();
  const log: FilterLogRow[] = [];
  for (const e of entries) {
    const j = judgeEntry(e, opts);
    stats[j.verdict] += 1;
    const fixed = e.state !== undefined && e.state !== 'active';
    if (!fixed && !cfg.shadow) e.state = j.verdict;
    (e as Record<string, unknown>).filterScore = j.score;
    (e as Record<string, unknown>).filterWhy = j.why.join(',');
    if (!fixed || cfg.shadow) {
      log.push({
        at,
        id: String(e.id ?? ''),
        score: j.score,
        verdict: j.verdict,
        applied: !fixed && !cfg.shadow,
        why: j.why.join(','),
        chat: String(opts.chat ?? e.src?.chat ?? ''),
        speaker: String(e.src?.speaker ?? ''),
        text: String(e.text ?? '').slice(0, 80),
      });
    }
  }
  return { entries, log, stats };
}

/**
 * 自动注入质量闸：gateHits 之后再用同一套分数卡一次。
 * 门槛是「最好那条够不够格」——一条都不够就这一次不注入（返回空数组），别硬塞。
 * 工具路径（她主动 xingtuan_memory）不要调这个。
 */
export function admitHits<T extends { id?: string; text?: string }>(
  hits: T[],
  byId: Map<string, JudgeEntry>,
  opts: JudgeCtx = {},
): { kept: T[]; dropped: number; best: number } {
  const cfg = { ...FILTER_DEFAULTS, ...(opts.cfg ?? {}) };
  if (!cfg.enabled || cfg.shadow || !(Number(cfg.injectMin) > 0)) return { kept: hits, dropped: 0, best: 100 };

  const scored = hits.map((h) => {
    const e = byId.get(String(h.id ?? ''));
    const cached = Number((e as Record<string, unknown> | undefined)?.filterScore);
    const score = Number.isFinite(cached) && cached > 0 ? cached : judgeEntry(e ?? { text: h.text }, opts).score;
    return { h, score };
  });
  const best = scored.reduce((m, x) => Math.max(m, x.score), 0);
  if (best < cfg.injectMin) return { kept: [], dropped: hits.length, best };
  const kept = scored.filter((x) => x.score >= cfg.injectMin).map((x) => x.h);
  return { kept, dropped: hits.length - kept.length, best };
}

/**
 * 自动回想的查询闸：这句话本身就没信息量时，压根不用去检索。
 * 只挡「拿它检索一定没意义」的：纯符号、图片转述、十六进制、裸链接、太短。
 * 不挡寒暄/问句 —— 那两类她有时真该想起点什么（「你昨天说的那个」）。
 */
export function queryTooThin(query: string, cfg?: FilterConfig): boolean {
  const c = { ...FILTER_DEFAULTS, ...(cfg ?? {}) };
  if (!c.enabled || c.shadow) return false;
  const q = String(query ?? '').trim();
  if (!q) return true;
  if (HEX_RE.test(q)) return true;
  if (/^https?:\/\/\S+$/i.test(q)) return true;
  if (/\[(?:图片|图片内容|动画表情|blob log)/i.test(q)) return true;
  if (VISION_RE.test(coreText(q))) return true;
  const core = coreText(q);
  if (!core) return true;
  if (core.replace(/[\p{P}\p{S}\s]/gu, '').length < 4) return true;
  if (!/[\p{Script=Han}A-Za-z]/u.test(core)) return true;
  return false;
}

/**
 * 台账：一行一条 JSON，落在 `<memory>/filter.jsonl`。
 * 超过 4MB 就滚一份 .1（只留一代）—— 台账是给人看的，不是数据库。
 * 写失败不抛：过滤层不该因为写不了日志把入库搞挂。
 *
 * 2026-11-05 去重：同一 id 的 (verdict | 分数十位档 | applied) 没变就不再写新行。
 * 之前每份 md 一改就整份重抽，同一批条目每 2 分钟重记一遍 —— 1478 行只对应 23 个 id，
 * 单条最多记了 39 次，台账 419KB 里九成是重复。真开闸后这份台账要当证据用，必须先干净。
 */
const LOG_SEEN = new Map<string, Map<string, string>>();

function ledgerSeen(dir: string): Map<string, string> {
  const hit = LOG_SEEN.get(dir);
  if (hit) return hit;
  const seen = new Map<string, string>();
  try {
    const text = readFileSync(join(dir, 'filter.jsonl'), 'utf8');
    for (const line of text.split(String.fromCharCode(10))) {
      if (!line.trim()) continue;
      try {
        const row = JSON.parse(line) as Partial<FilterLogRow>;
        const id = String(row.id ?? '');
        if (!id) continue;
        seen.set(id, logRowKey(row));
      } catch {
        /* 坏行跳过 */
      }
    }
  } catch {
    /* 第一次跑还没有台账 */
  }
  LOG_SEEN.set(dir, seen);
  return seen;
}

function logRowKey(row: Partial<FilterLogRow>): string {
  return `${String(row.verdict ?? '')}|${Math.floor(Number(row.score ?? 0) / 10)}|${row.applied === true ? 1 : 0}`;
}

export function appendFilterLog(dir: string, rows: FilterLogRow[]): void {
  if (!dir || !rows.length) return;
  try {
    const seen = ledgerSeen(dir);
    const fresh: FilterLogRow[] = [];
    for (const r of rows) {
      const id = String(r.id ?? '');
      if (!id) continue;
      const key = logRowKey(r);
      if (seen.get(id) === key) continue;
      seen.set(id, key);
      fresh.push(r);
    }
    if (!fresh.length) return;
    const file = join(dir, 'filter.jsonl');
    try {
      if (statSync(file).size > 4 * 1024 * 1024) renameSync(file, `${file}.1`);
    } catch { /* 第一次写没有这个文件 */ }
    mkdirSync(dir, { recursive: true });
    appendFileSync(file, fresh.map((r) => JSON.stringify(r)).join(String.fromCharCode(10)) + String.fromCharCode(10), 'utf8');
  } catch {
    /* 台账写不进去不影响记忆本体 */
  }
}
