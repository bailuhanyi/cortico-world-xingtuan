/**
 * inject.ts —— 把召回结果拼成「去结论化」注入块（08 v1.1 §6）
 *
 * 硬规则：
 * - 只写事实 + 出处；**不写**「你应该提醒他 / 她感到好奇 / 这说明…」
 * - 每条正文 ≤120 字 + 出处 ≤30 字；总预算 ≤600 token（中文 ≈1.6 字/token）
 * - 最多展开 3 条，第 4 个名额留给「还有 N 条未展开」提示
 * - 触发条件：事实/关系/时间类问题，或 top1 final ≥0.45；闲聊不注入
 */
import type { Hit } from './search.ts';
import { readContext, relativeWhen, type CtxLine } from './context.ts';
import { scrubText } from './sanitize.ts';
import { charLimit, fitText } from './budget.ts';
import { isDerived } from './derived.ts';
import { isExpired, isUnverifiedOld, type Entry } from './store.ts';
import { selectRecallEntries, type RecallScope } from './eligibility.ts';
import { normalizeTimeWords } from './extract.ts';
import type { TemporalQuery } from './temporal.ts';

const MAX_BODY = 120;
const MAX_EVIDENCE = 30;
const EXPAND = 3;

function clip(s: string, n: number): string {
  const t = String(s ?? '').replace(/\s+/g, ' ').trim();
  return t.length <= n ? t : t.slice(0, n - 1) + '…';
}

function evidenceOf(h: Hit): string {
  // 顺序讲究：先给「文件:行号」（可点开核对），再给时间/说话人；截断时优先保住前者。
  const f = String(h.src?.file ?? '');
  const line = h.src?.line ?? 0;
  const speaker = String(h.src?.speaker ?? '');
  const when = (h.t || '').replace('T', ' ').slice(0, 16);
  const loc = `${f}:${line}`;
  const tail = [when, speaker].filter(Boolean).join(' ');
  const full = tail ? `${loc} · ${tail}` : loc;
  return clip(full, MAX_EVIDENCE);
}

/**
 * 生成注入块文本。maxChars 默认 900（≈560 token，留余量）。
 * 返回空串表示「不该注入 / 命中为空」。
 */
export type RichOpts = {
  nowMs?: number;
  maxChars?: number;
  expand?: number;
  /** 记忆目录（读 src.file 的相对根） */
  memoryDir?: string;
  /** 每条是否带前后各一句（默认带） */
  withContext?: boolean;
  eligibleContextEntries?: readonly Entry[];
  contextScope?: RecallScope;
  contextTemporal?: TemporalQuery;
  /** 末尾追加的额外段（如人物表），已含表头 */
  tail?: string;
  contextLabel?: string;
  onDecision?: (hit: Hit, reason: 'expanded' | 'budget' | 'limit', rendered?: string) => void;
  /**
   * 回想保真度提示（decay.ts 的 fidelityHintOf）：给这一条拼一句措辞建议。
   * 只影响「怎么说」，不参与打分、不落库 —— 所以不改 rank，也不进 entries.jsonl。
   */
  hintOf?: (h: Hit) => string;
};

const MAX_BODY_RICH = 90;
const MAX_CTX = 42;

export function historyPrefix(hit: Hit, opts: Pick<RichOpts, 'eligibleContextEntries' | 'nowMs'> = {}): string {
  const stored = opts.eligibleContextEntries?.find((entry) => entry.id === hit.id);
  const entry = {
    ...stored, ...hit,
    validity: hit.validity ?? stored?.validity,
    pin: hit.pin ?? stored?.pin,
    lastVerifiedAt: hit.lastVerifiedAt ?? stored?.lastVerifiedAt,
    lastHitAt: hit.lastHitAt ?? stored?.lastHitAt,
  } as Entry;
  const nowMs = opts.nowMs ?? Date.now();
  const label = isExpired(entry, nowMs) ? '已过期' : isUnverifiedOld(entry, nowMs) ? '历史记录，未近期复核' : '';
  if (!label) return '';
  const anchor = [entry.t, entry.validity?.validTo, entry.lastVerifiedAt, entry.lastHitAt]
    .find((value) => value && Number.isFinite(Date.parse(value)));
  const month = anchor ? new Date(anchor).toISOString().slice(0, 7) : '时间未知';
  return `[${month} · ${label}] `;
}

