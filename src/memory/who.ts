/**
 * who.ts —— 「谁问的 / 谁说过」这类问题的人物维度兜底。
 *
 * 实战问题（2026-10-28 她自己在 BD3 群被问「昨天谁问的你附伤机制」）：
 * 纯词面覆盖度只认「跟这句话最像的一条」，命中就收 —— 于是只回 1 条原句，
 * 还得自己去翻文件看谁说的。而「这个话题有哪几个人提过、分别什么时候」
 * 恰恰是问句真正要的东西。
 *
 * 做法：把覆盖度门槛压低（默认 0.12）、放开条数（默认 8），按说话人聚合成一张小表。
 * 不改召回主链，只在问句长得像「谁」的时候额外附一张表。
 */
import type { Entry } from './store.ts';
import { recallReranked } from './rerank.ts';
import type { Hit, SearchIndex } from './search.ts';
import { shortWhen } from './context.ts';
import type { TimeWindow } from './timequery.ts';

export type SpeakerRow = {
  speaker: string;
  count: number;
  first: string;
  last: string;
  samples: string[];
  sampleIds?: string[];
};

/** 问句是不是在问「人」。 */
export function isWhoQuestion(query: string): boolean {
  const q = String(query ?? '');
  if (!q) return false;
  if (/哪(个|位)?人|谁(啊|呀|呢)?[？?]?$/.test(q)) return true;
  return /谁(问|说|提|讲|发|要|在)/.test(q) || /(是|由)谁/.test(q);
}

function clip(s: string, n: number): string {
  const t = String(s ?? '').replace(/\s+/g, ' ').trim();
  return t.length <= n ? t : t.slice(0, n - 1) + '…';
}

/** 把命中按说话人聚合成小表，按次数降序。 */
export function speakerTable(hits: Hit[], opts?: { maxSpeakers?: number; maxSamples?: number }): SpeakerRow[] {
  const maxSpeakers = Math.max(1, Math.min(8, opts?.maxSpeakers ?? 5));
  const maxSamples = Math.max(1, Math.min(3, opts?.maxSamples ?? 2));
  const by = new Map<string, SpeakerRow>();
  for (const h of hits) {
    const speaker = String(h.src?.speaker ?? '').trim() || '（无署名）';
    const t = String(h.t ?? '');
    const row = by.get(speaker);
    if (!row) {
      by.set(speaker, { speaker, count: 1, first: t, last: t, samples: [clip(h.text, 46)], sampleIds: [h.id] });
      continue;
    }
    row.count += 1;
    if (t && (!row.first || t < row.first)) row.first = t;
    if (t && (!row.last || t > row.last)) row.last = t;
    if (row.samples.length < maxSamples && !row.samples.includes(clip(h.text, 46))) { row.samples.push(clip(h.text, 46)); row.sampleIds?.push(h.id); }
  }
  const rows = [...by.values()].sort((a, b) => b.count - a.count || (a.first < b.first ? -1 : 1));
  return rows.slice(0, maxSpeakers);
}

/** 渲染成注入块末尾那一段。行数 0 返回空串。 */
export function formatSpeakerTable(rows: SpeakerRow[]): string {
  if (!rows.length) return '';
  const lines = ['【这个话题提过的人】'];
  for (const r of rows) {
    const when = r.count > 1 && r.first !== r.last
      ? `${shortWhen(r.first)}…${shortWhen(r.last).slice(-5)}`
      : shortWhen(r.first);
    lines.push(`- ${r.speaker} · ${r.count} 次 · ${when}｜${r.samples[0] ?? ''}${r.sampleIds?.[0] ? ` [${r.sampleIds[0]}]` : ''}`);
  }
  return lines.join('\n');
}

/**
 * 一步到位：压低门槛再召回，聚合成人物表 + 时间线。
 * index 传进来可复用（外部已建过）；不传则内部按需建。
 */
export function whoLookup(
  entries: Entry[],
  query: string,
  opts?: { index?: SearchIndex; covMin?: number; poolTopK?: number; maxHits?: number; queries?: string[]; within?: TimeWindow | null },
): { hits: Hit[]; rows: SpeakerRow[]; text: string } {
  if (!entries?.length || !String(query ?? '').trim()) return { hits: [], rows: [], text: '' };
  const rr = recallReranked(entries, query, {
    index: opts?.index,
    poolTopK: opts?.poolTopK ?? 16,
    covMin: opts?.covMin ?? 0.12,
    cap: opts?.maxHits ?? 8,
    stripEcho: false,
    queries: opts?.queries,
    within: opts?.within,
  });
  const rows = speakerTable(rr.hits);
  return { hits: rr.hits, rows, text: formatSpeakerTable(rows) };
}
