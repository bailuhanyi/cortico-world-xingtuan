/**
 * selfvoice.ts —— 「她最近说过的几句话」（2026-11-07）。
 *
 * 为什么要有它：交接会清空上下文，而交接笔记**不收她自己的发言**（只收用户消息、事件、
 * 工具调用）。于是新 session 里没有任何「她平时怎么说话」的样本，语气只能从提示词里重新长，
 * 容易被桌宠气泡的 `【情绪】<动作>` 例句带偏（2026-11-07 早上实测）。
 *
 * 这里从 entries 里挑最近几条归档在 `<日期>\她自己.md` 的发言，剥掉表情包/图片/动作标记，
 * 拼成一小段常驻提示（默认 3 条、每条 40 字，约 100 token）。
 * 只当语气参考，不参与检索、不改权重。
 */

import type { Entry } from './store.ts';

export type SelfVoiceLine = { id: string; t: string; text: string };

export const SELF_VOICE_DEFAULTS = { count: 3, maxChars: 40 };

/** 剥掉 `[表情包:…]`、`[图片…]`、`<…>` 这类标记，留下人话。 */
export function cleanSelfVoiceText(raw: unknown): string {
  return String(raw ?? '')
    .replace(/\[表情包:[^\]]*\]/g, ' ')
    .replace(/\[图片[^\]]*\]/g, ' ')
    .replace(/<[^<>]{1,12}>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * 取最近 `count` 条她自己说过的话（按时间倒序 → 展示时再按原顺序排）。
 * 只看 `src.file` 以 `她自己.md` 结尾的条目：周反思在 `反思/` 下，不会混进来。
 */
export function pickSelfVoice(
  entries: readonly Entry[],
  opts: { count?: number; maxChars?: number } = {},
): SelfVoiceLine[] {
  const count = Math.max(0, Number(opts.count ?? SELF_VOICE_DEFAULTS.count) || 0);
  const maxChars = Math.max(8, Number(opts.maxChars ?? SELF_VOICE_DEFAULTS.maxChars) || 40);
  if (!count) return [];
  const seen = new Set<string>();
  const sorted = entries
    .filter((e) => !e.invalid && !e.hidden)
    .filter((e) => String(e.src?.file ?? '').replace(/\\/g, '/').endsWith('她自己.md'))
    .map((e) => ({ id: String(e.id), t: String(e.t ?? ''), text: cleanSelfVoiceText(e.text) }))
    .filter((x) => x.t && x.text.length >= 6)
    .sort((a, b) => String(b.t).localeCompare(String(a.t)));
  const out: SelfVoiceLine[] = [];
  for (const x of sorted) {
    if (out.length >= count) break;
    if (seen.has(x.text)) continue;
    seen.add(x.text);
    out.push({ id: x.id, t: x.t, text: x.text.slice(0, maxChars) });
  }
  return out;
}