export function fitMemoryLine(text: string, prefix: string, suffix: string, available: number, bodyLimit: number): string {
  const start = scrubText(prefix);
  const end = scrubText(suffix);
  const capacity = Math.min(bodyLimit, available - start.length - end.length);
  if (capacity < 12) return '';
  const body = clip(scrubText(text), capacity);
  return start + body + end;
}

function sourceFileKey(file: string): string {
  return String(file ?? '').split(/[\\/]+/).filter((part) => part && part !== '.').join('/');
}

function contextLineMatches(entry: Entry, line: CtxLine): boolean {
  const speakerOk = String(entry.src.speaker ?? '').trim() === line.speaker
    || (line.speaker === '' && entry.src.chat === '她自己');
  if (entry.src.line !== line.line || !speakerOk) return false;
  if (line.speakerId && String(entry.src.speakerId ?? '') !== line.speakerId) return false;
  if ((entry.src.msgId || line.msgId) && String(entry.src.msgId ?? '') !== String(line.msgId ?? '')) return false;
  const sourceTime = /(?:T|^)(\d{1,2}:\d{2}(?::\d{2})?)/.exec(entry.t)?.[1];
  if (!sourceTime || sourceTime.padEnd(8, ':00') !== line.t.padEnd(8, ':00')) return false;
  const raw = scrubText(line.text).replace(/\s+/g, ' ').trim();
  const text = scrubText(entry.text).replace(/\s+/g, ' ').trim();
  if (raw === text) return true;
  const day = /^\d{4}-\d{2}-\d{2}/.exec(entry.t)?.[0];
  return day ? normalizeTimeWords(raw, day).replace(/\s+/g, ' ').trim() === text : false;
}

/**
 * 带「线」的注入块（2026-10-28 实战反馈后新增）：
 * 每条给 时间 + 说话人 + 正文 + 出处，再补前后各一句 —— 因为最常被问的是
 * 「昨天谁问的 X」这类**要人和上下文**的问题，只回一句原句她就得自己翻文件。
 * 与 formatMemoryBlock 并存（旧格式仍给单测/低预算场景用）。
 */
