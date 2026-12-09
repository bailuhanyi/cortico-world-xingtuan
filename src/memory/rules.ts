/**
 * rules.ts —— 「铁律」层：必须记住、跟话题无关、不许忘的规矩
 *
 * 为什么单独一层：检索是会漏的（BM25 只按词面匹配，规矩通常很短、跟当前话题没关系），
 * 所以「不许做什么」这类东西**不能交给检索**。这里做成两条通道：
 *   ① 常驻：`formatRulesDigest()` 拼进世界环境提示词（内容稳定 → 不影响前缀缓存），每次开口都在她眼里；
 *   ② 触发：`matchRules()` 按关键词命中，命中就推一条内部事件，把细节讲清楚。
 *
 * 规矩文件（默认 `memory/rules.md`，纯文本，一行一条）：
 *
 *   # 铁律
 *   - 不主动发语音条，只有主人明确要求才发。 @triggers: 语音,发语音,语音条
 *   - 不把别的群、私聊的内容搬到当前群。 @triggers: 听说,谁知道,别的群
 *   - 改代码/改配置前先备份，改完自检再报。 @scope: private
 *
 * 约定：`- ` 开头 = 一条规矩；`@triggers:` 逗号分隔（可省，省了就只能靠常驻那条）；
 * `@scope:` global(默认) | group | private；`@level:` hard(默认) | soft。`#` 开头是注释/标题。
 */

import { statSync, readFileSync } from 'node:fs';

export type RuleScope = 'global' | 'group' | 'private';
export type RuleLevel = 'hard' | 'soft';

export type Rule = {
  id: string;
  text: string;
  scope: RuleScope;
  level: RuleLevel;
  triggers: string[];
};

export type LoadedRules = { rules: Rule[]; mtimeMs: number; error?: string };

const cache = new Map<string, LoadedRules>();

const TRIGGER_RE = /@triggers?\s*[:：]\s*([^\n]*)$/i;
const SCOPE_RE = /@scope\s*[:：]\s*(global|group|private)/i;
const LEVEL_RE = /@level\s*[:：]\s*(hard|soft)/i;

function stripMeta(line: string): string {
  return line
    .replace(TRIGGER_RE, '')
    .replace(SCOPE_RE, '')
    .replace(LEVEL_RE, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** 解析规矩文件正文（纯函数，可单测）。行序即编号序，改一个字编号不变→缓存稳定。 */
export function parseRules(text: string): Rule[] {
  const out: Rule[] = [];
  const lines = String(text ?? '').split(/\r?\n/);
  let n = 0;
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith('#') || line.startsWith('//')) continue;
    if (!/^[-*+]\s+/.test(line)) continue;
    const body = line.replace(/^[-*+]\s+/, '');
    const triggers = (TRIGGER_RE.exec(body)?.[1] ?? '')
      .split(/[,，;；|]/)
      .map((s) => s.trim())
      .filter(Boolean);
    const scope = (SCOPE_RE.exec(body)?.[1]?.toLowerCase() as RuleScope) || 'global';
    const level = (LEVEL_RE.exec(body)?.[1]?.toLowerCase() as RuleLevel) || 'hard';
    const text2 = stripMeta(body);
    if (!text2) continue;
    n += 1;
    out.push({ id: 'r' + String(n).padStart(2, '0'), text: text2, scope, level, triggers });
  }
  return out;
}

/**
 * 读规矩文件（按 mtime 缓存）。
 * 文件不存在不报错——返回空列表，调用方拼出空串即可（我们默认没有规矩文件也能跑）。
 */
export function loadRules(file: string, mtimeHint?: number): LoadedRules {
  const hit = cache.get(file);
  // 只有调用方显式给了 mtime 才敢直接信缓存；否则一定去 stat（否则改文件永远读不到）
  if (hit && mtimeHint !== undefined && hit.mtimeMs === mtimeHint) return hit;
  let mtimeMs = 0;
  let raw = '';
  let error: string | undefined;
  try {
    const st = statSync(file);
    mtimeMs = st.mtimeMs;
    if (hit && hit.mtimeMs === mtimeMs) return hit;
    raw = readFileSync(file, 'utf8');
  } catch (e) {
    error = (e as Error).message;
  }
  const loaded: LoadedRules = { rules: error ? [] : parseRules(raw), mtimeMs, error };
  cache.set(file, loaded);
  return loaded;
}

/**
 * 常驻块：拼进环境提示词的那一段。
 * 行序 = 文件顺序；同一份文件每次输出**逐字节一致**，这样前缀缓存不会因为「规矩块」抖动。
 * 超预算时按顺序截断，并明确写「还有 N 条，需要时用 xingtuan_memory(query='规矩') 查」。
 */
export function formatRulesDigest(rules: Rule[], maxChars = 1200): string {
  if (!rules || !rules.length) return '';
  const head = '【铁律 · 必守】';
  const tail = '（改: memory/rules.md；全查: xingtuan_memory(query="规矩")）';
  const lines: string[] = [head];
  let used = head.length + tail.length + 2;
  let dropped = 0;
  for (const r of rules) {
    const line = `${r.id} ${r.text}`;
    if (used + line.length + 1 > maxChars) {
      dropped += 1;
      continue;
    }
    used += line.length + 1;
    lines.push(line);
  }
  if (dropped > 0) lines.push(`（还有 ${dropped} 条没铺开，需要细节再查）`);
  lines.push(tail);
  return lines.join(String.fromCharCode(10));
}

/** 触发匹配：正文里出现任一触发词就算命中（子串，故意宽松；宁可多提醒一条）。 */
export function matchRules(rules: Rule[], text: string): Rule[] {
  const t = String(text ?? '');
  if (!t || !rules || !rules.length) return [];
  const out: Rule[] = [];
  for (const r of rules) {
    if (!r.triggers.length) continue;
    if (r.triggers.some((k) => k && t.includes(k))) out.push(r);
  }
  return out;
}

/** 命中时的细节块（比常驻块更具体，用来「把话说清楚」）。 */
export function formatRuleAlert(hits: Rule[]): string {
  if (!hits || !hits.length) return '';
  const lines = ['【铁律提醒（这几条必须守住）】'];
  for (const r of hits) lines.push(`- ${r.text}`);
  return lines.join(String.fromCharCode(10));
}
