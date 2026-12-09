/**
 * rulemine.ts —— 规矩候选捕获（半自动）
 *   用户 2026-10-28 定的规则：「捕获自动，生效手动」。
 *   - 自动：群聊里听到像「以后别/不许/说过了」的话，把原句写进 rules.pending.jsonl（只存，不生效、不进前缀、0 token）
 *   - 手动：主人（或我）把候选挪进 rules.md 才算正式铁律
 * 为什么不做全自动：① 她理解偏了会给自己加一条假约束；② 每加一条改一次前缀 = 一次缓存重算，规矩越长越挤。
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { bigrams } from './text.ts';

export interface RuleCandidate {
  /** 稳定 id：原文归一化后的短哈希 */
  id: string;
  at: string;
  chat: string;
  speaker: string;
  /** 原句（未改写，便于主人判断） */
  text: string;
  /** 命中哪类说法，给汇报用 */
  why: string;
}

/** 像规矩的说法。顺序即优先级（先命中先记）。 */
const PATTERNS: Array<{ why: string; re: RegExp }> = [
  // 「以后别…」这类将来时否定，最像长期规矩
  { why: '以后别再', re: /(以后|下次|今后|往后)[^。！？\n]{0,8}(别|不要|不许|不准|不可以|记得|别忘了)/ },
  // 句首直接下达否定指令（别急/不要紧/别慌 这类只剩两三个字的感叹已排除）
  { why: '句首禁止', re: /^(别|不要|不准|不许)(?!人|的|急|慌|怕|哭|紧|客气|介意)[^。！？\n]{1,30}$/ },
  // 「说了多少次了…」：被反复提醒的，几乎都是长期规矩
  { why: '说过了', re: /(说过了|说过几遍|说过多少次|说了多少次|说了几遍|说多少遍|不是说了|跟你说过|记住了没|记住没)/ },
  { why: '禁止', re: /(不许|不准|不可以|禁止|不允许|不要再|别再)/ },
  // 句中禁止（群里不要发长段 / 这个别外传）；排除「别人/别的/别急」这类
  { why: '句中禁止', re: /(不要|不许|不准|别)(?!人|的|急|慌|怕|哭|紧|客气|介意)[^。！？\n]{2,30}/ },
  { why: '提到规矩', re: /(规矩|铁律|底线|禁忌|记住一条|记牢|以后一律)/ },
  { why: '别再', re: /(别再|别老是|别总|不要老|不要总)/ },
];

/** 明显是在提问/反问，不是在下规矩。 */
const NEGATIVE = /[?？]\s*$|\b(吗|么|呢)\s*$/;

/** 归一化：去标点空白、小写，用于查重。 */
export function normRule(s: string): string {
  return String(s || '')
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}]+/gu, '')
    .replace(/^(以后|下次|今后)/, '');
}

/** 归一小段哈希（djb2），只做 id，不做安全用途。 */
function shortHash(s: string): string {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
}

export function makeCandidate(text: string, opts: { chat?: string; speaker?: string; at?: string; why?: string } = {}): RuleCandidate {
  const norm = normRule(text);
  return {
    id: 'p_' + shortHash(norm),
    at: opts.at || new Date().toISOString(),
    chat: opts.chat || '',
    speaker: opts.speaker || '',
    text: String(text || '').trim().slice(0, 160),
    why: opts.why || '',
  };
}

/**
 * 从一句话里判断「这像不像一条规矩」。
 * 返回 null = 不像，不记。宁可漏，不要往候选里灌噪音（否则每日汇报没人看）。
 */
export function mineRules(
  text: string,
  opts: { chat?: string; speaker?: string; at?: string } = {}
): RuleCandidate | null {
  const raw = String(text || '')
    .replace(/\[blob[^\]]*\]/g, '')
    .replace(/\[图片[^\]]*\]/g, '')
    .replace(/\[表情包[^\]]*\]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (raw.length < 4 || raw.length > 120) return null;
  if (NEGATIVE.test(raw)) return null;
  // 引用别人的话（「他说以后别发」）不算她在被下规矩
  if (/^(他|她|它|人家|别人|有人)说/.test(raw)) return null;
  for (const p of PATTERNS) {
    if (!p.re.test(raw)) continue;
    // 只留含规矩动词的那一小句，避免把整段长文塞进候选
    const sentence = raw.split(/[。！!；;\n]/).find((s) => p.re.test(s)) || raw;
    const picked = sentence.trim().slice(0, 90);
    if (picked.length < 3) continue;
    return makeCandidate(picked, { ...opts, why: p.why });
  }
  return null;
}

/** 是否与已有文本重复（候选之间 / 候选与已生效铁律之间）。 */
export function isDuplicate(text: string, others: string[]): boolean {
  const n = normRule(text);
  if (!n) return true;
  for (const o of others) {
    const m = normRule(o);
    if (!m) continue;
    if (n === m || n.includes(m) || m.includes(n)) return true;
    const a = bigrams(n);
    const b = bigrams(m);
    if (!a.size || !b.size) continue;
    let shared = 0;
    for (const g of a) if (b.has(g)) shared++;
    if (shared / (a.size + b.size - shared) >= 0.6) return true;
  }
  return false;
}

export function loadPending(file: string): RuleCandidate[] {
  if (!existsSync(file)) return [];
  try {
    return readFileSync(file, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((l) => {
        try {
          const o = JSON.parse(l) as RuleCandidate;
          return o && o.text ? o : null;
        } catch {
          return null;
        }
      })
      .filter((x): x is RuleCandidate => !!x);
  } catch {
    return [];
  }
}

/**
 * 追加一条候选（自带查重）。返回 true = 真的记了。
 * existingRules 传已生效铁律原文，避免收一条已经在 rules.md 里的。
 */
export function appendPending(file: string, cand: RuleCandidate, existingRules: string[] = []): boolean {
  const list = loadPending(file);
  const pool = [...list.map((c) => c.text), ...existingRules];
  if (isDuplicate(cand.text, pool)) return false;
  mkdirSync(dirname(file), { recursive: true });
  appendFileSync(file, JSON.stringify(cand) + '\n', 'utf8');
  return true;
}