export function formatMemoryBlockRich(hits: Hit[], opts: RichOpts = {}): string {
  if (!hits || hits.length === 0) return '';
  const nowMs = opts.nowMs ?? Date.now();
  const maxChars = charLimit(opts.maxChars, 1200, 1600);
  const expand = Math.min(charLimit(opts.expand, 3, 3), hits.length);
  const withContext = opts.withContext !== false;
  const contextEntries = opts.contextScope?.chat && opts.eligibleContextEntries
    ? selectRecallEntries([...opts.eligibleContextEntries], { scope: opts.contextScope, temporal: opts.contextTemporal ?? { asOf: nowMs } }).entries
    : [];

  const lines: string[] = [];
  let used = 0;
  const push = (value: string) => {
    const s = scrubText(value);
    const next = used + (lines.length ? 1 : 0) + s.length;
    if (next > maxChars) return false;
    lines.push(s);
    used = next;
    return true;
  };
  const header = `【记忆 · ${hits.length} 条，按相关度${opts.contextLabel ? `；${opts.contextLabel}` : ''}】`;
  if (!push(header)) { for (const hit of hits) opts.onDecision?.(hit, 'budget'); return ''; }
  let expanded = 0;

  for (let i = 0; i < expand; i++) {
    const h = hits[i];
    const meta = [`内容时间 ${relativeWhen(h.t, nowMs)}`, String(h.src?.speaker ?? '').trim(), String(h.src?.chat ?? '').trim()]
      .filter(Boolean)
      .join(' · ');
    // 时间置信度低（说法里是「上周/前几天/最近」）→ 明确标出来，别让她把估算的时点当确凿事实
    const tWarn = typeof h.tConf === 'number' && h.tConf < 0.7 ? '（时间不确定）' : '';
    const hint = opts.hintOf ? String(opts.hintOf(h) || '').trim() : '';
    // 语义兜底（v0.6.18）：这条不是词面命中，是向量「按意思」猜的 —— 必须标出来，
    // 否则她引用时会把猜的当成原话（青正是因为这个才说「引用之前先看原句」）。
    const semMark = h.semantic ? '（按意思猜的，不是原话命中）' : '';
    const loc = `${String(h.src?.file ?? '')}:${h.src?.line ?? 0}`;
    const derived = isDerived(h as unknown as import('./store.ts').Entry) ? '（派生自述，非原始事实）' : '';
    const prefix = `${expanded + 1}) [${h.id}]【${meta}】${tWarn}${derived}${historyPrefix(h, { eligibleContextEntries: opts.eligibleContextEntries, nowMs })}`;
    const suffix = `${semMark}${hint ? ' ' + hint : ''}\n   出处 ${clip(loc, 70)}`;
    const rendered = fitMemoryLine(h.text, prefix, suffix, maxChars - used - 1, MAX_BODY_RICH);
    if (!rendered || !push(rendered)) { opts.onDecision?.(h, 'budget'); continue; }
    opts.onDecision?.(h, 'expanded', rendered);
    expanded++;

    if (withContext && opts.memoryDir && contextEntries.length) {
      const ctx = readContext(opts.memoryDir, h.src, { before: 1, after: 1 });
      const file = sourceFileKey(String(h.src?.file ?? ''));
      const sameFile = contextEntries.filter((entry) => sourceFileKey(entry.src.file) === file);
      const anchor = sameFile.find((entry) => entry.id === h.id);
      if (!ctx.at || !anchor || !contextLineMatches(anchor, ctx.at)) continue;
      const fmt = (c: CtxLine, tag: string) => `   ↳ ${tag}（${c.t} ${c.speaker}）${clip(c.text, MAX_CTX)}`;
      for (const line of ctx.before) if (sameFile.some((entry) => contextLineMatches(entry, line))) push(fmt(line, '前一句'));
      for (const line of ctx.after) if (sameFile.some((entry) => contextLineMatches(entry, line))) push(fmt(line, '后一句'));
    }
  }

  for (const hit of hits.slice(expand)) opts.onDecision?.(hit, 'limit');

  const rest = hits.length - expanded;
  if (rest > 0) push(`（还有 ${rest} 条未展开，可再问细一点）`);
  if (opts.tail) {
    const available = maxChars - used - (lines.length ? 1 : 0);
    const tail = fitText(opts.tail, available);
    if (tail) push(tail);
  }
  // 出站再脱一次（sanitize.ts）：库里的存量是脱敏前的历史，注入前兜底，
  // 免得旧手机号被原样念出来。没有命中时 scrubText 原样返回，零开销。
  return lines.join('\n');
}

export function formatMemoryBlock(hits: Hit[], opts: RichOpts = {}): string {
  if (!hits || hits.length === 0) return '';
  const maxChars = charLimit(opts?.maxChars, 900, 1600);
  const expand = Math.min(charLimit(opts.expand, EXPAND, EXPAND), hits.length);

  const lines: string[] = [];
  let used = 0;
  const header = `【记忆 · ${hits.length} 条，按相关度】`;
  if (header.length > maxChars) { for (const hit of hits) opts.onDecision?.(hit, 'budget'); return ''; }
  used += header.length;
  lines.push(header);

  for (let i = 0; i < expand; i++) {
    const h = hits[i];
    const ev = evidenceOf(h);
    const line = fitMemoryLine(h.text, `${lines.length}) ${historyPrefix(h, opts)}`, `（依据 ${ev}）`, maxChars - used - 1, MAX_BODY);
    if (!line) { opts.onDecision?.(h, 'budget'); continue; }
    lines.push(line);
    used += line.length + 1;
    opts.onDecision?.(h, 'expanded', line);
  }

  for (const hit of hits.slice(expand)) opts.onDecision?.(hit, 'limit');

  const rest = hits.length - (lines.length - 1);
  if (rest > 0) {
    const tail = `（还有 ${rest} 条未展开）`;
    if (used + tail.length + 1 <= maxChars) lines.push(tail);
  }
  return lines.join('\n');
}
